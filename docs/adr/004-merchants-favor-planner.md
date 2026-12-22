# ADR-004: Merchant's Favor: the facts file and the planning rule

Date: 2026-12-22. Status: accepted. Builds on [ADR-002](002-site-stack-and-access.md) and [ADR-003](003-blizzard-auction-feed.md).

## Context

Players earn Merchant's Favor by filling Waylaid Crates with materials and handing them in, and spend it mostly on recipes. Crates differ in favor, and what fills them differs a lot in price. The section works out what to buy at the auction house for the rewards someone picks.

How it works in the game:

- There are 30 crates. Each takes exactly one of 2 to 5 bundles, for example 40 Linen Cloth or 20 Light Leather. The bundle does not change the favor.
- Empty crates trade freely. A filled crate is a different item that binds, so the only way to a filled crate is an empty one plus a bundle.
- No source names a cap on favor or a daily limit on hand-ins.

## Decisions

### 1. The facts are a file in the repo, checked by hand

`packages/favor/src/data` holds one record per crate and per reward: what it is, what it costs, its sources, the day it was checked, and whether it is confirmed.

- Blizzard's API has no currency, vendor or recipe list for Forever, so it cannot supply the rewards or their costs.
- **Confirmed** means two or more independent sites agree; where one differs, the record's note says so. Anything else is **unconfirmed**, and the page and the MCP tools say so.
- To correct a number, edit the record and set `checked`. Tests check the file for consistency.
- The facts come from published guides, in our own words. Blizzard's item records were used once to check crate contents. No API response is stored in the file, so the 30-day rule of ADR-001 is not touched. What an item does comes from Blizzard at run time ([ADR-005](005-item-details.md)) and never goes into the file.

### 2. The simple plan within 10% is the recommended one

> Of all plans that cost at most 10% more than the cheapest, take the one with the fewest kinds of crate and different things to buy. Among equals, take the cheapest.

The one constant is `SIMPLE_EXTRA_PERCENT`. The page states the rule and the extra cost, and shows the cheapest plan too when it saves at least 1 gold.

Every kind of crate means another search, another material and another stack to sort. Counting those as parts and capping the extra cost keeps the trade-off visible. A price per part would have needed a value for a player's time that nobody can check.

### 3. The planner is exact

- A quantity is priced by walking up the listings, as a buyer would. Materials that two crates share are priced as one purchase.
- The cost of more crates of one kind only ever rises faster, so the curves are convex. A table over favor, combined with convex curves by divide and conquer, finds the true optimum in milliseconds, even for the 6,000-favor mount.
- Tests compare it with brute force on 1,600 random small cases, with and without shared materials.
- No two crates share a material today. When some do, the planner tries every split of the shared supply, which is exact but slow for large amounts. A data test fails when that day comes.

### 4. What a plan never hides

- An item nobody lists is never free: crates that depend on it are left out, by name.
- When the listings run out, the plan covers what can be reached and says how much that is. Only the 500 cheapest price levels of an item are read (ADR-003). When that cap is what ran out, the plan says so instead of claiming that too little is listed.
- Prices are asking prices with their age. Blizzard is named when the prices are Blizzard's.

### 5. A section that uses another section

`packages/favor` reads prices through `@wow/auctions` and has no tables. The page and the `favor_plan` tool call the same function. Site-wide code imports neither.

## Not included

- Silver from hand-ins: one source gives amounts, and they are small.
- The Performance Bonus perk, a chance of double favor: a plan should not count on luck.
- Making materials, such as smelting ore into bars.

## Open questions

- **Q-01: favor for Artisan crates.** Answered 2026-12-22: 20 for white and 40 for green. WoW Pilot carries a player report from 2026-11-12, and wow-professions and bald.gg give the same.
- **Q-02: a daily limit.** None is known, and the page says so. If one turns up, `LIMITS.cratesPerDay` makes plans say how many days they take.
