import type { JSONRPCMessage } from "@modelcontextprotocol/sdk/types.js";
import { PicSeeApiError, type PicSeeClient } from "./picsee-client.ts";

/**
 * MCP Events (SEP beta), shaped for ChatGPT. The SDK does not know these
 * methods, so `handleMcpRequest` routes them here before the transport.
 * Only webhook delivery is supported: PicSee's worker posts click batches to
 * the subscriber's URL, signed with the secret the client sends.
 */
export const EVENTS_EXTENSION = "io.modelcontextprotocol/events";

const EVENT_NAME = "link.clicked";

const INVALID_PARAMS = -32602;
const INTERNAL_ERROR = -32603;
const CALLBACK_ENDPOINT_ERROR = -32015;
const NOT_FOUND = -32023;
const FORBIDDEN = -32024;
const RESOURCE_EXHAUSTED = -32025;
const UNSUPPORTED = -32026;

const EVENTS_METHODS = new Set([
  "events/list",
  "events/subscribe",
  "events/unsubscribe",
]);

export function isEventsMethod(method: unknown): boolean {
  return typeof method === "string" && EVENTS_METHODS.has(method);
}

/**
 * Adds the events capability to an `initialize` reply. The SDK drops
 * capabilities it does not know, so it is patched onto the reply here.
 * ChatGPT reads `capabilities.events`; the extension entry is the SEP's form.
 */
export function addEventsCapability(reply: JSONRPCMessage): void {
  const result = (reply as { result?: { capabilities?: Record<string, unknown> } })
    .result;
  const capabilities = result?.capabilities;
  if (!capabilities) return;
  capabilities.events = {};
  capabilities.extensions = {
    ...(capabilities.extensions as Record<string, unknown> | undefined),
    [EVENTS_EXTENSION]: {},
  };
}

const nullableString = { type: ["string", "null"] };

const CLICK_SCHEMA = {
  type: "object",
  required: ["id", "occurred_at", "link", "path_param", "destination_url", "visitor"],
  properties: {
    id: {
      type: "string",
      description: "Event ID starting with `clk_` (`clk_test_` for test events). Use it to deduplicate.",
    },
    occurred_at: {
      type: "string",
      format: "date-time",
      description: "When the click happened (ISO 8601, UTC, milliseconds).",
    },
    link: {
      type: "object",
      required: ["id", "short_url", "external_id"],
      properties: {
        id: { type: "string", description: "The short link's `mapId`, as a string." },
        short_url: { type: "string" },
        external_id: nullableString,
      },
    },
    path_param: {
      type: ["object", "null"],
      description: "The path appended to the short link when Path-based URL Parameters are enabled.",
      required: ["value", "key"],
      properties: {
        value: { type: "string" },
        key: { type: "string" },
      },
    },
    destination_url: {
      type: "string",
      description: "The URL the visitor was redirected to. Truncated if longer than 1 KB.",
    },
    visitor: {
      type: "object",
      required: ["id", "is_unique"],
      properties: {
        id: {
          ...nullableString,
          description: "Hashed visitor ID, the same for one browser on one short-link domain within the group.",
        },
        is_unique: { type: "boolean" },
      },
    },
    geo: {
      type: "object",
      properties: { country: nullableString, city: nullableString },
    },
    device: {
      type: "object",
      properties: {
        type: { type: "string", enum: ["mobile", "desktop"] },
        os: nullableString,
        browser: nullableString,
        language: nullableString,
      },
    },
    referrer: {
      type: "object",
      properties: { host: nullableString, path: nullableString },
    },
    fingerprint: {
      type: "object",
      properties: { ip_hash: nullableString, ua_hash: nullableString },
    },
  },
};

// No `additionalProperties: false`: fields are only ever added.
const PAYLOAD_SCHEMA = {
  type: "object",
  required: ["endpoint_id", "clicks"],
  properties: {
    endpoint_id: {
      type: "string",
      description: "The Webhook ID (the subscription ID for subscriptions).",
    },
    test: {
      type: "boolean",
      description: "`true` for test events sent from the PicSee website.",
    },
    clicks: { type: "array", maxItems: 100, items: CLICK_SCHEMA },
  },
};

const LINK_CLICKED_EVENT = {
  name: EVENT_NAME,
  title: "Short link clicked",
  description:
    "Fires when a PicSee short link bound to this subscription's Webhook is clicked. " +
    "Subscribing only creates the Webhook: after subscribing, bind it to the short links to watch, " +
    "with the `edit_short_link` tool (`webhookEndpoints`; find the Webhook ID with `list_webhooks`) " +
    "or in the link editor on PicSee. One delivery carries up to 100 clicks in `data.clicks`.",
  delivery: ["webhook"],
  inputSchema: { type: "object", properties: {}, additionalProperties: false },
  payloadSchema: PAYLOAD_SCHEMA,
};

type RpcId = string | number;

