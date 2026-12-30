import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import type { JSONRPCMessage } from "@modelcontextprotocol/sdk/types.js";
import {
  PicSeeApiError,
  PicSeeClient,
  parsePlanTier,
  type PicSeePlanTier,
} from "./picsee-client.ts";
import {
  addEventsCapability,
  handleEventsMessage,
  isEventsMethod,
} from "./events.ts";
import { registerTools, type OpenAISurfaceOptions } from "./tools.ts";
import { FetchTransport } from "./transport.ts";

const MCP_SERVER_VERSION = "3.2.0";
const MCP_BASE_PATH = "/mcp";
const MCP_AUTH_PATH = "/mcp/auth";
const MCP_OPENAI_PATH = "/mcp/openai";
const RESOURCE_METADATA_PATH = "/.well-known/oauth-protected-resource";

type ResourcePath =
  | typeof MCP_BASE_PATH
  | typeof MCP_AUTH_PATH
  | typeof MCP_OPENAI_PATH;

function isMcpPath(pathname: string): boolean {
  return pathname === MCP_BASE_PATH || pathname.startsWith(`${MCP_BASE_PATH}/`);
}

// `/mcp/auth` is the OAuth-only endpoint: anonymous fallback is never used,
// so missing-Bearer requests always 401 and clients are forced through the
// OAuth flow. `/mcp` keeps the anonymous fallback when configured.
// `/mcp/openai` is the ChatGPT / Codex plugin endpoint ("mixed" auth): it keeps
// the anonymous fallback but lists every tool and event, and asks for sign-in
// per tool.
function resolveResourcePath(pathname: string): ResourcePath {
  if (pathname === MCP_AUTH_PATH) return MCP_AUTH_PATH;
  if (pathname === MCP_OPENAI_PATH) return MCP_OPENAI_PATH;
  return MCP_BASE_PATH;
}

// RFC 9728: metadata for `/mcp/x` lives at `/.well-known/oauth-protected-resource/mcp/x`.
function resourceMetadataPath(resourcePath: ResourcePath): string {
  return resourcePath === MCP_BASE_PATH
    ? RESOURCE_METADATA_PATH
    : `${RESOURCE_METADATA_PATH}${resourcePath}`;
}

interface ResolvedToken {
  token: string;
  /**
   * True when the request did not present its own Bearer token and we fell
   * back to the env-configured shared token. Anonymous callers are restricted
   * to a reduced tool surface (URL shortening only).
   */
  anonymous: boolean;
}

/**
 * Returns the Bearer token sent by the client, or `null` if none was provided
 * (and no fallback is configured). A non-null return — including the env
 * fallback — means "process the request"; null means "challenge for OAuth".
 */
function extractAccessToken(
  request: Request,
  env: Env,
  allowFallback: boolean,
): ResolvedToken | null {
  const auth = request.headers.get("Authorization");
  if (auth) {
    const m = /^Bearer\s+(.+)$/i.exec(auth.trim());
    const token = m?.[1]?.trim();
    if (token) return { token, anonymous: false };
  }
  if (allowFallback && env.FALLBACK_ACCESS_TOKEN) {
    return { token: env.FALLBACK_ACCESS_TOKEN, anonymous: true };
  }
  return null;
}

function resourceMetadataUrl(
  request: Request,
  resourcePath: ResourcePath,
): string {
  const u = new URL(request.url);
  return `${u.protocol}//${u.host}${resourceMetadataPath(resourcePath)}`;
}

function buildResourceMetadata(
  request: Request,
  env: Env,
  resourcePath: ResourcePath,
): Record<string, unknown> {
  const u = new URL(request.url);
  // Per RFC 8707, the resource identifier is the canonical URI of the MCP
  // endpoint — not just the host — so clients (Claude, etc.) bind their
  // access tokens to this exact endpoint.
  const resource = `${u.protocol}//${u.host}${resourcePath}`;
  return {
    resource,
    authorization_servers: [env.OAUTH_AUTHORIZATION_SERVER],
    bearer_methods_supported: ["header"],
    scopes_supported: ["user:read", "user:write"],
    resource_documentation: "https://picsee.io/help/agent-skill",
  };
}

