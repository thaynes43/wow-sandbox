# ADR-002: One site, its stack, and who gets in

Date: 2026-12-22. Status: accepted. Builds on [ADR-001](001-monorepo-and-market-data.md).

## Context

A small group of World of Warcraft Forever players wants tools: first auction house prices, later a crafting planner, deal alerts and things not yet named. They use them in a browser and through their own agents (Claude, Codex, ChatGPT) over MCP. Everyone already has an account on the owner's Authentik. Cigar Journal, by the same owner, runs the same kind of app with an MCP OAuth server that those three agents have completed.

## Decisions

### 1. One site, with sections

- The site serves every WoW Forever tool. Its address is configuration (`SITE_URL`, today `https://wowforever.haynesnetwork.com`); its name is set once, in `packages/site` (today "WoW Forever tools"). The footer says the site is not affiliated with Blizzard.
- Each tool is a section at its own path. Auctions is the first, at `/auctions`. The home page and the header list sections from one registry (`apps/web/app/sections.ts`); a new tool adds an entry and a route folder, not a redesign. No placeholder appears for a tool that is not built.
- Site-wide code (`packages/site`, `packages/db`, `packages/auth`, `packages/oauth`, the layout) never imports section code. A section keeps its tables in its own Postgres schema (`auctions`) and its code in its own package (`packages/auctions`).
- One MCP server serves the whole site at `/mcp`. Tool names start with their section (`auctions_list_markets`, …) so other families can sit beside them.

### 2. Stack

Cigar Journal's, minus what this site does not need:

| Part | Choice |
| --- | --- |
| Workspace | pnpm, TypeScript on Node 24, no build step for packages |
| Web | Next.js 16 (App Router), built with webpack because the packages are NodeNext ESM with `.js` import suffixes; Tailwind 4 |
| Database | PostgreSQL 16, Drizzle for queries, numbered SQL migrations under an advisory lock |
| Sign-in | Better Auth 1.7 with its generic OAuth plugin pointed at Authentik |
| MCP | the official TypeScript SDK, Streamable HTTP, stateless, behind Express |
| MCP OAuth | Cigar Journal's `packages/oauth`, ported |
| Tests | Vitest against embedded Postgres 16, at most two workers |

Left out on purpose: local passwords, invites, account linking, operator service tokens, photos and the crawler.

### 3. Who gets in

**Anyone who can sign in to the owner's Authentik may use the site, a Plex login included** (owner's ruling, 2026-12-22). Nobody is listed or invited, and there is no Authentik group for the site. Authentik has no public sign-up, and a Plex login works only for people on the owner's Plex servers. On the Authentik side (haynes-ops PR 5425) the application has no policy binding, and a scope mapping on the `wowforever` provider adds the value `wowforever` to the `groups` claim of every account that signs in through it. The site's gate below is unchanged: it still requires that claim value, so access stays fail-closed if the mapping or the setting goes missing. To shut one person out, deactivate their Authentik account (see the re-check below).

**Sign-in is Authentik only.** Better Auth runs the authorization code flow with PKCE (S256), asks for `openid profile email offline_access`, and verifies the ID token against Authentik's published keys with a nonce.

**Access fails closed on the `groups` claim.** Better Auth's `user.validateUserInfo` gate runs with the provider's claims before it creates a user and on every later sign-in. It admits only when `groups` is an array of strings that contains `AUTH_ALLOWED_GROUP` exactly. A missing claim, a claim of any other shape, a claim without that value, or an unset or blank `AUTH_ALLOWED_GROUP` refuses. There is no default. An admitted person's first sign-in creates the user. As a second lock, the session-create hook refuses any session whose user had no membership confirmation in the last two minutes, and posting an ID token straight to the sign-in endpoint is refused, so no path skips the gate.

**Shutting someone out takes effect within minutes.** Deactivate their Authentik account. Authentik does not tell the site, so the site asks.

- A membership confirmation is trusted for five minutes (`MEMBERSHIP_MAX_AGE_MS`).
- After that, the next web request, MCP code exchange or MCP token refresh uses the stored Authentik refresh token (encrypted with `AUTH_SECRET`) to get fresh claims from Authentik's userinfo endpoint and checks `groups` again.
- A definite no revokes everything the user holds at once: every web session, every MCP access and refresh token, the keys of their PCs (since [ADR-016](016-automatic-uploads.md)), and the stored Authentik tokens. A definite no is: the claim value is gone, the claim is missing or malformed, Authentik answers `invalid_grant` (user deactivated, grant revoked or expired), or the subject changed.
- If Authentik cannot be reached, the request is refused (the web shows "try again", the token endpoint answers 503 `temporarily_unavailable`) and nothing is revoked or spent.
- MCP access tokens last five minutes.

So after deactivation, a web session ends within five minutes and an agent loses access within ten (a token minted just before the confirmation went stale, plus its five minutes). A member who uses nothing for longer than Authentik's refresh-token lifetime signs in again and reconnects agents.

