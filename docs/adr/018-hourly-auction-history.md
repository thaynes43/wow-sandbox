# ADR-018: Keep every fresh hourly auction observation

Date: 2026-12-30. Status: accepted. Changes retention in [ADR-003](003-blizzard-auction-feed.md) and its comparison exception in [ADR-006](006-auction-browser.md). Preserves [ADR-001](001-monorepo-and-market-data.md) and the usual-price calculation of [ADR-010](010-deals-and-watchlist.md). Tracker: OP1609, epic 1367, saga 1365.

[ADR-019](019-price-expiry.md) supersedes the 29-day expiry and associated point counts below for new observations.

## Context

The owner wants hourly price points for every item, around the clock. The feed already requests each configured market hourly and writes each fresh response's per-variant asking prices. Daily thinning removes most observations after their first day, and the item page's default 200-point query would omit older hourly observations even if retained.

Blizzard API data still has the maximum 30-day lifetime of ADR-001. Keeping hourly observations does not authorize permanent API history or reconstruction of observations already deleted.

## Decisions

1. **Keep every accepted fresh snapshot until its existing expiry.** Remove daily thinning. A snapshot and its per-variant prices continue to expire 29 days after fetch; the live views, database guards and purge are unchanged. API data remains separate from permanent uploaded history.
2. **Record observations, not invented hours.** The hourly schedule and conditional requests stay the same. Both endpoints returning 304 writes nothing. Rejected or failed fetches write nothing. An item variant absent from a response has no point for that response. There is no backfill or copying the last price into a missing hour.
3. **Keep item charts bounded across the retained window.** The item page explicitly requests at most 720 Blizzard points, enough for 29 days of hourly observations (696), with a small margin. The query maximum becomes 720 and its default remains 200. Results keep the newest points in chronological order and report truncation. The page names omitted older points when truncated and labels its values table's newest 30 points when that table is shorter than the chart. Prices remain per variant and source.
4. **Keep MCP limits.** `auctions_get_item_history` still defaults to 60 points and permits at most 200. Its description explains fresh observations, gaps and the meaning of `truncated`; the range is only over the returned points.
5. **Keep existing price calculations and current-only detail.** The usual price still takes one vote per day over 14 days, computing the day's median from eligible observations. Retaining more observations can change that median; it does not change the algorithm. Deals, comparisons, alerts, latest-only price levels and item totals keep their existing behavior and expiry.

## Consequences

- History grows from about 50 snapshots per market to about 696 at one fresh update an hour. At the original estimate of 26,000 price rows per snapshot this is roughly 18 million rows per market. ADR-003's earlier estimate was about 3 GB for one market over 30 days; it is an estimate, not measured capacity evidence. There is no storage or deployment change in this decision.
- Item history uses the existing `(market_id, item_id, suffix_id, fetched_at DESC)` index and returns no more than 720 points. Whole-market usual-price queries process up to about 336 hourly snapshots in their 14-day window instead of roughly 37 under thinning. Sorting and aggregating their eligible price rows may cost substantially more. Actual database size and usual-price runtime at a full retained window have not been measured here; any required optimization is separate work and must preserve the same calculation and API expiry.
- The first full hourly window accumulates after deployment. Existing gaps and earlier thinning remain visible.

## Evidence

Source and focused tests are updated to cover retaining older observations through fresh and unchanged feed runs, purging expired snapshots and their prices, four days of hourly comparisons without deletions, and a full 696-point history with bounded truncation and a range over only the returned points. Test execution, installation and owner acceptance are recorded separately in OP1609; this document does not claim they have happened.