function unauthorizedResponse(
  request: Request,
  resourcePath: ResourcePath,
  description: string,
): Response {
  // RFC 9728 / MCP spec: surface the resource-metadata URL so the client can
  // discover which Authorization Server to use for the OAuth flow.
  const wwwAuthenticate = `Bearer realm="picsee-mcp", error="invalid_token", error_description="${description}", resource_metadata="${resourceMetadataUrl(request, resourcePath)}"`;
  return new Response(
    JSON.stringify({ error: "invalid_token", error_description: description }),
    {
      status: 401,
      headers: {
        "Content-Type": "application/json",
        "WWW-Authenticate": wwwAuthenticate,
      },
    },
  );
}

/**
 * Probe `GET /v2/my/api/status` so `tools/list` can hide Advanced-only tools
 * from Free / Basic accounts (avoids the model burning tokens on calls that
 * would just return `PUB00201`). Failures fall back to `free` — strictly fewer
 * tools is the safer default than over-exposing.
 *
 * The endpoint is rate-limited to 1 request per wall-clock second per account,
 * so a 429 is retried once after a second rather than silently downgrading an
 * Advanced account.
 */
async function detectTier(client: PicSeeClient): Promise<PicSeePlanTier> {
  for (let attempt = 0; ; attempt++) {
    try {
      return parsePlanTier(await client.getApiStatus());
    } catch (err) {
      const rateLimited =
        err instanceof PicSeeApiError && err.httpStatus === 429;
      if (!rateLimited || attempt > 0) return "free";
      await new Promise((resolve) => setTimeout(resolve, 1000));
    }
  }
}

/**
 * The tier only shapes what `tools/list` advertises, so the plan probe runs
 * only for requests that list tools. Every other authenticated request gets
 * the full surface (as `/mcp/openai` does) — the API still rejects
 * Advanced-only calls with `PUB00201`. Probing on every request would spend the
 * account's `/v2/my/api/status` rate limit: `get_api_status` itself would 429,
 * and parallel tool calls would drop Advanced tools from the server.
 */
async function createServer(
  env: Env,
  resolved: ResolvedToken,
  listsTools: boolean,
  openai?: OpenAISurfaceOptions,
): Promise<{ server: McpServer; client: PicSeeClient }> {
  const server = new McpServer(
    {
      name: "PicSee Short Link MCP",
      version: MCP_SERVER_VERSION,
    },
    {
      instructions:
        "Create short links only after the user provides or confirms the destination URL. " +
        "When externalId is not specified, use the canonical name of the calling product, such as Codex, ChatGPT, Claude Code, or Cursor. " +
        "Anonymous access supports short-link creation only and always uses pse.is. " +
        "Link management and analytics require PicSee OAuth. Every signed-in plan can set notes, tags and Webhook bindings on its links; other editing fields, search, preview metadata, expiration, Featured Page, hourly clicks, and audience labels require an Advanced plan. " +
        "Do not expose access tokens or private analytics in responses.",
    },
  );
  const client = new PicSeeClient({
    baseUrl: env.PICSEE_API_BASE,
    accessToken: resolved.token,
  });
  // The OpenAI surface lists the same tools for every plan, so skip the plan probe.
  const tier: PicSeePlanTier = resolved.anonymous
    ? "anonymous"
    : openai
      ? "free"
      : listsTools
        ? await detectTier(client)
        : "advanced";
  registerTools(server, client, { tier, openai });
  return { server, client };
}

/**
 * ChatGPT reads a tool's auth policy from the top-level `securitySchemes`
 * field, which the MCP SDK drops from tool definitions; `registerTools` puts it
 * in `_meta.securitySchemes` (the documented back-compat mirror) and we copy it
 * up here.
 */
function mirrorSecuritySchemes(reply: JSONRPCMessage): void {
  const tools = (reply as { result?: { tools?: unknown } }).result?.tools;
  if (!Array.isArray(tools)) return;
  for (const tool of tools as Array<Record<string, unknown>>) {
    const schemes = (tool._meta as { securitySchemes?: unknown } | undefined)
      ?.securitySchemes;
    if (schemes) tool.securitySchemes = schemes;
  }
}

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

function rpcError(
  id: string | number | null,
  code: number,
  message: string,
): JSONRPCMessage {
  return { jsonrpc: "2.0", id: id as string | number, error: { code, message } };
}

