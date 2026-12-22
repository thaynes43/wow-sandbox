# wow-sandbox

World of Warcraft Forever tools: an auction house web app and MCP server, plus addons.

| Folder | Contents | State |
| --- | --- | --- |
| [`addons/`](addons/README.md) | In-game addons, one folder each | Ready for addons |
| [`apps/`](apps/README.md) | The auction web app and its MCP server | Planned |
| `packages/` | Code shared by the apps | Planned |
| `tools/` | Scripts that check this repo | `check-addons` |
| [`docs/`](docs/adr/001-monorepo-and-market-data.md) | Decisions | |

## Add an addon

1. Copy the addon's folder to `addons/<AddonName>`. The folder name must match its `.toc` file.
2. Run `pnpm check:addons`.
3. Open a pull request.

## Develop

Needs Node 24 or later and pnpm.

```bash
pnpm install
pnpm test           # every package's tests
pnpm check:addons   # every addon can load
```

Auction exports and SavedVariables can contain character names. This repo is public, so never commit them.
