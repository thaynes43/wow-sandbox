# ADR-001: One repo, and two separate sources of market data

Date: 2026-12-22. Status: accepted for the repo layout; the data rules are to be confirmed against a real export and live API calls.

## Decisions

1. **One monorepo** holds the web app, the MCP server, shared code and the addons. The apps use a pnpm workspace. Addons are plain folders with no build step.
2. **A market is a region, a ruleset and a faction.** Forever has no realms, and players in the same market see the same auction house. Every price belongs to a market.
3. **Uploads and Blizzard's API are both used, and stored apart.**
   - Uploaded Auctioneer exports build the permanent history, including all-time lows and highs.
   - API data gives current prices. It is deleted within 30 days and never enters the permanent history. The app names Blizzard as its source.
4. **Exports upload over HTTP, not inside an MCP call.** An export has about 300,000 rows. The MCP server gives the agent a one-time link, and the agent sends the file there.
5. **Prices are asking prices.** An export shows what is listed, not what sold. The app says so wherever it estimates profit.
6. **Sign-in is Authentik** for both the web app and the MCP server. Who may sign in is in [ADR-002](002-site-stack-and-access.md) (since 2026-12-22: anyone with an Authentik login).

## Why

Blizzard's [Developer API terms](https://www.blizzard.com/en-us/legal/a2989b50-5f16-43b1-abec-2ae17cc09dd6/blizzard-developer-api-terms-of-use) set a maximum of 30 days for keeping API data and require naming Blizzard as the source. All-time records need data that lasts longer, so they come only from uploads.

## Consequences

- History has gaps when nobody uploads.
- One absurd listing must not set a record. The rule is in [ADR-008](008-export-uploads-and-records.md).

## Open

- The export's format and fields. Answered 2026-12-22 from the addon's public code: [ADR-008](008-export-uploads-and-records.md).
- Which markets the first users play in.
- Whether the Blackwater auction house is a market of its own. Uploads of it are refused until that is decided.
- The auction house cut. Blizzard has not published it, so it will be a setting.