interface EventsParams {
  name?: unknown;
  delivery?: { mode?: unknown; url?: unknown; secret?: unknown } | null;
}

function result(id: RpcId, value: Record<string, unknown>): JSONRPCMessage {
  return { jsonrpc: "2.0", id, result: value } as JSONRPCMessage;
}

function error(
  id: RpcId,
  code: number,
  message: string,
  data?: Record<string, unknown>,
): JSONRPCMessage {
  return {
    jsonrpc: "2.0",
    id,
    error: data === undefined ? { code, message } : { code, message, data },
  } as JSONRPCMessage;
}

const isUnauthorized = (e: unknown) =>
  e instanceof PicSeeApiError && e.httpStatus === 401;

async function subscribe(
  id: RpcId,
  params: EventsParams,
  client: PicSeeClient,
  anonymous: boolean,
): Promise<JSONRPCMessage> {
  if (anonymous) {
    return error(id, FORBIDDEN, "Sign in to PicSee to subscribe to click events.");
  }
  if (params.name !== EVENT_NAME) {
    return error(id, NOT_FOUND, `Unknown event: ${String(params.name)}`, { kind: "event" });
  }
  const mode = params.delivery?.mode;
  if (mode !== "webhook") {
    return error(id, UNSUPPORTED, "Only webhook delivery is supported.", {
      feature: "deliveryMode",
      value: mode ?? null,
    });
  }
  const { url, secret } = params.delivery ?? {};
  if (typeof url !== "string" || typeof secret !== "string") {
    return error(id, INVALID_PARAMS, "delivery.url and delivery.secret are required.");
  }

  try {
    const res = (await client.subscribeWebhook({ url, secret, eventName: EVENT_NAME })) as {
      data?: { id?: string; refreshBefore?: string };
    };
    return result(id, {
      id: res?.data?.id,
      refreshBefore: res?.data?.refreshBefore,
      cursor: null,
      truncated: false,
    });
  } catch (e) {
    if (isUnauthorized(e)) throw e;
    if (e instanceof PicSeeApiError) {
      if (e.code === "PUB00002") {
        return error(id, INVALID_PARAMS, e.upstreamMessage ?? e.message);
      }
      if (e.code === "PUB00016") {
        return error(
          id,
          RESOURCE_EXHAUSTED,
          `This PicSee account already has the maximum number of Webhooks for its API plan (${e.limit}). Delete a Webhook in PicSee (Settings → API Settings → Webhook) or upgrade the API plan, then try again.`,
          { limit: "webhooks", max: e.limit },
        );
      }
      if (e.code === "PUB00017") {
        return error(id, CALLBACK_ENDPOINT_ERROR, "CallbackEndpointError", {
          reason: e.reason,
        });
      }
    }
    return error(id, INTERNAL_ERROR, e instanceof Error ? e.message : String(e));
  }
}

// Unsubscribing is idempotent: every outcome but an expired sign-in is `{}`.
async function unsubscribe(
  id: RpcId,
  params: EventsParams,
  client: PicSeeClient,
  anonymous: boolean,
): Promise<JSONRPCMessage> {
  if (anonymous) {
    return error(id, FORBIDDEN, "Sign in to PicSee to manage click event subscriptions.");
  }
  const url = params.delivery?.url;
  if (params.name === EVENT_NAME && typeof url === "string") {
    try {
      await client.unsubscribeWebhook({ url, eventName: EVENT_NAME });
    } catch (e) {
      if (isUnauthorized(e)) throw e;
      // Neither the URL nor the token goes into the log.
      const code = e instanceof PicSeeApiError ? `${e.httpStatus} ${e.code}` : "network";
      console.warn(`events/unsubscribe failed: ${code}`);
    }
  }
  return result(id, {});
}

/**
 * Handles one `events/*` message. Notifications (no `id`) return null.
 * A 401 from the PicSee API is thrown as `PicSeeApiError` so the caller can
 * answer with HTTP 401.
 */
export async function handleEventsMessage(
  msg: JSONRPCMessage,
  client: PicSeeClient,
  { anonymous, openai }: { anonymous: boolean; openai: boolean },
): Promise<JSONRPCMessage | null> {
  const { id, method, params } = msg as {
    id?: RpcId | null;
    method?: string;
    params?: EventsParams;
  };
  if (id === undefined || id === null) return null;
  const p: EventsParams = params && typeof params === "object" ? params : {};

  switch (method) {
    case "events/list":
      // Like its tools, the OpenAI surface lists events before sign-in, so a
      // scan without a token still finds them. Subscribing needs sign-in.
      return result(id, { events: anonymous && !openai ? [] : [LINK_CLICKED_EVENT] });
    case "events/subscribe":
      return subscribe(id, p, client, anonymous);
    case "events/unsubscribe":
      return unsubscribe(id, p, client, anonymous);
    default:
      return error(id, -32601, "Method not found");
  }
}
