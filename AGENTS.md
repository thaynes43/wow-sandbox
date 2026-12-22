# AGENTS.md

Guide for agents working in this repo. `CLAUDE.md` is a symlink to this file.

World of Warcraft Forever tools: an auction house web app and MCP server (planned), plus addons. Layout and commands are in [README.md](README.md); decisions are in [docs/adr/](docs/adr/).

## Rules

- One branch per task (`agent/<slug>`), a pull request for every change, never push to `main`.
- This repo is public. Never commit auction exports, SavedVariables, character or account names, or credentials. Tests use made-up data.
- Addons run in the game client on Lua 5.1 and must not automate play: no buying, bidding or posting without a player's click.
- API data and uploaded data stay apart: API data is deleted within 30 days and never enters permanent history (ADR-001).
- Record a decision that others must follow as a new file in `docs/adr/`.
- Work is tracked in OpenProject, project `haynes-engineering`, saga 1365. Do not keep a second backlog here.

## Before a pull request

Run `pnpm test` and `pnpm check:addons`. CI runs both and checks that Lua files parse.

## Automated PR review

Every non-draft PR gets an advisory review from Claude Code (`.github/workflows/claude-code-review.yml`); `claude.yml` answers `@claude` mentions. Reviews are advisory and optional, never required checks, and an unavailable reviewer does not block a merge. Complete the required tests and review the diff yourself. Read any findings before merging: fix each one, or answer it on the PR with a concrete reason it is wrong. Both workflows need the `CLAUDE_CODE_OAUTH_TOKEN` repo secret; without it they finish green and review nothing.
