# ADR-003: The Blizzard auction feed

Date: 2026-12-22. Status: accepted. Builds on [ADR-001](001-monorepo-and-market-data.md) and [ADR-002](002-site-stack-and-access.md). Tracker: OP1377.

## What Blizzard's API returns

Checked against the live API with the owner's key on 2026-12-22; the counts are from that day.

- Token: client credentials at `https://oauth.battle.net/token`, valid 24 hours.
- Host `https://us.api.blizzard.com`, namespace `dynamic-forever-us` for auctions and `static-forever-us` for items. Rulesets 1 PvP, 2 Normal, 3 Roleplay, 15 Roleplay PvP.
- `/data/wow/ruleset/{id}/auctions/` (the trailing slash is needed) lists 15 auction houses. Each name gives the faction ("Alliance Auction House", "Horde Auction House", "Blackwater Auction House"), five houses each.
- **The ruleset in the path does not filter.** Every ruleset returns the same 15 houses, a house's `ruleset` link echoes the URL, and one house returned byte-identical data under two rulesets. Nothing in the API says which house belongs to which ruleset.
- `/data/wow/ruleset/{id}/auctions/{house}`: `{ id, name, auctions, commodities, ruleset }`. An auction is `{ id, item: { id, context?, bonus_lists?, modifiers? }, buyout?, bid?, quantity, time_left }`. There is no owner or seller field. Quantity has always been 1. A few auctions are bid only. A house with no listings has no `auctions` field.
- `/data/wow/ruleset/{id}/auctions/{house}/commodities`: `{ auctions: [{ id, item: { id }, quantity, unit_price, time_left }] }`. Stackable goods are listed here.
- Size: the busiest Alliance house had 141,206 auctions (14.4 MB) and 98,204 commodities (8.6 MB).
- About 27% of auctions carry `bonus_lists`, always zero or one id (93 distinct ids from 12688 to 13179). They look like random suffixes. `modifiers` holds only type 28 and does not move price; `context` is the item's source.
- Each response has `Last-Modified`; the auctions and commodities of a house share it. `If-Modified-Since` returns 304 with no body. HEAD returns 404. The data updated hourly at about 16 minutes past the hour (19:15:56, then 20:15:56 UTC, with no change at four checks in between).
- `/data/wow/item/{id}` gives the name and quality, but about a third of listed items return 404 (11 of 30 sampled). Item search misses the same items.

## Decisions

