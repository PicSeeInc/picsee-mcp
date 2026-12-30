import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import type {
  CallToolResult,
  TextContent,
} from "@modelcontextprotocol/sdk/types.js";
import { z } from "zod";
import {
  PicSeeApiError,
  PicSeeClient,
  type PicSeePlanTier,
} from "./picsee-client.ts";

const TIME_FORMAT_HINT = "Taipei time in `YYYY-MM-DDTHH:mm:ss` format.";

const TARGET_DEVICES = [
  "ios_android",
  "ios",
  "ios_store",
  "android",
  "android_store",
  "ios_line",
  "ios_safari",
  "android_fb",
  "pc_mac",
  "pc",
  "mac",
  "facebook",
  "twitter",
] as const;

const utmSchema = z
  .object({
    source: z.string().optional().describe("utm_source"),
    medium: z.string().optional().describe("utm_medium"),
    campaign: z.string().optional().describe("utm_campaign"),
    term: z.string().optional().describe("utm_term"),
    content: z.string().optional().describe("utm_content"),
  })
  .describe(
    "UTM parameters appended to the destination URL. Pass `null` on edit to clear all previously set UTM values.",
  );

const targetSchema = z.object({
  target: z
    .enum(TARGET_DEVICES)
    .describe(
      "Device / source bucket. `ios_android` = all mobile, `pc_mac` = all desktop. App-store buckets (`ios_store`, `android_store`) redirect installed-app users only.",
    ),
  url: z
    .string()
    .url()
    .describe("Destination URL for visitors matching this bucket."),
});

const pathFormatSchema = z.object({
  key: z
    .string()
    .describe(
      "Name of the GET parameter that decides the destination URL (Path Parameterization add-on, Advanced plan).",
    ),
});

// `note` and `tags` are private to the link owner (never shown to visitors),
// so the PicSee API accepts them from every API plan.
const noteSchema = z.string().max(100);
const tagsSchema = z.array(z.string().min(2).max(30)).max(3);

const NOTE_DESCRIPTION =
  "Private note on the link, up to 100 characters. Only the link owner sees it (in the PicSee web app and in `list_short_links` / `get_link_overview`); visitors never do. Available on every plan.";

const TAGS_LIMIT_NOTE =
  "Tags are lowercased and de-duplicated. If the account's existing tags plus the new tag names in this request exceed the account's tag limit, none of the tags in this request are applied and no error is returned — check `tags` in the response (`[]` means none were applied).";

const CREATE_TAGS_DESCRIPTION = `Up to 3 tag names, 2-30 characters each. Reuse existing names from \`get_my_tags\` where possible. ${TAGS_LIMIT_NOTE} Available on every plan.`;

const EDIT_TAGS_DESCRIPTION = `Replaces the link's whole tag set: to keep existing tags, include them too. \`[]\` or \`null\` removes every tag. Up to 3 tag names, 2-30 characters each. ${TAGS_LIMIT_NOTE} In that case the link keeps its existing tags. Available on every plan.`;

const FEATURED_DESCRIPTION =
  "The Featured Page is the GEO/SEO page at `https://<domain>/featured.html` for the link's own brand short domain or PicSee subdomain; links on a shared domain such as `pse.is` cannot be added (`PUB00013`). Each domain holds a limited number of links, set by the PicSee membership plan (`PUB00012` when full). `PUB00014`: the domain is not active yet, or no longer active. `PUB00015`: the group's plan has expired or does not include the Featured Page. Advanced API plan only.";

function textResult(data: unknown): CallToolResult {
  const text: TextContent = {
    type: "text",
    text: typeof data === "string" ? data : JSON.stringify(data, null, 2),
  };
  return { content: [text] };
}

function errorResult(message: string, details?: unknown): CallToolResult {
  const payload =
    details === undefined
      ? { error: { message } }
      : {
          error: {
            message,
            ...(typeof details === "object" && details !== null
              ? details
              : { details }),
          },
        };
  return {
    content: [{ type: "text", text: JSON.stringify(payload, null, 2) }],
    isError: true,
  };
}

/**
 * Tool-level OAuth challenge for the OpenAI surface. ChatGPT shows its PicSee
 * sign-in UI only when an error result carries `_meta["mcp/www_authenticate"]`
 * with both `error` and `error_description`.
 * https://developers.openai.com/plugins/build/auth#triggering-authentication-ui
 */
