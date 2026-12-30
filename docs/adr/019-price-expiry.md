# ADR-019 Auction price expiry

2026-12-30 · OP1616, epic 1367, saga 1365

## Decision

Keep each new auction snapshot and its per-variant prices for 708 hours from fetch. This adds 12 hourly observations at a steady one fresh response per hour. It leaves 12 hours for the scheduled hourly purge to remove expired rows within the [30-day API limit](001-monorepo-and-market-data.md). A missed run reduces that margin. Live views hide expired rows even if cleanup is late.

Only newly fetched auction snapshots use the longer lifetime. Existing expiry timestamps stay fixed. A repeated response adds no observation and renews nothing. The database guards, item metadata lifetimes and separate permanent upload history stay in place. Price levels and item totals still describe only the newest snapshot.

## Bounds

The [hourly history](018-hourly-auction-history.md) fits within the 720-point web request at the scheduled cadence. The [daily calendar](017-daily-price-calendar.md) still shows 30 UTC dates, so an older partial date may appear only in hourly history. The MCP page limits and the 14-day usual-price window are unchanged.
