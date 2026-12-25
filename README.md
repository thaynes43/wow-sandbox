# wow-sandbox

World of Warcraft Forever tools: one site for a small group of players, with an MCP server for their agents, plus in-game addons.

| Folder | Contents |
| --- | --- |
| [`apps/`](apps/README.md) | The site (`web`), its MCP server (`mcp`) and the commands that run and exit (`jobs`) |
| [`packages/`](packages/README.md) | Code the apps share: database, sign-in, MCP OAuth, and each tool's own package |
| [`addons/`](addons/README.md) | In-game addons, including [Revelation Timers](addons/RevelationTimers/README.md) for Paladins |
| `tools/` | Repo checks, the stand-in Authentik for tests, and the local dev launcher |
| [`docs/`](docs/) | [Decisions](docs/adr/) and [deployment](docs/deploy.md) |

The site lives at the address in `SITE_URL` (today `https://wowforever.haynesnetwork.com`). Its first tool is the auction house: prices and price history per item and market, deals, and a private watchlist. The second is Merchant's Favor: pick rewards and get the crates and materials to buy for them. The third is crafting: what to make or farm for gold with your professions, and what every recipe costs and sells for. The fourth is gear: what your characters wear in their main and off spec, and what is in their bags and bank, from the [GearLedger](addons/GearLedger/README.md) addon. A Windows PC can send the game's files by itself ([ADR-016](docs/adr/016-automatic-uploads.md)). Sign-in is Authentik, for members of one group only ([ADR-002](docs/adr/002-site-stack-and-access.md)).

## Develop

Needs Node 24 or later and pnpm.

```bash
pnpm install
pnpm dev            # the whole site on made-up data: http://localhost:3000, MCP on :8081
pnpm lint
pnpm typecheck
pnpm test           # every package's tests, one package at a time
pnpm build          # the web app's production build
pnpm check:addons   # every addon can load
```

The script for PCs is tested with PowerShell 7 when `pwsh` is installed, and by the `pc-script` workflow on Windows.

`pnpm dev` starts a throwaway Postgres with sample data and a stand-in Authentik and a stand-in push service; on the sign-in page, pick a made-up person. Test Member has made-up characters with gear, Test Newcomer has nothing yet. To run a second copy beside it, set `DEV_WEB_PORT`, `DEV_MCP_PORT` and `FAKE_OIDC_PORT`. `DEV_AUCTIONS=full pnpm dev` adds a made-up Blizzard auction house of real size, which the auction browser needs. Nothing it creates outlives the process.

## Add an addon

1. Copy the addon's folder to `addons/<AddonName>`. The folder name must match its `.toc` file.
2. Run `pnpm check:addons`.
3. Open a pull request.

Auction exports and SavedVariables can contain character names. This repo is public, so never commit them. CI refuses them, and archives, by content as well as by name (`tools/no-game-data.js`).
