# ADR-010: Deals, the usual price behind them, and a private watchlist

Date: 2026-12-22. Status: accepted. Builds on [ADR-003](003-blizzard-auction-feed.md), [ADR-006](006-auction-browser.md) and [ADR-008](008-export-uploads-and-records.md). Changes the usual price of [ADR-009](009-gold-planner.md). Tracker: OP1395.

## Context

The owner asked for a heads up when something is a steal, knowing that "some historical data would obviously be needed before we'd know things were a good deal". The feed began on 2026-12-22 at 20:39 UTC, so the page has to be useful before there is history and honest about how much there is.

## Decisions

### 1. One usual price for the whole site

> The median, over the last two weeks, of what the cheapest listing asked each day.

It lives in `packages/auctions/src/usual-prices.ts`. Deals, the item page, the tools and the gold planner all read this one.

- **The cheapest listing, not the median.** It is what a buyer pays and what a seller has to undercut. An item that someone always lists far below its median has a low usual price, so it is not a bargain every day.
- **One vote per day.** A day is 24 hours back from the newest prices. The query takes the median of the eligible observations within each day, then the median over days, so more hourly snapshots do not give a day more votes. [ADR-018](018-hourly-auction-history.md) keeps all fresh observations for 29 days; this calculation stays the same and stores no extra summary.
- **Five auctions behind each price**, the rule of ADR-006. On 2026-12-22, 23,000 of 25,000 variants with a random suffix had fewer: their "price" is one seller's wish.
- **The newest prices never count**, because they are what gets judged.
- **Each variant on its own.** The suffix decides the worth. A variant without enough history has no usual price and borrows none.
- **Two weeks.** One seller holding a price up for several days does not move it, and it still follows a young market. A month would lag two weeks behind.
- **Complete uploaded scans fill days** the feed did not see. They saw the same auction house. Sample data and partial scans never count.

ADR-009 had its own version for the planner: seven days, plain items only, one source, any number of auctions, the newest prices included, no count of days. Deals cannot be built on that, and two usual prices would contradict each other, so the planner moved to this one. For a craft it matters little, because the planner only recommends results with 20 auctions or more.

### 2. The deal rule

> A deal is one or two auctions that ask at most 60% of what the item is worth, where worth is the lowest of its usual price, its latest day's price, and what the listings left behind would ask.

`packages/auctions/src/deals/rule.ts` is one pure function; nothing else decides. What it does about the ways a flag can be wrong:

| Case | What happens |
| --- | --- |
| A falling market | The latest day's price and the listings left behind are low as well, so worth falls with them. Three auctions as cheap as that are the new price, not a bargain (see "Checked"), and so is any low price that most sellers ask |
| Few auctions, or one seller resetting the price | Days with fewer than five auctions do not count, and the median ignores a few odd days |
| An item always listed far below its median | The usual price is the usual lowest |
| One absurd listing | A dear one changes nothing. A cheap one is part of the lot. One in between cannot hide a deal: the second price above the lot counts |
| 80% off is three copper | The whole lot has to gain 50 silver after the 5% cut |
| Vendors sell it | Worth is capped by the vendor's price, from the crafting section's list. `apps/jobs` passes it in |
| Nobody buys it | A listing that was there for most of the last day has become the latest day's price, so it stops being a deal |

**Seven days before a usual price flags anything.** An auction lasts two days at most (ADR-008), so one seller's batch reaches at most three of the daily prices and can never be the middle one of seven. A week also has its weekend. The first such flags can come on 2026-12-28.

### 3. Two kinds need no history

- **Below what a vendor pays.** A certain gain, so the lot only has to gain one silver, and there is no cut. The price has to be 5% below the vendor's: sellers list at one copper under it all the time. The vendor price of the item counts for its variants too, since the bonus id is a suffix.
- **Below the other listings.** For items without seven days: one or two auctions, at half or less of what the next listing asks, and the next four different prices lie within half again of each other. Forty listings at one price are most likely one seller's and count as one. What history there is can only lower the worth. The page says that this kind has no history behind it.

