# PicSee MCP Server

The official remote Model Context Protocol (MCP) server for [PicSee](https://picsee.io), a URL shortener with link management and click analytics.

Connect an AI agent to PicSee to create short links, manage existing links, and inspect click performance using natural language.

## Official MCP endpoint

```text
https://api.picsee.io/mcp
```

- Transport: Streamable HTTP (stateless, JSON responses)
- Authentication: Anonymous or OAuth 2.1 with PKCE
- Registry name: `io.picsee/short-link`
- Official Registry: [MCP Registry](https://registry.modelcontextprotocol.io/?q=io.picsee%2Fshort-link)

Most users should connect to `/mcp`. Two other endpoints serve the same tools with different sign-in behavior; see [Endpoints: `/mcp`, `/mcp/auth`, and `/mcp/openai`](#endpoints-mcp-mcpauth-and-mcpopenai).

## Capabilities

### Anonymous access

Anonymous clients can create a PicSee short link using the shared `pse.is` domain. Anonymous access does not expose account data, link lists, management tools, or analytics.

### Signed-in access

After signing in with PicSee OAuth, available tools depend on the account's API plan:

- Create short links using available PicSee or branded domains.
- Check API plan status and usage.
- List available domains, tags, and tracking tools.
- List, delete, or recover short links.
- View overview, daily clicks, device, referrer, and country analytics.
- Use Advanced-plan editing, search, metadata, tracking, and audience-label features when available.

The server dynamically exposes only the tools supported by the signed-in account.

## Install

### Codex

```bash
codex mcp add picsee --url https://api.picsee.io/mcp
```

Restart Codex after installation. To sign in for account management and analytics:

```bash
codex mcp login picsee
```

### Claude Desktop or another MCP client

Add the following Streamable HTTP server to the client's MCP configuration:

```json
{
  "mcpServers": {
    "picsee": {
      "url": "https://api.picsee.io/mcp"
    }
  }
}
```

If a client does not support remote Streamable HTTP directly, use an MCP remote bridge supported by that client.

If your client never offers a PicSee sign-in on `/mcp` (because anonymous requests succeed, some clients do not start OAuth on their own), use `https://api.picsee.io/mcp/auth` instead.

## Example prompts

```text
Shorten https://picsee.io and attribute the API usage to Codex.
```

```text
Show my 10 most recent PicSee short links.
```

```text
Show daily clicks and referrer sources for short link abc123 over the last 30 days.
```

```text
Change the destination of abc123 to https://example.com/new-page.
```

Editing requires an eligible PicSee API plan.

## Endpoints: `/mcp`, `/mcp/auth`, and `/mcp/openai`

All three endpoints run the same server and the same tools. They differ only in what happens when a request arrives **without** a Bearer token, and in which tools `tools/list` returns.

| | `/mcp` | `/mcp/auth` | `/mcp/openai` |
| --- | --- | --- | --- |
| Request without a token | Served in anonymous mode | Rejected with HTTP `401` and a `WWW-Authenticate` challenge | Served in anonymous mode |
| Tools listed without a token | `create_short_link` only | None (sign-in required) | Every tool |
| Tools listed when signed in | Filtered by the account's plan | Filtered by the account's plan | Every tool, whatever the plan |
| When sign-in is needed | The client must start OAuth itself (for example `codex mcp login picsee`) | At connection time; the `401` tells the client where to sign in | Per tool: a sign-in-only tool returns an OAuth challenge in its result |
| Intended for | Default endpoint; works with or without sign-in | Clients and directories that require OAuth before connecting, or that only start OAuth after a `401` | ChatGPT and Codex plugins ("mixed" auth) |
| Protected resource metadata | `/.well-known/oauth-protected-resource` | `/.well-known/oauth-protected-resource/mcp/auth` | `/.well-known/oauth-protected-resource/mcp/openai` |

### `/mcp`: anonymous first, sign-in optional

A request with no `Authorization` header is still served, using a shared PicSee account. Only `create_short_link` is available, and links are always created on `pse.is`. Because anonymous requests succeed, the server never sends a `401`, so a client that waits for a `401` before starting OAuth will stay anonymous. Clients that let you sign in explicitly (such as `codex mcp login`) get the full, plan-filtered tool list after signing in.

### `/mcp/auth`: sign-in required

The anonymous fallback is disabled. Any request without a Bearer token gets:

```http
HTTP/1.1 401 Unauthorized
WWW-Authenticate: Bearer realm="picsee-mcp", error="invalid_token", error_description="Bearer access token required. Obtain one from the OAuth authorization server.", resource_metadata="https://api.picsee.io/.well-known/oauth-protected-resource/mcp/auth"
```

The client follows `resource_metadata` to find the authorization server, runs the OAuth flow, and retries with the token. Once signed in, `/mcp/auth` behaves exactly like a signed-in `/mcp`. Use this endpoint when every user of the connection is expected to have a PicSee account, or when your client only starts OAuth after a `401`.

### `/mcp/openai`: fixed tool list for plugin review

Every tool is listed with its full input schema whether or not the user is signed in and whatever their plan, so the tool set approved in plugin review is the same for all users. Each tool declares `securitySchemes` (`noauth` + `oauth2` for `create_short_link`, `oauth2` for the rest). Calling a sign-in-only tool anonymously, setting Advanced fields on `create_short_link` anonymously, or using an expired token returns an error result whose `_meta["mcp/www_authenticate"]` asks ChatGPT to show its PicSee sign-in. Advanced-only tools and fields are listed for every plan; on a Free or Basic account the PicSee API rejects them: `edit_short_link`, `get_link_audience_labels`, and the `search` filter of `list_short_links` with `PUB00003`, and Advanced fields on `create_short_link` with `PUB00201`.

Known issue: the PicSee API rejects `edit_short_link` from a non-Advanced account with HTTP `401` (not `403`), so on `/mcp/openai` that call currently shows a "sign-in has expired" prompt instead of a plan error.

## Authentication

PicSee uses OAuth 2.1 authorization code flow with PKCE and Dynamic Client Registration.

- Authorization server: `https://public-api-oauth.picsee.io`
- Protected resource: `https://api.picsee.io/mcp` (or `/mcp/auth`, `/mcp/openai`; each endpoint advertises its own resource identifier)
- Scopes: `user:read`, `user:write`

The MCP client stores the access and refresh tokens. This repository does not ask users to paste API tokens into prompts or configuration files.

### Why these scopes are requested

- `user:read`: Read the account's API status, domains, tags, short-link list, and analytics.
- `user:write`: Create, edit, delete, and recover short links when the account plan permits those actions.

## Tool availability

| Access level | Available tools |
| --- | --- |
| Anonymous | `create_short_link` |
| Signed in | `create_short_link`, `get_api_status`, `get_api_usage_by_external_id`, `get_my_domains`, `get_my_tags`, `get_my_tracking_tools`, `list_short_links`, `delete_short_link`, `get_link_overview`, `get_link_daily_clicks`, `get_link_platforms`, `get_link_referrers`, `get_link_regions` |
| Advanced plan | Signed-in tools plus `edit_short_link` and `get_link_audience_labels`; advanced fields and search filters are also enabled |

On `/mcp` and `/mcp/auth`, the plan is read when the client calls `tools/list`. If the plan lookup fails, the server lists the Free/Basic tool set. Use your MCP client's tool inspector or `tools/list` to see the exact tools available to the current account.

## Tool reference

### Read and write hints

Every tool carries a human-readable `title` and explicit MCP annotations, so clients can decide which calls need user confirmation.

| Tool | Title | Access | Type | `destructiveHint` | `openWorldHint` |
| --- | --- | --- | --- | --- | --- |
| `create_short_link` | Create Short Link | Anonymous | Write | `false` | `true` |
| `get_api_status` | Get API Plan Status | Signed in | Read-only | `false` | `false` |
| `get_api_usage_by_external_id` | Get API Usage by External ID | Signed in | Read-only | `false` | `false` |
| `get_my_domains` | List My Short Domains | Signed in | Read-only | `false` | `false` |
| `get_my_tags` | List My Tags | Signed in | Read-only | `false` | `false` |
| `get_my_tracking_tools` | List My Tracking Tools | Signed in | Read-only | `false` | `false` |
| `list_short_links` | List Short Links | Signed in | Read-only | `false` | `false` |
| `edit_short_link` | Edit Short Link | Advanced | Write | `true` | `true` |
| `delete_short_link` | Delete or Recover Short Link | Signed in | Write | `true` | `false` |
| `get_link_overview` | Get Link Overview | Signed in | Read-only | `false` | `false` |
| `get_link_daily_clicks` | Get Link Daily Clicks | Signed in | Read-only | `false` | `false` |
| `get_link_platforms` | Get Link Clicks by Device | Signed in | Read-only | `false` | `false` |
| `get_link_referrers` | Get Link Clicks by Referrer | Signed in | Read-only | `false` | `false` |
| `get_link_regions` | Get Link Clicks by Country | Signed in | Read-only | `false` | `false` |
| `get_link_audience_labels` | Get Link Audience Labels | Advanced | Read-only | `false` | `false` |

"Read-only" means `readOnlyHint: true`; "Write" means `readOnlyHint: false`.

- `create_short_link` only adds a link, but the link redirects to any URL the caller supplies, so it is open-world.
- `edit_short_link` overwrites a live link and can point it at any URL.
- `delete_short_link` moves a link to the trash; trashed links stop redirecting and cannot be recovered after 30 days.

### Conventions

- **Times** are Taipei time (UTC+8) in `YYYY-MM-DDTHH:mm:ss` format, for example `2026-12-01T00:00:00`.
- **`encodeId`** is a short link's slug: the part after the domain, such as `abc123` in `https://pse.is/abc123`.
- **Output**: every successful call returns one `text` content item holding the PicSee API response as pretty-printed JSON, in the form `{ "data": { ... }, "meta": { "request": { ... } } }`. `meta.request` echoes the request URL and parameters (never the access token). The tables below describe `data`.
- **Errors** are described in [Errors](#errors).

### Account

#### `get_api_status`

Returns the account's API plan, quota, and plan expiry. Takes no input.

Output `data`: `picseeId`, `email`, `planName` (`free`, `basic`, or `advanced`), `quota` (links the plan allows the API to create in the plan period), `usage` (links created so far in the period), `endTime` (plan expiry), `queryTime`.

#### `get_api_usage_by_external_id`

Counts API-created short links per `externalId` over a time window.

| Input | Type | Required | Notes |
| --- | --- | --- | --- |
| `startTime` | string | No | Defaults to 30 days before `endTime`. The window is at most 31 days. |
| `endTime` | string | No | Defaults to the current hour. |

Output `data`: `startTime`, `endTime`, `total`, `externalIds[]` of `{ externalId, count }` (`externalId` is `null` for links created without one).

#### `get_my_domains`

Lists the domains the account can create links on: brand short domains (BSDs), PicSee subdomains, and the shared root domain. Takes no input.

Output `data.domains[]`: `{ type, name, https, isDefault }`.

#### `get_my_tags`

Lists the account's tags. Takes no input.

Output `data.tags[]`: `{ id, value }`. `value` is what the `tags` input of `create_short_link` and `edit_short_link` accepts.

#### `get_my_tracking_tools`

Lists previously used UTM values and saved tracking containers. Takes no input.

Output `data`: `utmSources[]` and `utmMediums[]` of `{ id, value }`; `fbPixels[]` and `gTags[]` of `{ id, value, name }`.

### Short links

#### `create_short_link`

Creates a short link. Create one only after the user has provided or confirmed the destination URL.

| Input | Type | Required | Notes |
| --- | --- | --- | --- |
| `url` | string (URL) | Yes | Destination URL, up to 2048 characters. |
| `encodeId` | string | No | Custom slug, 3–90 characters (letters, digits, `_`, `-`, or Chinese). Must be unique across PicSee (`PUB00503` if taken). Omit to auto-generate. |
| `domain` | string | No | A domain from `get_my_domains`. Defaults to the account default. Ignored for anonymous callers, who always get `pse.is`. |
| `externalId` | string | No | 1–100 characters, used to group and attribute links. When the user gives none, agents should send their own product name, such as `Claude Code` or `Codex`. |
| `utm` | object | No | `{ source, medium, campaign, term, content }`, appended to the destination URL. Although listed for every plan, the PicSee API accepts it only from Advanced accounts (`PUB00201` otherwise). |
| `title` | string | No | Advanced. Preview title, 3–300 characters. |
| `description` | string | No | Advanced. Preview description, 3–300 characters. |
| `imageUrl` | string (URL) | No | Advanced. Preview image. |
| `tags` | string[] | No | Advanced. Up to 3 tag names. |
| `targets` | object[] | No | Advanced. Per-device redirects: `[{ target, url }]`, where `target` is one of `ios_android`, `ios`, `ios_store`, `android`, `android_store`, `ios_line`, `ios_safari`, `android_fb`, `pc_mac`, `pc`, `mac`, `facebook`, `twitter`. |
| `fbPixel` | string | No | Advanced. A Meta Pixel ID saved in PicSee (see `get_my_tracking_tools`). |
| `gTag` | string | No | Advanced. A GTM container ID saved in PicSee (see `get_my_tracking_tools`). |
| `pathFormat` | object | No | Advanced add-on. `{ key }`: the query parameter that picks the destination. |

Advanced inputs are only listed for Advanced accounts (and on `/mcp/openai`).

Output `data`: `{ picseeUrl }`, the new short link.

#### `list_short_links`

Lists short links, newest first.

| Input | Type | Required | Notes |
| --- | --- | --- | --- |
| `limit` | integer | No | 1–50, default 20. |
| `startTime` | string | No | Only links created at or before this time. Defaults to now. |
| `prevMapId` | integer | No | Pagination cursor: pass the `mapId` of the last link from the previous page. |
| `isAPI` | boolean | No | `true` (default) for API-created links only; `false` for links created on the website only. |
| `isStar` | boolean | No | `true` for starred links only. |
| `externalId` | string | No | Exact `externalId` match. |
| `search` | object | No | Advanced. `{ encodeId, authorId, tag, keyword }`. Only the highest-priority field is used, in the order `encodeId` > `authorId` > `tag` > `keyword`. `tag` and `keyword` take 3–30 characters. |

Output `data[]`: one object per link with `mapId`, `domain`, `encodeId`, `ssl`, `url`, `title`, `description`, `gtm`, `fbPixel`, `utm`, `createTime`, `author` (`{ id, email, groupId }`), `tags`, `targets`, `isAPI`, `isStar`, `totalClicks`, `uniqueClicks`, `qrcodeUrl`. Click counts are `null` when a Free plan has reached its limit.

#### `edit_short_link`

Advanced. Changes an existing link; only the fields you send are changed.

| Input | Type | Required | Notes |
| --- | --- | --- | --- |
| `encodeId` | string | Yes | Slug of the link to edit. |
| `url` | string (URL) | No | New destination, up to 2048 characters. `PUB00510` if the new URL is not allowed for this link. |
| `domain` | string | No | New domain. |
| `title`, `description` | string | No | 3–300 characters each. |
| `imageUrl` | string (URL) | No | Preview image. |
| `tags` | string[] | No | Up to 3. |
| `targets` | object[] | No | Same shape as on `create_short_link`. |
| `fbPixel`, `gTag` | string or `null` | No | `null` clears the value. |
| `utm` | object or `null` | No | `null` clears all UTM values. |
| `expireTime` | string or `null` | No | A future time, or `null` to remove the expiry. Requires the expiry add-on (`PUB00508` otherwise). |

Output `data`: `{ result: "success" }`.

#### `delete_short_link`

Moves a link to the trash, or restores it.

| Input | Type | Required | Notes |
| --- | --- | --- | --- |
| `encodeId` | string | Yes | Slug of the link. |
| `value` | `delete` or `recover` | No | Default `delete`. |

Output `data`: `{ result: "success" }`. Starred links cannot be deleted (`PUB00706`), and links in the trash for more than 30 days cannot be recovered (`PUB00704`).

### Analytics

All analytics tools take the slug as `encodeId` (required). The four click-breakdown tools (`get_link_daily_clicks`, `get_link_platforms`, `get_link_referrers`, `get_link_regions`) also take an optional `startTime` and `endTime`:

- Without `startTime`, the window starts at midnight (Taipei time) 30 days ago, on every plan.
- Without `endTime`, the window ends now, rounded down to the current 10 minutes on Advanced or the current hour on other plans.
- `startTime` can go back at most 365 days on Advanced and 30 days on other plans; earlier values are rejected with `PUB00002`.
- Results are cached for 10 minutes on Advanced and 1 hour on other plans.
- On the Free plan, analytics stop returning results (`PUB00302`) once the account reaches 10,000 clicks or 60 static links.

| Tool | Extra input | Output `data` |
| --- | --- | --- |
| `get_link_overview` | None | `id`, `encodeId`, `url`, `ssl`, `domain`, `totalClicks`, `uniqueClicks`, `created`, `groupId`, `isStar`, `isAPI` |
| `get_link_daily_clicks` | `startTime`, `endTime` | `encodeId`, `startTime`, `endTime`, `dailyClicks[]` of `{ date, totalClicks, uniqueClicks }` |
| `get_link_platforms` | `startTime`, `endTime` | `encodeId`, `startTime`, `endTime`, `platforms[]` of `{ platform, count }` (unique clicks per device, such as `iphone` or `windows`) |
| `get_link_referrers` | `startTime`, `endTime` | `encodeId`, `startTime`, `endTime`, `referrers[]` of `{ referer, count }`; clicks with no referrer are under `direct` |
| `get_link_regions` | `startTime`, `endTime` | `encodeId`, `startTime`, `endTime`, `regions[]` of `{ name, code, count }`; unknown countries are `Others` / `others` |
| `get_link_audience_labels` | None | Advanced. `encodeId`, `interest[]` of `{ id, count }`, `brand[]` of `{ name, count }`. Both arrays are empty until the link has more than 100 lifetime unique clicks. |

## Errors

### Tool errors

When PicSee rejects a call, the tool returns a result with `isError: true` and one `text` item containing:

```json
{
  "error": {
    "message": "The encodeId already exists.",
    "code": "PUB00503",
    "httpStatus": 400
  }
}
```

`code` is the PicSee API error code and `httpStatus` is PicSee's HTTP status. Errors raised outside the PicSee API (for example a network failure) carry only `message`. Inputs that do not match a tool's schema are rejected by the MCP layer before PicSee is called.

Common codes:

| Code | Meaning | What to do |
| --- | --- | --- |
| `PUB00002` | Invalid request parameters | Read `message` for the parameter at fault. |
| `PUB00003` | Tool is Advanced-only | Upgrade the plan, or use a non-Advanced tool. |
| `PUB00005` | Rate limit exceeded (HTTP `429`) | Wait at least one second and retry. See [Rate limits](#rate-limits). |
| `PUB00007` | Plan quota reached (HTTP `429`) | Do not retry. Check `get_api_status`; the quota resets with the plan period. |
| `PUB00201` | An Advanced-only field was sent | Drop the field or upgrade the plan. |
| `PUB00202` | Destination URL is invalid or unsafe | Use a different URL. |
| `PUB00301`, `PUB00501`, `PUB00701` | Short link not found | Check `encodeId`. |
| `PUB00302` | Free plan analytics limit reached | Upgrade the plan to see analytics again. |
| `PUB00303`, `PUB00504` | Short link is deleted | Restore it with `delete_short_link` (`value: "recover"`) first. |
| `PUB00304`, `PUB00511`, `PUB00705` | Link belongs to another account | Use a link owned by the signed-in account. |
| `PUB00503` | Custom slug already taken | Choose another `encodeId`. |
| `PUB00506`, `PUB00507` | Meta Pixel or GTM not saved in PicSee | Pick one from `get_my_tracking_tools`. |
| `PUB00508`, `PUB00509` | Expiry not allowed, or not in the future | Check the add-on and the time. |
| `PUB00510` | New destination not allowed for this link | Keep the current destination or create a new link. |
| `PUB00513` | Tag limit reached | Use existing tags from `get_my_tags`. |
| `PUB00702`, `PUB00703` | Link already in, or not in, the trash | No action needed. |
| `PUB00704` | In the trash more than 30 days | The link cannot be recovered. |
| `PUB00706` | Starred link | Unstar it in the PicSee web app before deleting. |

The full list is in the [PicSee API documentation](https://picsee.io/developers/docs/public-api.html).

An expired or revoked token surfaces as an error with `httpStatus: 401`; the client should refresh the token or sign in again. On `/mcp/openai` the server turns this into a sign-in challenge. `edit_short_link` on a non-Advanced account also returns `httpStatus: 401`, with code `PUB00003`; check the code before asking the user to sign in again.

### HTTP errors

These come from the MCP endpoint itself, before any tool runs:

| Status | When |
| --- | --- |
| `401` | `/mcp/auth` received no Bearer token (or `/mcp` when anonymous mode is not configured). The `WWW-Authenticate` header points to the protected resource metadata. |
| `405` | Any method other than `POST`. The server is stateless: it does not open `GET` event streams or keep sessions to `DELETE`. |
| `400` | The body is not valid JSON (JSON-RPC `-32700`) or is an empty batch (`-32600`). |
| `202` | The request held only notifications; there is no body. |

## Rate limits

The MCP server adds no rate limit of its own and does not retry tool calls. Each tool call is one PicSee API request. PicSee counts requests per account and per API endpoint, in wall-clock seconds, so two different tools do not share a limit but two parallel calls to the same tool do. Anonymous callers all share one account, so anonymous link creation can be limited at busy times.

| Tool | PicSee API limit |
| --- | --- |
| `create_short_link` | The plan's rate limit (see [PicSee API plans](https://picsee.io/developers)); concurrent calls are allowed |
| `get_api_status`, `get_api_usage_by_external_id`, `get_my_domains`, `get_my_tags`, `get_my_tracking_tools` | 1 call per second |
| `list_short_links`, `edit_short_link`, `delete_short_link` | 1 call per second |
| `get_link_overview` | No call limit; how fresh the numbers are depends on the plan |
| `get_link_daily_clicks`, `get_link_platforms`, `get_link_referrers`, `get_link_regions` | 10 calls per second on Advanced; 1 call per second on other plans |
| `get_link_audience_labels` | 10 calls per second; results are cached for 10 minutes |

When a limit is exceeded, the tool returns an error with `httpStatus: 429` and code `PUB00005`. A used-up plan quota also returns `httpStatus: 429`, but with code `PUB00007`; retrying does not help there. Agents should:

- Check the code: retry `PUB00005` only, never `PUB00007`.
- Wait at least one second before retrying, and not retry in a tight loop.
- Call 1-per-second tools one at a time instead of in parallel.
- Avoid calling `get_api_status` right after `tools/list`: on `/mcp` and `/mcp/auth`, `tools/list` reads the plan from the same endpoint. If that read hits the limit, the server waits one second and tries once more; if it fails again, it lists the Free/Basic tool set until the next `tools/list`.

## Privacy and security

- Never share PicSee access tokens in prompts, issues, screenshots, or logs.
- Review the destination URL before creating or editing a short link.
- Analytics may contain private campaign and audience information; share it only with intended recipients.
- OAuth permissions can be revoked from your PicSee account.

See [PicSee Privacy Notice](https://picsee.io/privacy) and [Terms of Use](https://picsee.io/policy).

## Documentation and support

- [MCP and Agent Skill guide](https://picsee.io/help/agent-skill)
- [PicSee API documentation](https://picsee.io/developers/docs/public-api.html)
- [PicSee Help Center](https://picsee.io/help/)
- [Report a technical issue](https://github.com/PicSeeInc/picsee-mcp/issues)

When reporting an issue, include the MCP client name, the endpoint (`/mcp`, `/mcp/auth`, or `/mcp/openai`), operation attempted, timestamp, and sanitized error message (including the `PUB` code). Do not include access tokens or private analytics data.

## Development

Prerequisites:

- Node.js 22 or later
- pnpm

```bash
pnpm install
pnpm check
pnpm dev
```

Configuration:

| Variable | Purpose |
| --- | --- |
| `PICSEE_API_BASE` | PicSee API base URL. Default `https://api.pics.ee`. |
| `OAUTH_AUTHORIZATION_SERVER` | Authorization server advertised in the protected resource metadata. |
| `FALLBACK_ACCESS_TOKEN` | Secret token used for anonymous requests on `/mcp` and `/mcp/openai`. When unset, anonymous mode is off and `/mcp` answers token-less requests with `401`, like `/mcp/auth`. |

Before releasing, verify that the version in `package.json`, `server.json`, and the MCP `initialize` response is identical.

## License

MIT © PicSee Inc.
