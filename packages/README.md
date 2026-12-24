# Packages

Code shared by the apps, one folder per package. Packages ship TypeScript source; there is no build step.

| Package | Scope | What |
| --- | --- | --- |
| `config` | site-wide | ESLint, TypeScript and Vitest settings |
| `site` | site-wide | The site name and `SITE_URL` |
| `db` | site-wide | Postgres connection, migrations (all of them, numbered), reference data loaded from files (`reference/`), identity and OAuth tables, the embedded Postgres test harness |
| `auth` | site-wide | Sign-in with Authentik through Better Auth, the group rule and the membership re-check |
| `oauth` | site-wide | The authorization server MCP clients use, ported from Cigar Journal |
| `uploads` | site-wide | Files the game saved and people send: the strict reader for the game's Lua, item links, unpacking with limits, one-time links and what is noted about each upload ([ADR-008](../docs/adr/008-export-uploads-and-records.md)), and the PCs that send by themselves ([ADR-016](../docs/adr/016-automatic-uploads.md)). A section brings its table, limits and format |
| `alerts` | site-wide | Messages to a person's own phones and desktops by Web Push: devices, quiet hours, the key pair, encryption and the sender ([ADR-012](../docs/adr/012-alerts.md)). A section says what is worth one |
| `auctions` | auctions | The `auctions` schema's tables, read queries, item details (`src/details.ts`), the auction browser (`src/browse/`), the usual price (`src/usual-prices.ts`), what a number of units costs (`src/quote.ts`), the deal rule and the deals (`src/deals/`), watchlists (`src/watch/`), money formatting, seed data, the API-data purge, the Blizzard feed (`src/feed/`), and reading Auctioneer exports into permanent history and records (`src/export/`). `@wow/auctions/testing/market` is a made-up auction house of real size, for tests and `pnpm dev` only |
| `favor` | favor | The checked facts about Waylaid Crates and Merchant's Favor rewards, and the planner. No tables |
| `crafting` | crafting | Every profession's recipes and where materials come from as a data file, the import that rebuilds it for a new game build, vendor prices, and the margin calculation ([ADR-007](../docs/adr/007-recipes-and-crafting-margins.md)); the ranking of ways to make gold and each person's professions, in the `crafting` schema ([ADR-009](../docs/adr/009-gold-planner.md)) |
| `gear` | gear | What people's own characters wear and own, in the `gear` schema: reading the GearLedger addon's file (`src/ledger/`), keeping the latest of each part, the gear of each spec and where it is, and searching everything owned ([ADR-015](../docs/adr/015-gear.md)). `@wow/gear/testing` makes made-up files and has the made-up characters of `pnpm dev`; `pnpm --silent --filter @wow/gear made-up-file` prints a file |
| `game-data` | imports | Reads the game's own tables and AllTheThings, and writes the item and enchant lists in `packages/db/reference` ([ADR-011](../docs/adr/011-item-names-from-the-game.md)). Used by import scripts only |

Site-wide packages never import a tool's package. A new tool gets its own package and, when it stores anything, its own Postgres schema. A tool may read another tool's package: `favor` gets its prices and item details from `auctions`, `crafting` its prices from `auctions` and what a recipe costs in favor from `favor`, and `gear` its item names and details from `auctions`.