1. **The house is configuration.** `FEED_HOUSES` maps each market to its house id (`us-normal-alliance=<id>`). It has no default, and no code or example names a house for a market; the deployment sets it (the house for US Normal Alliance is recorded under "Answered" below). A missing or malformed mapping stops the run before any fetch or write. The run also refuses a house whose name is not the market's faction.
2. **A listing is keyed by item id plus bonus id**, 0 for none, in the existing `suffix_id` column (ADR-002 Q-01). An auction with more than one bonus id cannot be keyed that way. It is left out of the summary on purpose, counted in the snapshot (`skipped_count`) and logged. None have been seen yet. If more than 1% of a house's auctions carry several bonus ids, the shape has changed: the run refuses the data until the key is decided again.
3. **Both endpoints, one snapshot.** A run fetches the house's auctions and commodities with `If-Modified-Since` set to the last snapshot's `Last-Modified`. If both answer 304, nothing is written. If only one changed, the other is fetched in full, so a snapshot is always complete. Commodity rows use bonus id 0.
4. **Bad data never replaces good data.** The run writes nothing, keeps the last snapshot and exits non-zero on any of these: a non-200 answer, a body that is not complete JSON, the wrong house or faction, no auctions list, more than 1% malformed listings, fewer than `FEED_MIN_LISTINGS` auctions or fewer than that many commodities (each on its own, default 1,000), or fewer than `FEED_MIN_RATIO` (default 0.5) of the last snapshot's auctions or commodities, subject to the way out in decision 11. A snapshot, its rows and its price levels are written in one transaction, under a per-market lock so two runs cannot interleave. One market's failure does not stop the next market or the purge.
5. **Per-unit asking prices.** Non-commodity unit price = `buyout / quantity`. The median is over units, so a large stack weighs more than a single item. Bid-only listings count towards auctions and quantity but have no price.
6. **Retention of fresh observations.** [ADR-018](018-hourly-auction-history.md) replaces daily thinning. Under [ADR-019](019-price-expiry.md), new auction snapshots expire 29 days and 12 hours after fetch. This leaves 12 hours for the hourly purge. Names and details retain their own expiry. The database still enforces at most 30 days (migrations 0003 and 0004). All fresh snapshots stay until expiry; unchanged responses add no point. Price levels and item totals still belong only to the newest snapshot. Storage and historical query costs grow; ADR-018 records the implications.
7. **Price levels for the newest snapshot only.** For a planner that prices buying many units, `auctions.api_price_levels` holds each variant's distinct unit buyouts and the quantity at each. The feed replaces a market's levels in the transaction that writes its snapshot, so a reader sees the old set or the new one, never a mix or a gap. `getLatestPriceLevels` serves the market's newest source: the Blizzard snapshot or the newest scan with levels (`auctions.scan_price_levels`; today only the made-up seed writes those). It returns at most 500 items per call and the 500 cheapest levels per variant.
8. **Names are API data too.** Names from the item endpoint go to `auctions.api_item_names` with their own 29-day expiry and the same database guard, never to the permanent `auctions.items` (ADR-002 Q-04). A 404 is stored as "not found" for 7 days and asked again only after that. Which name readers show is decided in [ADR-011](011-item-names-from-the-game.md). The feed looks up at most `FEED_NAME_BUDGET` items per run, pausing `FEED_NAME_PAUSE_MS` between calls; the same call gives what the item does ([ADR-005](005-item-details.md), which also sets the numbers and the order). Names within 3 days of expiry are looked up again first.
9. **Readers use the live views.** `live_api_snapshots`, `live_api_item_prices`, `live_api_item_names` and `live_api_price_levels` hide expired rows before the purge runs. Pages and MCP tools name Blizzard as the source of its prices, keep them apart from scans, and show Blizzard's time for the data (`Last-Modified`), not the fetch time.
10. **Only the feed holds the key.** The `feed` role reads `BLIZZARD_CLIENT_ID` and `BLIZZARD_CLIENT_SECRET`, trims them (a stray space in a pasted value makes Blizzard refuse it), and never logs them, the token or a header.
11. **A lasting drop is accepted once the baseline is stale** (2026-12-22). Only an accepted snapshot replaces the last good one. So without a way out, a real fall below `FEED_MIN_RATIO` (a long maintenance, say) would be refused against the same old snapshot every hour, and the site would show old prices until they expired.
    - The ratio is checked only while the last good snapshot is less than `FEED_RATIO_GRACE_HOURS` (default 3, at least 1) older than the new data.
    - The gap is measured on the endpoint that dropped (auctions or commodities), comparing its `Last-Modified` with the last good snapshot's. A header that stops moving on the other endpoint therefore cannot hold a real drop back.
    - The fetch times stand in for a missing header.
    - A `Last-Modified` more than 10 minutes ahead of the fetch time is not trusted: it is logged (`feed.bad_last_modified`), not stored, and the fetch time is used instead. A false future header can therefore neither skip the check nor stall later `If-Modified-Since` requests.
    - With hourly updates, a single bad response is refused, and the next normal update is accepted as usual.
    - A drop that persists through every update for three hours is accepted. The run logs `feed.ratio_override` with the endpoints, both counts and both data times, and the accepted snapshot becomes the new baseline.
    - The absolute minimums and the malformed and multi-bonus checks always apply.
    - The rule needs no stored state beyond the last good snapshot, so every run, a new process, applies it the same way.
    - The cost: when the baseline is already stale for another reason (Blizzard or this feed down for three hours), the first response after it is not compared with anything. If it is bad, it shows for one hour, until the next update replaces it.

## Consequences

- The house of each market is set by the deployment, from evidence outside Blizzard's API. Nothing in code guesses it.
- History keeps every fresh observation, normally hourly, for at most 29 days and 12 hours. Unchanged responses, failed fetches and absent item variants leave gaps; older observations already removed by thinning cannot be recovered.
- About four in ten listed items have no name here. Since [ADR-011](011-item-names-from-the-game.md) other sources name most of them.
- Variants show their bonus id ("Bonus 12718") until an upload names the suffix (ADR-008).

## Answered

- **Which house is US Normal Alliance: house 111** (2026-12-22, settled by the coordinator from public sources; the API cannot tell).
  - auctionhouse.tk.gg/data groups the houses by ruleset:
    - Group 2 (houses 111 Alliance, 114 Horde, 117 Blackwater) is Normal, and "matches an in-game scan from a Normal realm exactly".
    - Group 1 (110, 113, 116) is PvP.
    - Group 3 (112, 115, 118) is Hardcore, which has not launched; those houses are empty.
    - The two Roleplay groups are inferred there, not confirmed.
  - wowfah.com/us/normal/alliance showed 3,206,073 units for the 20:15 UTC data, the number tk.gg reports for house 111. As a control, wowfah.com/us/pvp/alliance showed 3,143,801, the number for house 110.
  - The mapping stays configuration: the deployment sets `FEED_HOUSES=us-normal-alliance=111`. If Blizzard renumbers houses or another market is added, the deployment changes, not the code.

## Open

- Whether the hourly update holds; the schedule ([deploy.md](../deploy.md)) is cheap to move if it does not.
- How an Auctioneer export identifies a suffix. Answered: by the same bonus id ([ADR-008](008-export-uploads-and-records.md)).
