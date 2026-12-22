# Packages

Code shared by the apps, one folder per package. Packages ship TypeScript source; there is no build step.

| Package | Scope | What |
| --- | --- | --- |
| `config` | site-wide | ESLint, TypeScript and Vitest settings |
| `site` | site-wide | The site name and `SITE_URL` |
| `db` | site-wide | Postgres connection, migrations (all of them, numbered), identity and OAuth tables, the embedded Postgres test harness |
| `auth` | site-wide | Sign-in with Authentik through Better Auth, the group rule and the membership re-check |
| `oauth` | site-wide | The authorization server MCP clients use, ported from Cigar Journal |
| `auctions` | auctions | The `auctions` schema's tables, read queries, item details (`src/details.ts`), money formatting, seed data, the API-data purge and the Blizzard feed (`src/feed/`) |
| `favor` | favor | The checked facts about Waylaid Crates and Merchant's Favor rewards, and the planner. No tables |

Site-wide packages never import a tool's package. A new tool gets its own package and, when it stores anything, its own Postgres schema. A tool may read another tool's package: `favor` gets its prices and item details from `auctions`.