### 4. What a deal shows

How many there are, what all of them cost, what they would leave if sold at their worth after the 5% cut, and what the worth rests on: "Usually 1g over 9 days", "Others ask 10g or more · no price history yet", "A vendor pays 4s". They are asking prices. Nothing says that anyone buys.

**A limit per unit holds for every unit** *(added 2026-12-23, OP1444; until then only the cheapest unit was checked).* A lot can have two prices. With "at most 1g 50s each", a lot of one at 1g and one at 2g is left out, on the page ("Price each") and in the tool. It is not cut down to the cheap one, because its worth and gain are worked out for the whole lot. The orders by price go by the lowest price in the lot, which is the one a row shows first.

### 5. Deals are worked out once, by the feed

- After each snapshot, in a transaction of its own (`buildDeals`). If it fails, the prices stay, the run exits non-zero, and deals show again with the next snapshot.
- `auctions.api_deals` holds the newest snapshot's deals and is Blizzard's data. **A deal expires with the oldest price it was worked out from**, not with its own snapshot, so nothing outlives the 30 days of ADR-001.
- The page shares the browser's form, filters, paging and query. The browser and the item pages mark items that are deals.

### 6. The watchlist is private

- `auctions.watches`: a person, a market, an item, one variant or any, and a target price or none. Without a target it means "when it is a deal". At most 200 per person.
- Every function takes the user's id, which callers get from the session or the agent's token. Nothing in a form or a tool can name another person. Tests cover the functions, the forms and the tools.

### 7. The heads up, and never twice for the same listing

- The header shows a star with how many watched items qualify now, filled while some are new to the person. It asks again when they move on, return to the tab, and every ten minutes. The watchlist shows those first. The star is declared by the section in `app/sections.ts` and gets its count from the section's own route, so the site-wide layout knows nothing about auctions.
- The feed stores no auction ids, so "the same listing" follows from what is certain: an auction keeps its price and lasts two days at most. After someone has been shown a price, that price or a higher one stays quiet for two days of Blizzard's time. A cheaper one is new, and so is anything later.
- The cost: another seller's listing at the same or a higher price within those two days counts but is not called new. *Since ADR-012 only while the first one is still there.*
- What was shown is remembered in `auctions.api_watch_seen`. It holds Blizzard's prices, so it expires like them.
- Opening the page marks it as seen, once the list is on screen. An agent says so with `auctions_mark_watchlist_seen` after telling its user.
- **Seen means named** *(2026-12-23, OP1444).* Whoever says "seen" passes back what they named: the watch, the snapshot, and each variant with its price. `markWatchesSeen` never looks up what qualifies now, so a watch added or a target raised in between stays new. It checks that the watch is the person's own and that the snapshot really held that price.
- Where several variants of a watched item qualify, the page and the tool name each, new ones first, ten at most. The rest is counted, stays new and gets its turn. Before, only the best one was shown and all were marked.
- What was shown may be said late: a page left open, an agent that waited for its user. It then counts for the hour it was shown in. It does not replace newer memory, and a listing that has gone since is not remembered, so that the next one is still news here and on the phone (ADR-012).

### 8. Agents

- `auctions_find_deals` and `auctions_get_watchlist` read. `auctions_watch_item`, `auctions_unwatch_item` and `auctions_mark_watchlist_seen` change the watchlist.
- **An agent marks by key** *(2026-12-23, OP1444).* Every watch that qualifies comes with a `seenKey`, the watch, snapshot, variants and prices written as one short text. The agent passes back the keys of what it told its user, at most 200. It used to pass the time of the data, which cannot say what was shown. A key and not one value for the whole answer, because an agent often tells its user of three out of ten. A key that got changed on the way is refused, which costs a repeat and hides nothing. An agent connected before that sends only a time is told what to call instead, and nothing is marked: guessing what it showed would bring the fault back.
- **One scope for a person's own settings: `personal`** (coordinator's ruling, 2026-12-22). It covers the watchlist and the professions of ADR-009, and whatever a later tool keeps for one person. With a scope per tool, people would have to connect their agents again for each. `upload` stays apart, because it changes data everyone sees.
- Reading one's own watchlist, professions and uploads needs only `read`, and its line on the consent screen says so.
- **The scope `professions` is gone.** It was live for a few hours, and no agent had connected by then. A token that has it keeps reading. When it tries to change something, it is told to connect again, like any other without `personal`.

