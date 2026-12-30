# ADR-017 Daily asking prices by item

Date 2026-12-30. OP1608 under OP1367. Builds on [ADR-001](001-monorepo-and-market-data.md), [ADR-003](003-blizzard-auction-feed.md) and [ADR-008](008-export-uploads-and-records.md).

## What a day means

On the item page, a cell represents the last observation of the selected variant in this market on one UTC date. The person can choose that observation's lowest or median buyout per unit. The last observation of today can change as more data arrives. This is a daily view of asking prices. It says nothing about completed sales.

Use the source's own time. A missing date stays blank. An observed item with bids only has no buyout. Its listed units still appear in the supply chart. Never carry a price across a gap or join non-adjacent daily prices with a line.

## Sources and bounds

The two sources have separate switches, scales and calculations. One bounded query selects one row per source and UTC date before applying the result cap.

- Blizzard covers today and the preceding 29 dates, subject to the live views and the existing earlier expiry. The calendar reads on demand and stores nothing.
- Scans cover today and the preceding 364 dates. Only complete uploads count. Development samples are labelled and kept apart. A partial upload never supplies history.
- The calendar does not change the usual price, deals, records, alerts or the existing snapshot charts.

## Reading the chart

Weeks run left to right from Monday. The scale runs from the lowest observed daily value in blue to the highest in red. Equal prices share one middle colour. A different swatch marks a missing price. Exact values, quantities and auction counts are available by pointer, touch or keyboard.

The seven-day change compares the latest priced date with exactly seven calendar days earlier. Either price missing leaves the comparison unavailable. The chart shows the observed span with padding for short series. Units listed are stock at each observation, never added up across dates.