async function handleMcpRequest(
  request: Request,
  env: Env,
): Promise<Response> {
  if (request.method === "GET" || request.method === "DELETE") {
    // Stateless server: no server-initiated streams and no session lifecycle.
    return new Response("Method Not Allowed", {
      status: 405,
      headers: { Allow: "POST" },
    });
  }
  if (request.method !== "POST") {
    return new Response("Method Not Allowed", {
      status: 405,
      headers: { Allow: "POST" },
    });
  }

  const url = new URL(request.url);
  const resourcePath = resolveResourcePath(url.pathname);
  const allowFallback = resourcePath !== MCP_AUTH_PATH;
  const accessToken = extractAccessToken(request, env, allowFallback);
  if (accessToken === null) {
    return unauthorizedResponse(
      request,
      resourcePath,
      "Bearer access token required. Obtain one from the OAuth authorization server.",
    );
  }

  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return jsonResponse(rpcError(null, -32700, "Parse error"), 400);
  }

  const messages: JSONRPCMessage[] = Array.isArray(body)
    ? (body as JSONRPCMessage[])
    : [body as JSONRPCMessage];
  if (messages.length === 0) {
    return jsonResponse(rpcError(null, -32600, "Invalid Request"), 400);
  }

  const openai =
    resourcePath === MCP_OPENAI_PATH
      ? { resourceMetadataUrl: resourceMetadataUrl(request, resourcePath) }
      : undefined;
  const listsTools = messages.some(
    (msg) => (msg as { method?: string }).method === "tools/list",
  );
  const { server, client } = await createServer(
    env,
    accessToken,
    listsTools,
    openai,
  );
  const transport = new FetchTransport();
  await server.connect(transport);

  const responses: JSONRPCMessage[] = [];
  try {
    for (const msg of messages) {
      const method = (msg as { method?: string }).method;
      // MCP Events methods are unknown to the SDK, so they skip the transport.
      if (isEventsMethod(method)) {
        // The OpenAI surface shows events before sign-in, so using one has to
        // start the sign-in: a plain JSON-RPC error would be a dead end.
        if (openai && accessToken.anonymous && method !== "events/list") {
          return unauthorizedResponse(
            request,
            resourcePath,
            "Sign in to PicSee to manage click event subscriptions.",
          );
        }
        const reply = await handleEventsMessage(msg, client, {
          anonymous: accessToken.anonymous,
          openai: openai !== undefined,
        });
        if (reply) responses.push(reply);
        continue;
      }
      const reply = await transport.dispatch(msg);
      if (!reply) continue;
      if (method === "initialize") addEventsCapability(reply);
      if (openai && method === "tools/list") mirrorSecuritySchemes(reply);
      responses.push(reply);
    }
  } catch (e) {
    // Only `events/*` throws: an expired sign-in becomes an HTTP 401 challenge.
    if (e instanceof PicSeeApiError && e.httpStatus === 401) {
      return unauthorizedResponse(
        request,
        resourcePath,
        "Your PicSee sign-in has expired. Sign in to PicSee again to continue.",
      );
    }
    throw e;
  } finally {
    await server.close();
  }

  if (responses.length === 0) {
    // All inputs were notifications. Spec: respond 202 Accepted with no body.
    return new Response(null, { status: 202 });
  }

  const responseBody = Array.isArray(body) ? responses : responses[0];
  return jsonResponse(responseBody);
}

/**
 * Runtime-agnostic request router. Both the Cloudflare Worker entrypoint
 * (`export default { fetch }`) and the AWS Lambda adapter (`src/lambda.ts`)
 * call into this with a standard Web `Request` and an `Env` bag — the only
 * thing that differs between platforms is how those two are sourced.
 */
export async function handleRequest(
  request: Request,
  env: Env,
): Promise<Response> {
  const url = new URL(request.url);

  // RFC 9728 OAuth 2.0 Protected Resource Metadata. MCP clients fetch this
  // (URL discovered via the WWW-Authenticate header on a 401) to learn
  // which Authorization Server they should redirect the user to.
  for (const resourcePath of [MCP_BASE_PATH, MCP_AUTH_PATH, MCP_OPENAI_PATH] as const) {
    if (url.pathname === resourceMetadataPath(resourcePath)) {
      return jsonResponse(buildResourceMetadata(request, env, resourcePath));
    }
  }

  if (isMcpPath(url.pathname)) {
    return handleMcpRequest(request, env);
  }

  return new Response("Not found", { status: 404 });
}

export default {
  fetch(request: Request, env: Env): Promise<Response> {
    return handleRequest(request, env);
  },
};