function authRequiredResult(
  resourceMetadataUrl: string,
  error: "insufficient_scope" | "invalid_token",
  description: string,
): CallToolResult {
  return {
    content: [{ type: "text", text: description }],
    _meta: {
      "mcp/www_authenticate": [
        `Bearer resource_metadata="${resourceMetadataUrl}", error="${error}", error_description="${description}"`,
      ],
    },
    isError: true,
  };
}

// PicSee error code for "this API is only available to Advanced plan users".
const PLAN_REQUIRED_CODE = "PUB00003";

async function invoke<T>(
  fn: () => Promise<T>,
  resourceMetadataUrl?: string,
): Promise<CallToolResult> {
  try {
    return textResult(await fn());
  } catch (e) {
    // The current PicSee API rejects Advanced-only `edit_short_link` fields
    // from non-Advanced accounts with HTTP 403 + `PUB00201`. Older API
    // versions answered any non-Advanced edit with HTTP 401 + `PUB00003`.
    // Either way it is a plan error, not an expired sign-in, so it falls
    // through to the plain error result below.
    if (
      resourceMetadataUrl &&
      e instanceof PicSeeApiError &&
      e.httpStatus === 401 &&
      e.code !== PLAN_REQUIRED_CODE
    ) {
      return authRequiredResult(
        resourceMetadataUrl,
        "invalid_token",
        "Your PicSee sign-in has expired. Sign in to PicSee again to continue.",
      );
    }
    if (e instanceof PicSeeApiError) {
      return errorResult(e.upstreamMessage ?? e.message, {
        code: e.code,
        httpStatus: e.httpStatus,
      });
    }
    return errorResult(
      e instanceof Error ? e.message : `Unknown error: ${String(e)}`,
    );
  }
}

const ANONYMOUS_DOMAIN = "pse.is";

// Explicit tool annotations, required for OpenAI plugin review:
// https://developers.openai.com/plugins/plugin-guidelines#correct-annotation
// Account / analytics lookups only touch the caller's own PicSee account.
const READ_ONLY_ANNOTATIONS = {
  readOnlyHint: true,
  destructiveHint: false,
  openWorldHint: false,
} as const;

// Human-readable tool names. Sent as both the top-level `title` and
// `annotations.title`; the Claude Directory requires a title on every tool.
const TOOL_TITLES: Record<string, string> = {
  create_short_link: "Create Short Link",
  get_api_status: "Get API Plan Status",
  get_api_usage_by_external_id: "Get API Usage by External ID",
  get_my_domains: "List My Short Domains",
  get_my_tags: "List My Tags",
  get_my_tracking_tools: "List My Tracking Tools",
  list_webhooks: "List Webhooks",
  list_short_links: "List Short Links",
  edit_short_link: "Edit Short Link",
  delete_short_link: "Delete or Recover Short Link",
  get_link_overview: "Get Link Overview",
  get_link_daily_clicks: "Get Link Daily Clicks",
  get_link_hourly_clicks: "Get Link Hourly Clicks",
  get_link_platforms: "Get Link Clicks by Device",
  get_link_referrers: "Get Link Clicks by Referrer",
  get_link_regions: "Get Link Clicks by Country",
  get_link_audience_labels: "Get Link Audience Labels",
};

const withTitle = (name: string, config: Record<string, unknown>) => {
  const title = TOOL_TITLES[name];
  if (!title) return config;
  const annotations = (config.annotations ?? {}) as Record<string, unknown>;
  return { ...config, title, annotations: { ...annotations, title } };
};

const OAUTH_SCOPES = ["user:read", "user:write"];

// Tools that also work without PicSee sign-in (on the fallback token).
const ANONYMOUS_TOOLS = new Set(["create_short_link"]);

export interface OpenAISurfaceOptions {
  /** Protected resource metadata URL advertised in tool-level OAuth challenges. */
  resourceMetadataUrl: string;
}

