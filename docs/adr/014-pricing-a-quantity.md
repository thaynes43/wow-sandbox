# ADR-014: What a number of units costs

Date: 2026-12-23. Status: accepted. Builds on [ADR-003](003-blizzard-auction-feed.md) and [ADR-008](008-export-uploads-and-records.md). Tracker: OP1445, from GitHub issue 21.

## Context

"What do 400 Dreamfoil cost right now, and how much is there at each price?" Crafting and the favor planner worked that out for their own lists, but no tool answered it.

## Can part of a stack be bought?

Yes, for goods that stack. Forever has the modern auction house:

- Blizzard's API lists stackable goods as commodities, with a price per unit (ADR-003). [WoWFah](https://wowfah.com/guides/wow-forever-commodities-and-items) (2026-11-16): a buyer types how many they want, the game takes them from the cheapest listings up, and a stack can sell in parts; their own posting of 193 did. [Hearthproof](https://hearthproof.com/economy/auction-house/) saw the same in the beta.
- Everything else, such as gear, recipes and bags, is one per auction and sells whole. Three of them are three purchases. Blizzard's data has never had more than one in such an auction.

So walking up the price levels unit by unit is right for both, and only the last price is used in part.

## Decisions

1. **One way to price a purchase:** `costOfBuying` over `getLatestPriceLevels`. `packages/auctions/src/quote.ts` puts a list through it for the tool `auctions_price_quantity`. The answer names the market, the source and the time of the data.
2. **A list in one call.** At most 20 items, by id or by whole name, so an agent does not search for each first. The same thing twice is one purchase; priced apart, both would count the cheapest units.
3. **Variants are never added up and never picked for the asker.** When an item is listed with several suffixes and none is named, the answer is the variants with their lowest price and no cost.
4. **Too few listed is an answer:** how many there are, what all of them cost and how many lack. The total of the list says when it is not complete.
5. **The list of prices is cut, the cost is not.** 10 prices per item unless asked for up to 50, and what is left out is summed up. Only the 500 cheapest levels of a variant are read (ADR-003). An answer at that limit says that more may be listed.

## Consequences

- An answer is about 1 KB per item and at most about 85 KB.
- It is what was listed at the time of the data. Blizzard's is up to an hour or so old.