## Checked on real prices, 2026-12-22

28,640 variants, four hourly snapshots, the last from 23:16 UTC.

- **11 deals now**, 10 below the other listings and one below the vendor's price: such as one Recipe: Mighty Rage Potion at 1g 1s where the 18 others ask 2g 85s or more. Those ten gain 57 silver to 2 gold 9 silver. The live data did not hold auctions per price yet, so a stack counted as one auction. A vendor deal gains a few silver: sellers know the vendor price and list one copper under it.
- **Why two auctions at most.** The rule first allowed three, and any number against the usual price. Its best finds at 22:16 were three Snowmaster 9000 at 3g against 15g and three Pattern: Fine Leather Pants at 1g against 10g. An hour later there were five and ten at that price: the market was falling, and these were its first sellers. All 33 lots it had found, with the two hours before standing in for a week, looked like this an hour later:

| Units in the lot | Lots | All gone | Fewer | As many | More |
| --- | --- | --- | --- | --- | --- |
| 1 or 2 | 19 | 14 | 1 | 1 | 3 |
| 3 or more | 14 | 1 | 1 | 0 | 12 |

- Gone means bought, cancelled or run out; the data cannot tell. It is one hour of one evening, and the limit was chosen on these same lots, so it still has to prove itself.
- **Earlier versions were wrong** in other ways, which is where the rules on agreeing prices and on 5% below the vendor come from: they took the gap between normal and absurd prices for a bargain, forty listings of one seller at 50g for a price, and 28 listings one copper under the vendor's price for a deal.
- **The gold planner** counts 2,430 of its 2,436 candidates at the same price as before the change of the usual price.
- The usual-price rule has not met real history yet.

## Measured

In a dev pod, made-up data of real size (27,900 variants, 50 snapshots, 1.4 million price rows): finding the deals takes about 0.25 s per feed run and adds under 10 MiB to the process, the query behind a page of deals 4 to 7 ms, the auction browser's 20 to 22 ms, the header's count 1 to 2 ms and the watchlist 5 to 6 ms with 200 watches, the usual prices of 500 items 25 ms.

## Messages to a phone

*Built on 2026-12-23: [ADR-012](012-alerts.md). What follows was the plan.*

Web Push needs no account and no paid service, and nothing in the cluster blocks the site from reaching the push services. It needs:

- a key pair of our own (VAPID), with the private half as a new secret for the role that sends;
- a service worker, a web app manifest and a table of subscriptions;
- a sender after `buildDeals`, which can use the same "never twice" rule with a memory of its own, and which has to check that the person still has access;
- on an iPhone, the site added to the Home Screen first. [Only then may it ask for permission](https://webkit.org/blog/13878/web-push-for-web-apps-on-ios-and-ipados/), after a tap. It cannot be tested without a real phone.

It should be the next step, once the usual-price deals have run for a week and hold up. A wrong flag on a page costs a glance; on a phone it costs trust. Until then an agent that runs on a schedule can read the watchlist, tell its user, and mark it seen.

## Open questions

- **Q-01: 60%, two auctions, 50 silver, seven days and two weeks.** Look again at the first real usual-price deals, from 2026-12-28.
- **Q-02: does anything sell?** The feed cannot tell sold from cancelled (ADR-009). A deal in something nobody wants still shows for up to half a day.
- **Q-03: one big stack.** A stack is one auction, so a stack of 20 can be a deal. Both such stacks seen so far were followed by many more at that price within the hour. If that goes on, goods that stack need a stricter rule.
- **Q-04: one seller, several prices.** Blizzard names no sellers, so four prices close together may still be one person's.