export interface RegisterToolsOptions {
  /**
   * Caller's surface tier:
   * - `anonymous` — fallback-token caller. Only `create_short_link`, and the
   *   `domain` is forced to `pse.is` regardless of input.
   * - `free` — authenticated Free / Basic plan. All non-Advanced tools and
   *   fields are exposed (including `note` / `tags` on create and edit);
   *   Advanced-only ones are hidden so the model doesn't waste tokens on
   *   calls that would `PUB00201` / `PUB00003`.
   * - `advanced` — full tool surface.
   */
  tier?: PicSeePlanTier;
  /**
   * OpenAI plugin surface (`/mcp/openai`, "mixed" auth in ChatGPT / Codex).
   * Every tool is listed with its full schema whatever the caller's plan or
   * sign-in state, so the tool set approved in plugin review is the same for
   * every user. Each tool declares `securitySchemes`, and anonymous calls to
   * sign-in-only tools (or calls whose token PicSee rejects) return an OAuth
   * challenge so ChatGPT can show its sign-in UI.
   */
  openai?: OpenAISurfaceOptions;
}

export function registerTools(
  server: McpServer,
  client: PicSeeClient,
  options: RegisterToolsOptions = {},
): void {
  const { tier = "free", openai } = options;
  const anonymous = tier === "anonymous";
  const advanced = tier === "advanced";
  const showAdvanced = advanced || openai !== undefined;
  const advancedNote = openai ? " Requires a PicSee Advanced plan." : "";

  // On the OpenAI surface, attach each tool's `securitySchemes` (ChatGPT reads
  // `_meta.securitySchemes`; `index.ts` mirrors it to the top-level field).
  const register = ((name: string, rawConfig: Record<string, unknown>, cb: unknown) => {
    const config = withTitle(name, rawConfig);
    return server.registerTool(
      name,
      openai
        ? {
            ...config,
            _meta: {
              securitySchemes: ANONYMOUS_TOOLS.has(name)
                ? [{ type: "noauth" }, { type: "oauth2", scopes: OAUTH_SCOPES }]
                : [{ type: "oauth2", scopes: OAUTH_SCOPES }],
            },
          }
        : config,
      cb as never,
    );
  }) as typeof server.registerTool;

  const call = <T>(fn: () => Promise<T>) =>
    invoke(fn, openai?.resourceMetadataUrl);

  // Handler wrapper for tools that need a PicSee account. Anonymous callers only
  // reach these on the OpenAI surface, where they get the sign-in challenge.
  const signedIn = <T>(fn: () => Promise<T>): Promise<CallToolResult> =>
    openai && anonymous
      ? Promise.resolve(
          authRequiredResult(
            openai.resourceMetadataUrl,
            "insufficient_scope",
            "Sign in to PicSee to use this tool.",
          ),
        )
      : call(fn);

  // ────────────────────────────────────────────
  // Short Link creation — available to every tier
  // ────────────────────────────────────────────

  const createLinkBaseSchema = {
    url: z
      .string()
      .url()
      .max(2048)
      .describe("Destination URL the short link should redirect to. Required."),
    encodeId: z
      .string()
      .min(3)
      .max(90)
      .optional()
      .describe(
        "Custom slug (3-90 chars; English letters, digits, `_`, `-`, or Chinese). Must be globally unique on PicSee — conflicts return `PUB00503`. Omit to let PicSee auto-generate.",
      ),
    domain: z
      .string()
      .optional()
      .describe(
        "Domain to host the short link on (e.g. `pse.is` or one of the BSDs from `get_my_domains`). Falls back to the account default when omitted or invalid.",
      ),
    externalId: z
      .string()
      .min(1)
      .max(100)
      .optional()
      .describe(
        "Free-form identifier (1-100 chars) for grouping / attributing links. Surfaces in `list_short_links` filters and `get_api_usage_by_external_id`. When the user has not specified a value, you (the calling AI agent) SHOULD default this to your own product name so the account owner can attribute API usage back to the agent that created the link — e.g. `Claude Code`, `Codex`, `Cursor`, `ChatGPT`, `Gemini CLI`, `Copilot`. Use the canonical product name only; do not include version numbers or session IDs. If the user explicitly provides an `externalId`, always honor their value instead.",
      ),
  };

  // Fields any signed-in account can set, whatever its API plan. Never applied
  // for anonymous callers: they all share one fallback account.
  const createLinkSignedInSchema = {
    note: noteSchema.optional().describe(NOTE_DESCRIPTION),
    tags: tagsSchema.optional().describe(CREATE_TAGS_DESCRIPTION),
  };

  // The PicSee API accepts every field below, `utm` included, only from
  // Advanced accounts; anything else gets `PUB00201`.
  const createLinkAdvancedSchema = {
    utm: utmSchema.optional(),
    title: z
      .string()
      .min(3)
      .max(300)
      .optional()
      .describe("Custom OG / preview title (3-300 chars)."),
    description: z
      .string()
      .min(3)
      .max(300)
      .optional()
      .describe("Custom OG / preview description (3-300 chars)."),
    imageUrl: z
      .string()
      .url()
      .optional()
      .describe("Custom OG / preview image URL (http/https)."),
    targets: z
      .array(targetSchema)
      .optional()
      .describe(
        "Device / source-specific redirect overrides — e.g. send iOS users to the App Store while desktop users see the marketing site.",
      ),
    fbPixel: z
      .string()
      .optional()
      .describe(
        "Meta Pixel ID. Only pixels saved on the PicSee web app are valid — discover them via `get_my_tracking_tools`.",
      ),
    gTag: z
      .string()
      .optional()
      .describe(
        "Google Tag Manager container ID. Only GTMs saved on the PicSee web app are valid — discover them via `get_my_tracking_tools`.",
      ),
    pathFormat: pathFormatSchema
      .optional()
      .describe("Path Parameterization config (paid Advanced add-on)."),
    expireTime: z
      .string()
      .optional()
      .describe(
        `Expiration time for the new link, in ${TIME_FORMAT_HINT} Must be in the future (\`PUB00509\` otherwise). Requires a PicSee membership plan that includes custom expiration (\`PUB00508\` otherwise). The link stops redirecting after this time. If this call fails, the link is not created.`,
      ),
    featured: z
      .boolean()
      .optional()
      .describe(
        `\`true\` adds the new link to the Featured Page of its domain. ${FEATURED_DESCRIPTION} \`false\` or omitted: not added. If the link cannot be added, the link is not created.`,
      ),
  };

  const createLinkResponseNote =
    "The response contains `picseeUrl`, the shortened link ready to share, and `mapId`.";

  const createLinkDescription = openai
    ? `Create a new PicSee short link from a destination URL. \`url\` is required; every other field is optional. ${createLinkResponseNote} It also contains \`tags\` (the tags actually applied) when \`tags\` was sent, and \`featured\` when \`featured\` was sent. Without PicSee sign-in, links are always created on \`${ANONYMOUS_DOMAIN}\` and \`domain\` is ignored. The \`note\` and \`tags\` fields require PicSee sign-in (any plan). The \`utm\`, \`title\`, \`description\`, \`imageUrl\`, \`targets\`, \`fbPixel\`, \`gTag\`, \`pathFormat\`, \`expireTime\`, and \`featured\` fields require PicSee sign-in and an Advanced plan (\`PUB00201\` otherwise).`
    : anonymous
    ? `Create a new PicSee short link from a destination URL. \`url\` is required; every other field is optional. Anonymous callers are pinned to the \`${ANONYMOUS_DOMAIN}\` domain — any \`domain\` value supplied is ignored. ${createLinkResponseNote}`
    : advanced
    ? `Create a new PicSee short link from a destination URL. \`url\` is required; every other field is optional. ${createLinkResponseNote} It also contains \`tags\` (the tags actually applied) when \`tags\` was sent, and \`featured\` when \`featured\` was sent.`
    : `Create a new PicSee short link from a destination URL. \`url\` is required; every other field is optional. ${createLinkResponseNote} It also contains \`tags\` (the tags actually applied) when \`tags\` was sent. (Advanced-plan fields like UTM parameters, custom OG metadata, device targets, tracking pixels, expiration time, and Featured Page are hidden because this account isn't on the Advanced plan.)`;

  register(
    "create_short_link",
    {
      description: createLinkDescription,
      inputSchema: {
        ...createLinkBaseSchema,
        ...(anonymous && !openai ? {} : createLinkSignedInSchema),
        ...(showAdvanced ? createLinkAdvancedSchema : {}),
      },
      // Additive write that publishes a link to an arbitrary destination URL.
      annotations: {
        readOnlyHint: false,
        destructiveHint: false,
        openWorldHint: true,
      },
    },
    async (args) => {
      // The OpenAI surface lists the sign-in-only and Advanced fields to
      // everyone; never apply them on the shared fallback account.
      if (
        openai &&
        anonymous &&
        [
          ...Object.keys(createLinkSignedInSchema),
          ...Object.keys(createLinkAdvancedSchema),
        ].some((k) => (args as Record<string, unknown>)[k] !== undefined)
      ) {
        return authRequiredResult(
          openai.resourceMetadataUrl,
          "insufficient_scope",
          "Sign in to PicSee to set notes, tags, UTM parameters, link previews, device targets, tracking pixels, expiration times, or Featured Page.",
        );
      }
      return call(() =>
        client.createLink(
          anonymous ? { ...args, domain: ANONYMOUS_DOMAIN } : args,
        ),
      );
    },
  );

  if (anonymous && !openai) return;

  // ────────────────────────────────────────────
  // Account
  // ────────────────────────────────────────────

  register(
    "get_api_status",
    {
      description:
        "Return the calling account's API plan, lifetime quota, current period usage, and the plan expiration date. Use this before bulk operations to confirm there is remaining quota, or when the user asks about their PicSee plan.",
      annotations: READ_ONLY_ANNOTATIONS,
    },
    async () => signedIn(() => client.getApiStatus()),
  );

  register(
    "get_api_usage_by_external_id",
    {
      description:
        "Return the number of API-created short links grouped by `externalId` over a time window (default last 30 days, max 31-day range). Useful for attributing API usage to specific campaigns / clients.",
      inputSchema: {
        startTime: z
          .string()
          .optional()
          .describe(
            `Range start. ${TIME_FORMAT_HINT} Defaults to 30 days before endTime.`,
          ),
        endTime: z
          .string()
          .optional()
          .describe(`Range end. ${TIME_FORMAT_HINT} Defaults to the current hour.`),
      },
      annotations: READ_ONLY_ANNOTATIONS,
    },
    async (args) => signedIn(() => client.getApiUsageByExternalId(args)),
  );

  register(
    "get_my_domains",
    {
      description:
        "List every short-link domain available to the account: brand short domains (BSDs) owned by the account, PicSee subdomains, and the shared root domain. Each entry flags HTTPS support and whether it is the account default. Call this before `create_short_link` if the user wants to pick a non-default domain.",
      annotations: READ_ONLY_ANNOTATIONS,
    },
    async () => signedIn(() => client.getDomains()),
  );

  register(
    "get_my_tags",
    {
      description:
        "List the account's previously-created tags as `{ id, value }` pairs. The `value` strings are exactly what the `tags` array on `create_short_link` / `edit_short_link` accepts. Call this to offer the user a tag picker instead of asking them to retype tag names.",
      annotations: READ_ONLY_ANNOTATIONS,
    },
    async () => signedIn(() => client.getTags()),
  );

  register(
    "get_my_tracking_tools",
    {
      description:
        "List previously-used UTM sources / mediums and saved Meta Pixels + Google Tag Manager containers on the account. Use this to populate dropdowns when assembling tracking parameters for a new short link, rather than having the user retype IDs.",
      annotations: READ_ONLY_ANNOTATIONS,
    },
    async () => signedIn(() => client.getTrackingTools()),
  );

  register(
    "list_webhooks",
    {
      description:
        "List the account's Webhooks as `{ id, name, status, expireTime }`. Includes Webhooks created on the PicSee website and click subscriptions created by AI assistants (their names start with `AI Agent` followed by the creation time). Use the `id` values in `webhookEndpoints` on `edit_short_link` to send a link's clicks to a Webhook. Only `active` Webhooks can be newly bound. `expireTime` is Taipei time; `null` means it does not expire.",
      annotations: READ_ONLY_ANNOTATIONS,
    },
    async () => signedIn(() => client.listWebhooks()),
  );

  // ────────────────────────────────────────────
  // Short Link CRUD
  // ────────────────────────────────────────────

  const listLinksBaseSchema = {
    limit: z
      .number()
      .int()
      .min(1)
      .max(50)
      .optional()
      .describe("Page size, default 20, max 50."),
    startTime: z
      .string()
      .optional()
      .describe(
        `Return links created at or before this timestamp. ${TIME_FORMAT_HINT} Defaults to now.`,
      ),
    prevMapId: z
      .number()
      .int()
      .optional()
      .describe(
        "Cursor: return links with `mapId` older than this value. Combine with `startTime` for AND filtering.",
      ),
    isAPI: z
      .boolean()
      .optional()
      .describe(
        "`true` (default) returns only API-created links; `false` returns only links created via the web app.",
      ),
    isStar: z
      .boolean()
      .optional()
      .describe("`true` returns only starred links. Default `false`."),
    isFeatured: z
      .boolean()
      .optional()
      .describe(
        "`true` returns only links currently added to this group's Featured Pages (including links added on the PicSee web app, and links over a domain's limit that the page doesn't show yet). With `true`, `isAPI`, `isStar`, and `search` are ignored. `false` or omitted applies no Featured Page filter at all — unlike `isStar: false`, it does not mean \"only links that are not featured\". Available on every plan.",
      ),
    externalId: z
      .string()
      .optional()
      .describe("Filter to links tagged with this exact `externalId`."),
  };

  const listLinksAdvancedSchema = {
    search: z
      .object({
        encodeId: z
          .string()
          .optional()
          .describe("Exact slug match. Priority 1 — overrides every other search field."),
        authorId: z
          .number()
          .int()
          .optional()
          .describe("Filter by link author's PicSee ID. Priority 2."),
        tag: z
          .string()
          .min(3)
          .max(30)
          .optional()
          .describe("Filter by tag name (3-30 chars). Priority 3."),
        keyword: z
          .string()
          .min(3)
          .max(30)
          .optional()
          .describe("Substring search across the link record (3-30 chars). Priority 4."),
      })
      .optional()
      .describe("Search filters; passed in the request body. Priority order encodeId > authorId > tag > keyword."),
  };

  const listLinksDescription =
    "List short links on the account, newest first, with cursor-style pagination via `prevMapId`. By default returns only API-created links — set `isAPI: false` to fetch links created on the website instead. Each link includes its private `note` and `expireTime` (`null` when not set; `expireTime` is Taipei time and can be passed straight to `edit_short_link`), `featured` (`true` when the link is on this group's Featured Page), and `webhookEndpoints` (IDs of the Webhooks bound to the link, `[]` when none).";

  register(
    "list_short_links",
    {
      description: openai
        ? `${listLinksDescription} The \`search\` filters require a PicSee Advanced plan.`
        : advanced
        ? listLinksDescription
        : `${listLinksDescription} (Advanced-plan search filters are hidden because this account isn't on the Advanced plan.)`,
      inputSchema: {
        ...listLinksBaseSchema,
        ...(showAdvanced ? listLinksAdvancedSchema : {}),
      },
      annotations: READ_ONLY_ANNOTATIONS,
    },
    async (args) => signedIn(() => client.listLinks(args)),
  );

  // Every signed-in plan can edit `note`, `tags` and `webhookEndpoints`; the
  // other fields are Advanced-only (`PUB00201`).
  const editLinkSignedInSchema = {
    encodeId: z
      .string()
      .describe("Slug of the link to edit (e.g. `5b93x9`). Required."),
    note: noteSchema
      .nullable()
      .optional()
      .describe(
        `${NOTE_DESCRIPTION} \`null\` or an empty string clears the note; omit to leave it unchanged.`,
      ),
    tags: tagsSchema.nullable().optional().describe(EDIT_TAGS_DESCRIPTION),
    webhookEndpoints: z
      .array(z.string())
      .max(10)
      .optional()
      .describe(
        "IDs of the Webhooks that receive this link's clicks (up to 10; get IDs from `list_webhooks`). Replaces the link's whole set: read the link's current `webhookEndpoints` with `list_short_links` first and send the complete list, or existing bindings are removed. `[]` unbinds every Webhook; omit to leave bindings unchanged. Newly added Webhooks must be `active` (`PUB00011` otherwise); the number of links bound to Webhooks is limited by the API plan (`PUB00010`). Edit links one at a time: the API allows one edit per second. Available on every plan.",
      ),
  };

  const editLinkAdvancedSchema = {
    url: z
      .string()
      .url()
      .max(2048)
      .optional()
      .describe(
        "New destination URL. PicSee may reject the switch with `PUB00510` if the new origin is on a different brand.",
      ),
    domain: z.string().optional(),
    title: z.string().min(3).max(300).optional(),
    description: z.string().min(3).max(300).optional(),
    imageUrl: z.string().url().optional(),
    targets: z.array(targetSchema).optional(),
    fbPixel: z
      .string()
      .nullable()
      .optional()
      .describe("Meta Pixel ID, or `null` to clear."),
    gTag: z
      .string()
      .nullable()
      .optional()
      .describe("GTM container ID, or `null` to clear."),
    utm: utmSchema.nullable().optional(),
    expireTime: z
      .string()
      .nullable()
      .optional()
      .describe(
        `Future expiration in ${TIME_FORMAT_HINT}; pass \`null\` to remove an existing expiration. Setting expirations requires the appropriate add-on.`,
      ),
    featured: z
      .boolean()
      .optional()
      .describe(
        `\`true\` adds the link to the Featured Page of its domain; \`false\` removes it (also from the Featured Page of a domain the link has since moved away from). Omit to leave it unchanged. Adding a link that is already there, or removing one that isn't, succeeds. ${FEATURED_DESCRIPTION} If this fails, no other field in the request is saved.`,
      ),
  };

  const editLinkResponseNote =
    "The response is `{ result: \"success\", mapId }`, plus `tags` (the link's tags after the edit) when `tags` was sent";

  register(
    "edit_short_link",
    {
      description: openai
        ? `Update properties on an existing short link. Every field is optional — only provided fields are modified. Pass \`null\` for \`note\`, \`tags\`, \`fbPixel\`, \`gTag\`, \`utm\`, or \`expireTime\` to clear them. ${editLinkResponseNote}, and \`featured\` when \`featured\` was sent. \`note\`, \`tags\` and \`webhookEndpoints\` work on every plan; every other field requires a PicSee Advanced plan (\`PUB00201\` otherwise, and nothing in the request is saved).`
        : advanced
        ? `Update properties on an existing short link. Every field is optional — only provided fields are modified. Pass \`null\` for \`note\`, \`tags\`, \`fbPixel\`, \`gTag\`, \`utm\`, or \`expireTime\` to clear them. ${editLinkResponseNote}, and \`featured\` when \`featured\` was sent.`
        : `Update the private note, the tags, and the Webhook bindings on an existing short link. Only provided fields are modified. Pass \`null\` for \`note\` or \`tags\` to clear them. ${editLinkResponseNote}.`,
      inputSchema: {
        ...editLinkSignedInSchema,
        ...(showAdvanced ? editLinkAdvancedSchema : {}),
      },
      // Overwrites a live link, and the new destination can be any URL.
      annotations: {
        readOnlyHint: false,
        destructiveHint: true,
        openWorldHint: true,
      },
    },
    async ({ encodeId, ...body }) => signedIn(() => client.editLink(encodeId, body)),
  );

  register(
    "delete_short_link",
    {
      description:
        "Move a short link to the trash (default), or restore one that is currently in the trash. Starred links cannot be deleted (`PUB00706`); links trashed >30 days cannot be recovered (`PUB00704`).",
      inputSchema: {
        encodeId: z.string().describe("Slug of the target short link."),
        value: z
          .enum(["delete", "recover"])
          .default("delete")
          .describe("`delete` = move to trash, `recover` = restore from trash."),
      },
      // Trashed links stop redirecting and are lost for good after 30 days.
      annotations: {
        readOnlyHint: false,
        destructiveHint: true,
        openWorldHint: false,
      },
    },
    async ({ encodeId, value }) =>
      signedIn(() => client.deleteOrRecoverLink(encodeId, value)),
  );

  // ────────────────────────────────────────────
  // Analytics
  // ────────────────────────────────────────────

  register(
    "get_link_overview",
    {
      description:
        "Get the headline analytics for one short link: total clicks, unique clicks, destination URL, domain, HTTPS flag, and creation time, plus the link's private `note` and `expireTime` (`null` when not set; `expireTime` is Taipei time and can be passed straight to `edit_short_link`). Use this for a quick at-a-glance summary; reach for the more specific analytics tools when the user asks for breakdowns.",
      inputSchema: {
        encodeId: z.string().describe("Slug of the short link."),
      },
      annotations: READ_ONLY_ANNOTATIONS,
    },
    async ({ encodeId }) => signedIn(() => client.getLinkOverview(encodeId)),
  );

  register(
    "get_link_daily_clicks",
    {
      description:
        "Time-series of total and unique clicks aggregated by day for one short link. Default window is the last 30 days; Advanced plan can look back up to 365 days, other plans capped at 30.",
      inputSchema: {
        encodeId: z.string().describe("Slug of the short link."),
        startTime: z
          .string()
          .optional()
          .describe(`Range start. ${TIME_FORMAT_HINT}`),
        endTime: z.string().optional().describe(`Range end. ${TIME_FORMAT_HINT}`),
      },
      annotations: READ_ONLY_ANNOTATIONS,
    },
    async ({ encodeId, ...q }) =>
      signedIn(() => client.getLinkDailyClicks(encodeId, q)),
  );

  if (showAdvanced) {
    register(
      "get_link_hourly_clicks",
      {
        description:
          "Time-series of total and unique clicks per hour for one short link, oldest first, in Taipei time. Each entry's `time` is the start of its hour (`2026-12-14 15:00:00` covers 15:00-15:59), and hours without clicks are listed with 0. Default window is from 00:00 yesterday until now. One query covers at most 31 days, and `startTime` can go back at most 365 days (`PUB00002` otherwise). One entry per hour means 744 entries for 31 days, so use `get_link_daily_clicks` when per-day numbers are enough." +
          advancedNote,
        inputSchema: {
          encodeId: z.string().describe("Slug of the short link."),
          startTime: z
            .string()
            .optional()
            .describe(
              `Range start (inclusive). ${TIME_FORMAT_HINT} Defaults to 00:00 yesterday. At most 365 days ago.`,
            ),
          endTime: z
            .string()
            .optional()
            .describe(
              `Range end (exclusive). ${TIME_FORMAT_HINT} Defaults to now, rounded down to 10 minutes; in the first 10 minutes of an hour it defaults to 10 minutes past the hour, so the current hour is always listed. At most 31 days after \`startTime\`; hours that have not started yet are not listed.`,
            ),
        },
        annotations: READ_ONLY_ANNOTATIONS,
      },
      async ({ encodeId, ...q }) =>
        signedIn(() => client.getLinkHourlyClicks(encodeId, q)),
    );
  }

  register(
    "get_link_platforms",
    {
      description:
        "Unique-click breakdown by device for one short link (e.g. `iphone`, `android`, `windows`, `macintosh`). Devices are returned individually — aggregate to mobile / desktop client-side if needed.",
      inputSchema: {
        encodeId: z.string().describe("Slug of the short link."),
        startTime: z.string().optional(),
        endTime: z.string().optional(),
      },
      annotations: READ_ONLY_ANNOTATIONS,
    },
    async ({ encodeId, ...q }) =>
      signedIn(() => client.getLinkPlatforms(encodeId, q)),
  );

  register(
    "get_link_referrers",
    {
      description:
        "Unique-click breakdown by referrer for one short link — search engines, social platforms, AI agents, and other long-tail sources. Clicks without referrer information are reported under `direct`.",
      inputSchema: {
        encodeId: z.string().describe("Slug of the short link."),
        startTime: z.string().optional(),
        endTime: z.string().optional(),
      },
      annotations: READ_ONLY_ANNOTATIONS,
    },
    async ({ encodeId, ...q }) =>
      signedIn(() => client.getLinkReferrers(encodeId, q)),
  );

  register(
    "get_link_regions",
    {
      description:
        "Unique-click breakdown by country for one short link. Country granularity only — no city-level data. Unknown countries are bucketed as `Others` (`code: \"others\"`).",
      inputSchema: {
        encodeId: z.string().describe("Slug of the short link."),
        startTime: z.string().optional(),
        endTime: z.string().optional(),
      },
      annotations: READ_ONLY_ANNOTATIONS,
    },
    async ({ encodeId, ...q }) =>
      signedIn(() => client.getLinkRegions(encodeId, q)),
  );

  if (showAdvanced) {
    register(
      "get_link_audience_labels",
      {
        description:
          "Interest + brand audience labels for one short link. Privacy guard: only returns data when the link's lifetime unique-click count is >100; otherwise both arrays come back empty." +
          advancedNote,
        inputSchema: {
          encodeId: z.string().describe("Slug of the short link."),
        },
        annotations: READ_ONLY_ANNOTATIONS,
      },
      async ({ encodeId }) =>
        signedIn(() => client.getLinkAudienceLabels(encodeId)),
    );
  }
}
