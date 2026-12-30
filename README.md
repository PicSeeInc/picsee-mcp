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

- Create short links using available PicSee or branded domains, with a private note and tags.
- Edit the note, tags, and Webhook bindings of existing short links.
- Check API plan status and usage.
- List available domains, tags, tracking tools, and Webhooks.
- Subscribe to short-link click events through MCP Events, on clients that support them (see [Events](#events-mcp-events)).
- List, delete, or recover short links, and list the links on your Featured Pages.
- View overview, daily clicks, device, referrer, and country analytics.
- Use Advanced-plan editing, search, metadata, tracking, expiration, Featured Page, hourly-click, and audience-label features when available.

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

```text
Add the note "Spring campaign" and the tag "edm" to abc123.
```

Every signed-in plan can edit a link's note, tags, and Webhook bindings. Changing the destination and other link settings requires the Advanced API plan.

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

A request with no `Authorization` header is still served, using a shared PicSee account. Only `create_short_link` is available, with only its `url`, `encodeId`, `domain`, and `externalId` inputs (notes, tags, and other settings need sign-in), and links are always created on `pse.is`. Because anonymous requests succeed, the server never sends a `401`, so a client that waits for a `401` before starting OAuth will stay anonymous. Clients that let you sign in explicitly (such as `codex mcp login`) get the full, plan-filtered tool list after signing in.

### `/mcp/auth`: sign-in required

The anonymous fallback is disabled. Any request without a Bearer token gets:

```http
HTTP/1.1 401 Unauthorized
WWW-Authenticate: Bearer realm="picsee-mcp", error="invalid_token", error_description="Bearer access token required. Obtain one from the OAuth authorization server.", resource_metadata="https://api.picsee.io/.well-known/oauth-protected-resource/mcp/auth"
```

The client follows `resource_metadata` to find the authorization server, runs the OAuth flow, and retries with the token. Once signed in, `/mcp/auth` behaves exactly like a signed-in `/mcp`. Use this endpoint when every user of the connection is expected to have a PicSee account, or when your client only starts OAuth after a `401`.

### `/mcp/openai`: fixed tool list for plugin review

Every tool is listed with its full input schema whether or not the user is signed in and whatever their plan, so the tool set approved in plugin review is the same for all users. Each tool declares `securitySchemes` (`noauth` + `oauth2` for `create_short_link`, `oauth2` for the rest). Calling a sign-in-only tool anonymously, setting any field other than `url`, `encodeId`, `domain`, and `externalId` on `create_short_link` anonymously (for example `note`, `tags`, `expireTime`, or `featured`), or using an expired token returns an error result whose `_meta["mcp/www_authenticate"]` asks ChatGPT to show its PicSee sign-in; no link is created. Advanced-only tools and fields are listed for every plan, and their descriptions say they need the Advanced plan; on a Free or Basic account the PicSee API rejects them: `get_link_hourly_clicks`, `get_link_audience_labels`, and the `search` filter of `list_short_links` with `PUB00003`, and Advanced fields on `create_short_link` and `edit_short_link` with `PUB00201`.

Plan errors are returned as plain error results, without a sign-in challenge. Older PicSee API versions answered any `edit_short_link` call from a non-Advanced account with HTTP `401` and `PUB00003`; the server treats that as a plan error too.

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
| Signed in (any plan) | `create_short_link`, `get_api_status`, `get_api_usage_by_external_id`, `get_my_domains`, `get_my_tags`, `get_my_tracking_tools`, `list_webhooks`, `list_short_links`, `edit_short_link` (`note`, `tags`, and `webhookEndpoints` only), `delete_short_link`, `get_link_overview`, `get_link_daily_clicks`, `get_link_platforms`, `get_link_referrers`, `get_link_regions` |
| Advanced plan | Signed-in tools plus `get_link_hourly_clicks` and `get_link_audience_labels`; every `create_short_link` and `edit_short_link` field (including `expireTime` and `featured`) and the `list_short_links` search filters are also enabled |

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
| `list_webhooks` | List Webhooks | Signed in | Read-only | `false` | `false` |
| `list_short_links` | List Short Links | Signed in | Read-only | `false` | `false` |
| `edit_short_link` | Edit Short Link | Signed in (`note`, `tags`, `webhookEndpoints`); Advanced (other fields) | Write | `true` | `true` |
| `delete_short_link` | Delete or Recover Short Link | Signed in | Write | `true` | `false` |
| `get_link_overview` | Get Link Overview | Signed in | Read-only | `false` | `false` |
| `get_link_daily_clicks` | Get Link Daily Clicks | Signed in | Read-only | `false` | `false` |
| `get_link_hourly_clicks` | Get Link Hourly Clicks | Advanced | Read-only | `false` | `false` |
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

#### `list_webhooks`

Lists the account's Webhooks: those created on the PicSee website and the click subscriptions created by AI assistants through [Events](#events-mcp-events) (named `AI Agent` followed by the creation time). Takes no input. Receiver URLs and secrets are never returned.

Output `data.webhooks[]`: `{ id, name, status, expireTime }`. `status` is `active`, `paused`, or `unverified`; only `active` Webhooks can be newly bound to a link. `expireTime` is Taipei time, or `null` when the Webhook does not expire. Pass `id` values in the `webhookEndpoints` input of `edit_short_link`.

### Short links

#### `create_short_link`

Creates a short link. Create one only after the user has provided or confirmed the destination URL.

| Input | Type | Required | Notes |
| --- | --- | --- | --- |
| `url` | string (URL) | Yes | Destination URL, up to 2048 characters. |
| `encodeId` | string | No | Custom slug, 3–90 characters (letters, digits, `_`, `-`, or Chinese). Must be unique across PicSee (`PUB00503` if taken). Omit to auto-generate. |
| `domain` | string | No | A domain from `get_my_domains`. Defaults to the account default. Ignored for anonymous callers, who always get `pse.is`. |
| `externalId` | string | No | 1–100 characters, used to group and attribute links. When the user gives none, agents should send their own product name, such as `Claude Code` or `Codex`. |
| `note` | string | No | Signed in, any plan. Private note, up to 100 characters. Only the link owner sees it. |
| `tags` | string[] | No | Signed in, any plan. Up to 3 tag names, 2–30 characters each. Tags are lowercased and de-duplicated. If the account's existing tags plus the new tag names would exceed the account's tag limit, none of the tags are applied and no error is returned; check `tags` in the output. |
| `utm` | object | No | Advanced. `{ source, medium, campaign, term, content }`, appended to the destination URL. |
| `title` | string | No | Advanced. Preview title, 3–300 characters. |
| `description` | string | No | Advanced. Preview description, 3–300 characters. |
| `imageUrl` | string (URL) | No | Advanced. Preview image. |
| `targets` | object[] | No | Advanced. Per-device redirects: `[{ target, url }]`, where `target` is one of `ios_android`, `ios`, `ios_store`, `android`, `android_store`, `ios_line`, `ios_safari`, `android_fb`, `pc_mac`, `pc`, `mac`, `facebook`, `twitter`. |
| `fbPixel` | string | No | Advanced. A Meta Pixel ID saved in PicSee (see `get_my_tracking_tools`). |
| `gTag` | string | No | Advanced. A GTM container ID saved in PicSee (see `get_my_tracking_tools`). |
| `pathFormat` | object | No | Advanced add-on. `{ key }`: the query parameter that picks the destination. |
| `expireTime` | string | No | Advanced. Expiration time, Taipei time; must be in the future (`PUB00509`). Requires a membership plan with custom expiration (`PUB00508`). |
| `featured` | boolean | No | Advanced. `true` adds the link to the [Featured Page](#featured-page) of its domain. |

`note` and `tags` are listed for every signed-in account; the Advanced inputs only for Advanced accounts. On `/mcp/openai` every input is listed, but anonymous calls that set anything beyond `url`, `encodeId`, `domain`, and `externalId` get a sign-in challenge instead of creating a link. If any input is rejected (for example `PUB00201`, `PUB00508`, or a Featured Page error), the link is not created.

Output `data`: `{ mapId, picseeUrl }`, plus `tags` (the tags actually applied; `[]` if none were) when at least one tag was sent, and `featured` (whether the link was added) when `featured` was sent.

#### `list_short_links`

Lists short links, newest first.

| Input | Type | Required | Notes |
| --- | --- | --- | --- |
| `limit` | integer | No | 1–50, default 20. |
| `startTime` | string | No | Only links created at or before this time. Defaults to now. |
| `prevMapId` | integer | No | Pagination cursor: pass the `mapId` of the last link from the previous page. |
| `isAPI` | boolean | No | `true` (default) for API-created links only; `false` for links created on the website only. |
| `isStar` | boolean | No | `true` for starred links only. |
| `isFeatured` | boolean | No | Any plan. `true` lists only the links currently on this group's Featured Pages, including links added on the PicSee website; `isAPI`, `isStar`, and `search` are then ignored. `false` or omitted applies no Featured Page filter (unlike `isStar: false`). |
| `externalId` | string | No | Exact `externalId` match. |
| `search` | object | No | Advanced. `{ encodeId, authorId, tag, keyword }`. Only the highest-priority field is used, in the order `encodeId` > `authorId` > `tag` > `keyword`. `tag` and `keyword` take 3–30 characters. |

Output `data[]`: one object per link with `mapId`, `domain`, `encodeId`, `ssl`, `url`, `title`, `description`, `gtm`, `fbPixel`, `utm`, `createTime`, `author` (`{ id, email, groupId }`), `tags`, `targets`, `isAPI`, `isStar`, `note`, `expireTime`, `featured`, `webhookEndpoints`, `totalClicks`, `uniqueClicks`, `qrcodeUrl`. Click counts are `null` when a Free plan has reached its limit. `note` and `expireTime` are `null` when not set; `expireTime` is Taipei time in the `YYYY-MM-DDTHH:mm:ss` format `edit_short_link` accepts. `featured` is `true` for links on this group's Featured Page, including links over the domain's limit that the page does not show yet. `webhookEndpoints` lists the IDs of the Webhooks bound to the link (`[]` when none).

#### `edit_short_link`

Changes an existing link; only the fields you send are changed. Every signed-in plan can change `note`, `tags`, and `webhookEndpoints`; the other fields need the Advanced plan. If a Free or Basic account sends any other field, the whole request is rejected with `PUB00201` and nothing is saved, the note included.

| Input | Type | Required | Notes |
| --- | --- | --- | --- |
| `encodeId` | string | Yes | Slug of the link to edit. |
| `note` | string or `null` | No | Any plan. Up to 100 characters. `null` or `""` clears the note. |
| `tags` | string[] or `null` | No | Any plan. Replaces the link's whole tag set, so include existing tags you want to keep. `null` or `[]` removes every tag. Up to 3, 2–30 characters each. If the new tag names would push the account past its tag limit, none are applied and the link keeps its existing tags; check `tags` in the output. |
| `webhookEndpoints` | string[] | No | Any plan. IDs from `list_webhooks`, up to 10. Replaces the link's whole set: read the current `webhookEndpoints` with `list_short_links` and send the complete list. `[]` unbinds every Webhook. Newly added Webhooks must be `active` (`PUB00011`); the number of links bound to Webhooks is limited by the API plan (`PUB00010`). |
| `url` | string (URL) | No | Advanced. New destination, up to 2048 characters. `PUB00510` if the new URL is not allowed for this link. |
| `domain` | string | No | Advanced. New domain. |
| `title`, `description` | string | No | Advanced. 3–300 characters each. |
| `imageUrl` | string (URL) | No | Advanced. Preview image. |
| `targets` | object[] | No | Advanced. Same shape as on `create_short_link`. |
| `fbPixel`, `gTag` | string or `null` | No | Advanced. `null` clears the value. |
| `utm` | object or `null` | No | Advanced. `null` clears all UTM values. |
| `expireTime` | string or `null` | No | Advanced. A future time, or `null` to remove the expiry. Requires the expiry add-on (`PUB00508` otherwise). |
| `featured` | boolean | No | Advanced. `true` adds the link to the [Featured Page](#featured-page) of its domain, `false` removes it (also from the page of a domain the link has moved away from). Adding a link already there, or removing one that is not, succeeds. |

On Free and Basic accounts (on `/mcp` and `/mcp/auth`) only `encodeId`, `note`, `tags`, and `webhookEndpoints` are listed.

Output `data`: `{ result: "success", mapId }`, plus `tags` (the link's tags after the edit; `[]` when cleared or when the new tags were not applied) when `tags` was sent, and `featured` (the link's state after the edit) when `featured` was sent.

#### Featured Page

The Featured Page is a GEO/SEO page at `https://<domain>/featured.html` listing links on a brand short domain or PicSee subdomain. The `featured` input of `create_short_link` and `edit_short_link` (Advanced) adds or removes a link, and `list_short_links` shows each link's `featured` state (any plan). Links on a shared domain such as `pse.is` cannot be added. Each domain holds a limited number of links, set by the PicSee membership plan and shared with the PicSee website. If a link cannot be added or removed, nothing in the request is saved, and a new link is not created. Errors: `PUB00012`, `PUB00013`, `PUB00014`, `PUB00015` (see [Errors](#errors)).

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

`get_link_hourly_clicks` (Advanced) also takes an optional `startTime` and `endTime`, with its own window:

- Without `startTime`, the window starts at 00:00 yesterday (Taipei time), whatever `endTime` is.
- Without `endTime`, the window ends now, rounded down to the current 10 minutes. In the first 10 minutes of an hour it ends at 10 minutes past the hour instead (e.g. `14:10:00` at 14:05), so the current hour is always listed. `endTime` is exclusive, and hours that have not started yet are not listed.
- One query covers at most 31 days, and `startTime` can go back at most 365 days; otherwise `PUB00002`.
- There is one entry per hour, oldest first, including hours with no clicks (counted as 0). `2026-12-14 15:00:00` covers 15:00–15:59. A full day is 24 entries, and 31 days is 744; use `get_link_daily_clicks` when per-day numbers are enough.
- Results are cached for 10 minutes.

| Tool | Extra input | Output `data` |
| --- | --- | --- |
| `get_link_overview` | None | `id`, `encodeId`, `url`, `ssl`, `domain`, `totalClicks`, `uniqueClicks`, `created`, `groupId`, `isStar`, `isAPI`, `note`, `expireTime` (`note` and `expireTime` are `null` when not set) |
| `get_link_daily_clicks` | `startTime`, `endTime` | `encodeId`, `startTime`, `endTime`, `dailyClicks[]` of `{ date, totalClicks, uniqueClicks }` |
| `get_link_hourly_clicks` | `startTime`, `endTime` | Advanced. `mapId`, `encodeId`, `startTime`, `endTime`, `hourlyClicks[]` of `{ time, totalClicks, uniqueClicks }`; `time` is the start of the hour, such as `2026-12-14 15:00:00` |
| `get_link_platforms` | `startTime`, `endTime` | `encodeId`, `startTime`, `endTime`, `platforms[]` of `{ platform, count }` (unique clicks per device, such as `iphone` or `windows`) |
| `get_link_referrers` | `startTime`, `endTime` | `encodeId`, `startTime`, `endTime`, `referrers[]` of `{ referer, count }`; clicks with no referrer are under `direct` |
| `get_link_regions` | `startTime`, `endTime` | `encodeId`, `startTime`, `endTime`, `regions[]` of `{ name, code, count }`; unknown countries are `Others` / `others` |
| `get_link_audience_labels` | None | Advanced. `encodeId`, `interest[]` of `{ id, count }`, `brand[]` of `{ name, count }`. Both arrays are empty until the link has more than 100 lifetime unique clicks. |

## Events (MCP Events)

The server supports [MCP Events](https://github.com/modelcontextprotocol/modelcontextprotocol) (beta) on all three endpoints, so clients such as ChatGPT can receive short-link clicks as they happen. `initialize` advertises `capabilities.events` and the `io.modelcontextprotocol/events` extension.

- **Event**: `link.clicked`, one delivery per batch of up to 100 clicks in `data.clicks`. Events take no arguments. `events/list` returns it to signed-in callers on every endpoint. Anonymous callers get it on `/mcp/openai` and an empty list on `/mcp`.
- **Delivery**: `webhook` only. PicSee signs each delivery with Standard Webhooks headers (`webhook-id`, `webhook-timestamp`, `webhook-signature`) using the secret the client sends, and adds `X-MCP-Subscription-Id`. Before the subscription is created, PicSee posts `{ "type": "verification", "challenge": "..." }` to the URL, and the receiver must answer with the challenge within 15 seconds.
- **Sign-in**: required. Anonymous `events/subscribe` and `events/unsubscribe` return `-32024` on `/mcp`, and HTTP `401` with a `WWW-Authenticate` challenge on `/mcp/openai` so the client can start sign-in.
- **Lifetime**: a subscription lasts 30 days. Subscribing again with the same URL before `refreshBefore` renews it; an expired subscription stops receiving clicks and is removed.
- **Webhook limit**: each subscription is one of the account's Webhooks and counts toward the API plan's limit (Free 1, Basic 3, Advanced 10), shared with Webhooks created on the PicSee website. It appears in `list_webhooks` and on the website (Settings → API Settings → Webhook).
- **Binding**: subscribing only creates the Webhook. Clicks are delivered only for short links bound to it, with `edit_short_link` (`webhookEndpoints`) or in the PicSee link editor.

`events/subscribe` errors:

| Code | When |
| --- | --- |
| `-32602` | `delivery.url` or `delivery.secret` is missing or invalid (the secret must be `whsec_` plus base64 of 24–64 bytes) |
| `-32023` | Unknown event name |
| `-32024` | Not signed in |
| `-32025` | The account already has its plan's maximum number of Webhooks; `data.max` is the limit |
| `-32026` | Delivery mode other than `webhook` |
| `-32015` | The receiver did not answer the verification challenge; `data.reason` is `challenge_failed` or `timeout` |
| `-32603` | Any other PicSee error, such as a rate limit |

`events/unsubscribe` removes the subscription for the same URL and always succeeds. An expired sign-in on any `events/*` request returns HTTP `401` with a `WWW-Authenticate` challenge.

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
| `PUB00003` | Tool or search filter is Advanced-only | Upgrade the plan, or use a non-Advanced tool. |
| `PUB00005` | Rate limit exceeded (HTTP `429`) | Wait at least one second and retry. See [Rate limits](#rate-limits). |
| `PUB00007` | Plan quota reached (HTTP `429`) | Do not retry. Check `get_api_status`; the quota resets with the plan period. |
| `PUB00010` | The API plan's limit on links bound to Webhooks is reached (HTTP `403`) | Unbind a link, or upgrade the API plan. |
| `PUB00011` | A newly bound Webhook is not `active` | Check `status` with `list_webhooks`; verify or resume it on the PicSee website. |
| `PUB00012` | The domain's Featured Page is full (HTTP `403`) | Remove a link from it on the PicSee website, or use another domain. |
| `PUB00013` | Links on a shared domain cannot join a Featured Page | Use a brand short domain or PicSee subdomain. |
| `PUB00014` | The domain is not active (still being set up, expired, or deleted) | Finish the domain setup in PicSee first. |
| `PUB00015` | The group's plan has expired or does not include the Featured Page (HTTP `403`) | Renew or upgrade the membership plan. |
| `PUB00201` | An Advanced-only field was sent (HTTP `403`); nothing was saved | Drop the field or upgrade the plan. On a Free or Basic account `edit_short_link` accepts only `note`, `tags`, and `webhookEndpoints`. |
| `PUB00202` | Destination URL is invalid or unsafe | Use a different URL. |
| `PUB00301`, `PUB00501`, `PUB00701` | Short link not found | Check `encodeId`. |
| `PUB00302` | Free plan analytics limit reached | Upgrade the plan to see analytics again. |
| `PUB00303`, `PUB00504` | Short link is deleted | Restore it with `delete_short_link` (`value: "recover"`) first. |
| `PUB00304`, `PUB00511`, `PUB00705` | Link belongs to another account | Use a link owned by the signed-in account. |
| `PUB00503` | Custom slug already taken | Choose another `encodeId`. |
| `PUB00506`, `PUB00507` | Meta Pixel or GTM not saved in PicSee | Pick one from `get_my_tracking_tools`. |
| `PUB00508`, `PUB00509` | Expiry not allowed, or not in the future | Check the add-on and the time. |
| `PUB00510` | New destination not allowed for this link | Keep the current destination or create a new link. |
| `PUB00702`, `PUB00703` | Link already in, or not in, the trash | No action needed. |
| `PUB00704` | In the trash more than 30 days | The link cannot be recovered. |
| `PUB00706` | Starred link | Unstar it in the PicSee web app before deleting. |

The full list is in the [PicSee API documentation](https://picsee.io/developers/docs/public-api.html).

Going over the account's tag limit is not an error: the tags are simply not applied, and the `tags` output shows what was applied.

An expired or revoked token surfaces as an error with `httpStatus: 401`; the client should refresh the token or sign in again. On `/mcp/openai` the server turns this into a sign-in challenge. Plan errors (`PUB00003`, `PUB00201`) never trigger a sign-in challenge, and the client should not ask the user to sign in again; this includes the HTTP `401` with `PUB00003` that older PicSee API versions returned for `edit_short_link` on a non-Advanced account.

### HTTP errors

These come from the MCP endpoint itself, before any tool runs:

| Status | When |
| --- | --- |
| `401` | `/mcp/auth` received no Bearer token (or `/mcp` when anonymous mode is not configured), or `/mcp/openai` received an anonymous `events/subscribe` or `events/unsubscribe`. The `WWW-Authenticate` header points to the protected resource metadata. |
| `405` | Any method other than `POST`. The server is stateless: it does not open `GET` event streams or keep sessions to `DELETE`. |
| `400` | The body is not valid JSON (JSON-RPC `-32700`) or is an empty batch (`-32600`). |
| `202` | The request held only notifications; there is no body. |

## Rate limits

The MCP server adds no rate limit of its own and does not retry tool calls. Each tool call is one PicSee API request. PicSee counts requests per account and per API endpoint, in wall-clock seconds, so two different tools do not share a limit but two parallel calls to the same tool do. Anonymous callers all share one account, so anonymous link creation can be limited at busy times.

| Tool | PicSee API limit |
| --- | --- |
| `create_short_link` | The plan's rate limit (see [PicSee API plans](https://picsee.io/developers)); concurrent calls are allowed |
| `get_api_status`, `get_api_usage_by_external_id`, `get_my_domains`, `get_my_tags`, `get_my_tracking_tools`, `list_webhooks` | 1 call per second |
| `list_short_links`, `edit_short_link`, `delete_short_link` | 1 call per second |
| `get_link_overview` | No call limit; how fresh the numbers are depends on the plan |
| `get_link_daily_clicks`, `get_link_platforms`, `get_link_referrers`, `get_link_regions` | 10 calls per second on Advanced; 1 call per second on other plans |
| `get_link_hourly_clicks` | 10 calls per second (Advanced only); results are cached for 10 minutes |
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
