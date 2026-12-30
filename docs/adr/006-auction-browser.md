# ADR-006: Browsing the auction house: what ranks an item, and what "since yesterday" means

Date: 2026-12-22. Status: accepted. Builds on [ADR-003](003-blizzard-auction-feed.md). Tracker: OP1384.

## Context

Blizzard's data lists about 7,450 items in 27,500 variants. The page showed the 200 most-listed variants. It should be something to open before going to the auction house: every item, sorted and filtered, with what changed since yesterday.

The live data is noisy. On 2026-12-22 one item was listed once at 100,000 gold. The biggest gaps between lowest and median came from a few huge stacks at silly prices: the median is over units, so one stack can set it. The lowest price is one listing by definition.

## Decisions

### 1. One ranking rule

> An item is ranked by its **third-cheapest auction**, and needs **five auctions** to be ranked.

- It counts auctions, not units, so neither one odd listing nor one huge stack can move an item. Third of five holds against two odd listings on either side.
- **Change** compares the third-cheapest auction with the third-cheapest a day earlier.
- **Below median** compares it with the middle auction.
- In a price order (lowest, median), items with fewer than five auctions come after the rest, in both directions. The page marks where they start.
- The real lowest and median still show as they are.
- The numbers are set once, in `packages/auctions/src/browse/ranking.ts`. The feed stores both prices per variant (`third_unit_buyout`, `middle_unit_buyout`), empty below five auctions, so their history builds up with the snapshots.
- What it does not catch: one seller posting three or more silly listings of the same item (Blizzard names no sellers), and an item with five to nine auctions at two very different prices, whose third can flip between them.

Checked on one real hour (2026-12-22, 21:16 to 22:16 UTC, 6,076 ranked variants):

- By plain lowest price, 43 of the 50 biggest drops had fewer than five auctions. By this rule none can, and only one item is in both lists.
- Of the rule's 50, 36 had ten auctions or more, and 8 were worth less than a silver.
- The median was tried and is worse: it jumps when the balance between two price groups tips, while nothing a buyer would pay has changed.

### 2. An item is one row

- 1,609 items have variants, up to 32 each. The list shows each item once with its number of variants. Lowest, median, auctions and quantity cover all of them.
- Variants differ too much in worth to rank as one, and which of them are listed changes daily. So change and gap are those of the item's **most listed variant**, compared with itself. The row links to that variant.

### 3. "Since yesterday" is the snapshot nearest to 24 hours earlier

- Measured in Blizzard's own data times, from the same auction house, at least 12 and at most 36 hours earlier: nearer to one day than to none or two. Otherwise there is no comparison, and the change column, order and filter are not offered.
- Pages and tools show the real number of hours ("Change, 21 h").
- The snapshot is chosen when the new one is written, and stored with it (`compared_snapshot_id`).
- **Comparison snapshots survive later feeds.** Originally this changed ADR-003 decision 6 to protect the comparison snapshot from daily thinning. [ADR-018](018-hourly-auction-history.md) removes thinning and keeps every fresh snapshot until its expiry. A test runs four days of hourly snapshots and checks the comparison every hour and that every snapshot remains.
- Snapshots from before this change have no ranking prices and are never compared with. Change therefore first appears 12 hours after the release, as "12 h", and grows to 24.

### 4. The first view is what dropped most since yesterday

It is what someone can act on at the auction house, and it is different every day. Until there is a comparison, the first view is the most listed items.

### 5. One table of item totals, rebuilt with each snapshot

- `auctions.api_item_totals` holds one row per item of a market's newest snapshot. The database function `build_api_item_totals` fills it in the feed's own transaction, so a reader sees the old list or the new one.
- It is API data: it expires with its snapshot, goes with it, and is read through `live_api_item_totals`.
- Change is not stored in it. The query reads the older price from the older snapshot, so nothing outlives the 30 days of the data it came from.
- Names, qualities and categories are joined when the list is read, because they arrive after the snapshot.
- `browseAuctions` is the one query behind the page and the `auctions_browse` tool. A new column to sort or filter by goes there.

### 6. Categories are Blizzard's item classes

- Class and subclass come from the item details of [ADR-005](005-item-details.md), in the order of the in-game auction house. Blizzard names one-handed and two-handed weapons the same, so we add the hands.
- About four in ten listed items have no record at Blizzard. Their category comes from the game's own tables ([ADR-011](011-item-names-from-the-game.md)). An item in neither is in every list, and "No category" lists such items alone. When a filter needs a fact an item lacks, the page says how many items it left out.
- Without any details the category and level filters are not shown.

### 7. The view is the URL

Search, filters, order and page are query parameters. The form works without script. Anything malformed is ignored.

## Measured

On 2026-12-22 in a dev pod, with made-up data of real size (27,900 variants, 81,000 price levels, 50 snapshots, 1.4 million price rows):

| What | Time |
| --- | --- |
| The list query, any order or filter | 11 to 25 ms |
| `/auctions`, production build, whole request | 29 to 39 ms median, 62 ms slowest of 80 |
| `/auctions/items/<id>` | 11 to 13 ms median |
| Building the totals, per feed run | about 0.12 s, in the database |

## Open

- Whether three and five are the right numbers after a week of real day-to-day changes. Asking for ten auctions would remove the flips above and rank about 1,700 fewer items.
- Uploaded scans have their own list (`src=scan`), without filters or change. They stay out of the comparison, partial ones above all ([ADR-008](008-export-uploads-and-records.md)).
