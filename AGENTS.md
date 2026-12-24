# AGENTS.md

Guide for agents working in this repo. `CLAUDE.md` is a symlink to this file.

World of Warcraft Forever tools: one site with an MCP server, plus addons. Layout and commands are in [README.md](README.md); decisions are in [docs/adr/](docs/adr/); deployment needs are in [docs/deploy.md](docs/deploy.md).

## Rules

- One branch per task (`agent/<slug>`), a pull request for every change, never push to `main`.
- This repo is public. Never commit auction exports, SavedVariables, character or account names, or credentials. Tests and seed data use made-up data.
- Addons run in the game client on Lua 5.1 and must not automate play: no buying, bidding or posting without a player's click.
- API data and uploaded data stay apart: API data is deleted within 30 days and never enters permanent history (ADR-001). The database enforces the expiry; read API data only through the `auctions.live_api_*` views (ADR-003). Only the `feed` role holds the Blizzard key.
- What an item does comes from Blizzard's record (ADR-005), never from memory and never a guess. Blizzard's text is shown as text, not HTML. A section whose items nobody may have listed adds their ids in `apps/jobs/src/scripts/feed.ts`.
- Uploaded exports hold player names. Read them only through `packages/auctions/src/export`, which drops the seller while parsing; never store, log or echo anything else from a file. Tests make their own files with `@wow/auctions/testing` (ADR-008).
- A gear file holds character names and ids (ADR-015). Read it only through `packages/gear/src/ledger`, which takes the format's own fields and nothing else. A name never goes into a log, an error message, a test or a commit, and the game's character id (GUID) never into an answer. A place nobody has looked into is unknown, never empty.
- Anything that takes a file goes through `packages/uploads` and `apps/web/lib/uploads`.
- A PC's key (ADR-016) sends its owner's files and does nothing else. Look keys up only through `findPc`, check the owner's access every time, and give every key that is not in use the same answer. A key or a setup code never goes into an address, a log or an agent's answer, and no MCP tool makes one.
- `apps/web/public/uploads/pc.ps1` runs on people's PCs and is served as it is. It stays readable, plain ASCII and within Windows PowerShell 5.1, needs no administrator rights, never writes to the game's folder and never updates itself. Raise `$Version` there and `PC_SCRIPT_VERSION` together. PCs keep an old version until someone updates them, so the endpoints must keep working for it.
- Access fails closed (ADR-002): only a verified `groups` claim containing `AUTH_ALLOWED_GROUP` gets in, on the web and through MCP. Do not add a default group, a local login or a path that creates a session without the gate. Only `signInAuth()` can sign someone in; `auth` must never wait for Authentik.
- `tools/fake-oidc` and `tools/fake-push` are for tests and `pnpm dev` only. Never import them from app or package runtime code.
- Alerts go through `packages/alerts` (ADR-012). A section says what is new and records it before it is sent. Push addresses come from browsers: send only through `postMessage`, which checks them.
- Site-wide code (`packages/site`, `db`, `auth`, `oauth`, `alerts`, `uploads`, `apps/web/lib`, the web layout) never imports a tool's package. A tool keeps its tables in its own Postgres schema and prefixes its MCP tools with its section (`auctions_`, `favor_`, `crafting_`, `gear_`).
- Game facts about Merchant's Favor live in `packages/favor/src/data`, each with sources, a check date and a status (ADR-004). Change a number only with a source about WoW Forever; Season of Discovery looks similar and is a different game. Mark what sources do not settle as `unconfirmed`.
- Recipes live in `packages/crafting/src/data/recipes.json`, written by `pnpm --filter @wow/crafting import-recipes` (ADR-007). Never edit it by hand: put a correction in `checked.ts` and import again. Do not copy GPL or all-rights-reserved addon data into this repo.
- What is worth making is ranked in one place, `packages/crafting/src/recommend.ts` (ADR-009). A material without a known origin is never called farmable. A person's professions are theirs: take the user from the session or the token, never from a form, a URL or a tool's arguments.
- What an item is called, its quality and its category come from `packages/auctions/src/item-facts.ts` (ADR-011). Use its fragments in every query that shows an item; never join the name tables yourself.
- The item and enchant lists in `packages/db/reference` are written by `pnpm --filter @wow/game-data import-items`, never by hand. For a new game build run it first, then `import-recipes`.
- Every MCP tool and query result is bounded.
- An MCP tool that cannot answer returns `fail({ reason, message, fields, useTool })` with a reason from `apps/mcp/src/tools/errors.ts` (ADR-013). Nothing found is not a failure. A tool with pages uses `pageArg` and `pageView` from `tools/auction-lists.ts`.
- What an item usually asks comes from `packages/auctions/src/usual-prices.ts`, and what a deal is from `packages/auctions/src/deals/rule.ts` (ADR-010). Do not work out either a second time elsewhere.
- What buying a number of units costs is `costOfBuying` over `getLatestPriceLevels` (ADR-014). Never add up the variants of an item.
- A person's own data (watchlist, professions, gear, uploads) is read and written with the user id of the session or token, never one from a request. An MCP tool that changes a person's own settings needs the `personal` scope; don't add a scope per tool.
- Prices are asking prices in copper. Pages and tools say so and never call them sales.
- Record a decision that others must follow as a new file in `docs/adr/`.
- Work is tracked in OpenProject, project `haynes-engineering`, saga 1365. Do not keep a second backlog here.

## Before a pull request

Run `pnpm lint`, `pnpm typecheck`, `pnpm test`, `pnpm build` and `pnpm check:addons`. CI runs all of them, checks that Lua files parse, and builds the image.

Tests that need Postgres start an embedded Postgres 16 per test file. Suites run one package at a time with at most two workers; keep it that way, the dev pods and CI share nodes.

## Automated PR review

Every non-draft PR gets an advisory review from Claude Code (`.github/workflows/claude-code-review.yml`); `claude.yml` answers `@claude` mentions. Reviews are advisory and optional, never required checks, and an unavailable reviewer does not block a merge. Complete the required tests and review the diff yourself. Read any findings before merging: fix each one, or answer it on the PR with a concrete reason it is wrong. Both workflows need the `CLAUDE_CODE_OAUTH_TOKEN` repo secret; without it they finish green and review nothing.