**MCP clients use the site's own authorization server** (ported from Cigar Journal): RFC 8414 and RFC 9728 discovery, dynamic client registration, PKCE S256 only, RFC 8707 audience binding to `SITE_URL/mcp`, a consent screen, opaque tokens stored only as SHA-256 hashes, and refresh-token rotation with reuse detection. Scopes are site-wide: `read`, `upload` (since [ADR-008](008-export-uploads-and-records.md)), `personal` for a person's own settings (since [ADR-010](010-deals-and-watchlist.md)) and `offline_access`. `/oauth/authorize` needs a signed-in user who passed the gate, so the gate covers agents too, and it sends nobody to a client's redirect URI before sign-in. Registration is open, as the MCP clients need, but bounded: redirect URIs must be https, or http on a loopback address, with no fragment; names, URI lists, grant types and the request body are capped. The consent screen names the host the code will go to. Replaying a code or a refresh token revokes the tokens it issued. The MCP server checks every request's bearer token against the shared database, so a revocation counts from the next request.

**The development issuer cannot reach production.** `tools/fake-oidc` stands in for Authentik in tests and `pnpm dev`. It refuses to start when `NODE_ENV` is `production`, it listens only on loopback over plain http, the sign-in config refuses an http or loopback issuer in production, and the image does not contain it.

**When Authentik is down** (2026-12-23, OP1415). Two Better Auth instances share the database and `AUTH_SECRET`:

- One reads and ends sessions. It knows no provider, asks Authentik for nothing and can sign nobody in. People whose access was confirmed in the last five minutes keep using the site.
- The other can sign people in. Better Auth reads Authentik's addresses while it starts, without a time limit, so this one is made only once Authentik has answered, at the first sign-in. Until then a sign-in says that Authentik is not answering. The next one tries again, so nothing needs a restart.
- Everyone who waits shares one attempt, five seconds at most. Requests of one person share one access check in the same way.
- `/api/health` touches none of this.

**What sign-ins leave behind is pruned** (2026-12-23, OP1415; answers half of Q-07). The hourly `purge` role removes sessions, consents, codes and tokens a day after they ended, and agent registrations that got no token for 90 days and hold nothing. A used refresh token stays until it expires: if it comes back, it was stolen, and that ends everything issued after it. An agent that comes back after 90 days registers again.

### 4. Auction data in this first cut

- Markets, items, scans and per-scan item summaries follow ADR-001. Blizzard API rows have their own tables; the database holds their expiry to at most 30 days after fetch (a CHECK) and 30 days from now (a trigger), and on an update `fetched_at` is fixed and the expiry can only move earlier, so a row cannot be re-stamped to live longer; `auctions.purge_expired_api_data()` deletes expired rows, and readers use the `live_api_*` views, which hide them. Scans have no API source, so API data has no way into permanent history. The Blizzard feed that writes these tables is [ADR-003](003-blizzard-auction-feed.md).
- A listing is keyed by item id and suffix id (0 for none). For Blizzard data the suffix id is the auction's bonus id (ADR-003); for uploads it is the bonus id in the item link, the same id (ADR-008).
- The item page shows the lowest and highest minimum buyout in the chosen range, labelled with that range. All-time records have a section of their own, from uploads only (ADR-008).
- Seed data is made up and labelled "Sample data" wherever it shows.

### 5. One image

`ghcr.io/thaynes43/wowforever` carries every role: `web` (default), `mcp`, `migrate`, `seed` and `purge`, chosen by the container command (see the Dockerfile). Pull requests build it without pushing. Only a push to `main` or a `v*` tag pushes it, signed with a keyless cosign signature.

## Consequences

- Every web request makes one database read for the session; one request per user per five minutes also calls Authentik.
- An Authentik outage longer than five minutes makes the site and the agents refuse until it is back. That is the fail-closed direction, chosen on purpose.
- The Authentik provider must allow the `refresh_token` grant and the `offline_access` scope; without them every re-check fails and members are signed out every five minutes.

## Open questions

- **Q-01: the listing key.** Blizzard's API answers half of it (2026-12-22, ADR-003): an auction carries zero or one bonus id, and that id is the suffix, so Blizzard rows use `suffix_id` = bonus id, 0 for none, which fits the existing integer column. Auctions with more than one bonus id are left out and counted; none have been seen. Its `modifiers` (type 28) do not separate prices and are ignored. The other half is answered by ADR-008: an Auctioneer export carries the same bonus id in the item link.
- **Q-02: all-time lows and highs.** Answered by ADR-008.
- **Q-03: Authentik refresh tokens.** Confirm against the live Authentik that a refresh returns current `groups` and rotates the refresh token, and pick the refresh-token lifetime, which caps how long an idle member stays signed in.
- **Q-04: item names.** Answered 2026-12-22 (ADR-003): names from Blizzard's API live in `auctions.api_item_names` under the 30-day rule, never in `auctions.items`. Readers prefer `auctions.items` (for names an upload can supply later), then Blizzard's live name, then "Item <id>". About a third of listed items have no name in Blizzard's API.
- **Q-05: consent screen.** Kept from Cigar Journal. For one small group it may be one click too many; it also shows what an agent may do.
- **Q-06: seed data in production.** The `seed` role exists. Whether the first deployment runs it, and when to remove the sample scans, is the deployment story's call.
- **Q-07: registration abuse.** Client registration has no rate limit; a limit at the ingress is the follow-up. Unused clients and expired rows are pruned since 2026-12-23 (decision 3).
