# Apps

Both apps ship in one image (`ghcr.io/thaynes43/wowforever`, see the [Dockerfile](../Dockerfile) and [deployment](../docs/deploy.md)).

## `web`

The site, Next.js. Every page needs a signed-in Authentik user whose `groups` claim carries the site's value ([ADR-002](../docs/adr/002-site-stack-and-access.md)).

| Path | What |
| --- | --- |
| `/signin` | Sign in with Authentik |
| `/` | The site's tools, from `app/sections.ts` |
| `/auctions` | Item search and the market's latest scan |
| `/auctions/items/<id>` | An item's latest price per variant, scan age, history chart and scans |
| `/api/auth/*` | Better Auth (the Authentik callback is `/api/auth/callback/authentik`) |
| `/oauth/*`, `/.well-known/*` | The authorization server MCP clients sign in through |
| `/api/health` | Liveness |

A new tool adds an entry to `app/sections.ts` and its own route folder. Site-wide parts (layout, sign-in, OAuth) never import a tool's package.

## `mcp`

One MCP server for the whole site at `/mcp` (Streamable HTTP, stateless). Every request needs a bearer token from the site's authorization server with the `read` scope. Tool names start with their section:

| Tool | Returns |
| --- | --- |
| `auctions_list_markets` | Markets (region, ruleset, faction) and each one's latest scan |
| `auctions_search_items` | Items by name or id with the latest lowest buyout, at most 25 |
| `auctions_get_item_price` | An item's latest scan result per variant in one market |
| `auctions_get_item_history` | Per-scan history of one variant, at most 200 points and 365 days |

All prices are asking prices in copper, not sales. Results built on seed data say `sampleData: true`.
