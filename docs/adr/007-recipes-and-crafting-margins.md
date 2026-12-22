# ADR-007: Recipes: where they come from, and how a margin is worked out

Date: 2026-12-22. Status: accepted. Builds on [ADR-001](001-monorepo-and-market-data.md), [ADR-003](003-blizzard-auction-feed.md) and [ADR-004](004-merchants-favor-planner.md). Tracker: OP1385. The planner it prepares for is [ADR-009](009-gold-planner.md); the page described here is now `/crafting/recipes`.

## Context

The Crafting section shows what a profession's recipes cost to make and what they sell for. A planner that ranks ways to make gold comes next and uses the same data and calculation. Blizzard's API has no recipe list for Forever; its records of recipe items name the result and the materials, but not the amount made, and trainer-taught recipes have no item at all. API data may also be kept for 30 days only (ADR-001).

## Decisions

### 1. Two free sources, kept as one file

`packages/crafting/src/data/recipes.json` holds every recipe of the 12 professions, one per line.

| What | From | Terms |
| --- | --- | --- |
| Result, amount, materials, tools, place, cooldown, recipe items and their skill | The game client's own tables for one Forever build, as CSV exports of [wago.tools](https://wago.tools/llms.txt) | No terms page. Its robots.txt and llms.txt invite CSV downloads and exclude the rest of the site. The tables are Blizzard's; the file keeps facts, not the tables |
| Where a recipe is learned, and at what skill when no recipe item says so | [AllTheThings](https://github.com/ATTWoWAddon/AllTheThings), its Forever database | MIT; the notice is in `ALLTHETHINGS-LICENSE` |
| Corrections | By hand, `checked.ts` | |

- Each row lists its sources. The file's head gives each source's build, date and version.
- Not used: ForeverDB's API (paid, needs an account), data under the GPL (ProfessionsForever, forever-db, QuestieDB: it would raise the question of licensing this repo under the GPL), and addons that reserve all rights. Some of them served as a check; nothing was copied.
- No database tables: the file is small, is reviewed in the pull request that changes it, and needs no deployment step.

### 2. The import is repeated for a new build and says what changed

`pnpm --filter @wow/crafting import-recipes` takes the newest build and AllTheThings commit (or `--build` and `--att`), rewrites the file, and prints new, gone and changed recipes and the coverage as Markdown for the pull request. It also names trainer skills to check by hand and vendor prices that no longer match. Downloads are cached per version and paced (`packages/game-data`). Run it after the item import ([ADR-011](011-item-names-from-the-game.md)), for the same build. It stops when a table lost a column it needs.

What goes in:

- Season of Discovery recipes that the client still carries are left out, and so is a recipe that uses up what it makes.
- A recipe nobody has found a way to learn yet is stored with an empty `learned` and not shown on the page (199 of 2,198, mostly raid patterns).
- An item without a record in the tables is left out with its recipe, unless AllTheThings knows how to learn it.
- Poisons are a rogue skill, not a profession, and are not included.

### 3. The skill a recipe needs

In this order: the skill its recipe item asks for; 1 when it comes with the profession; the correction by hand; AllTheThings. For some trainer recipes AllTheThings gives the skill at which the recipe turns yellow, which can be too high. Nine were corrected from trainer windows recorded in Forever. Where nothing settles it, the row says `skillUnsure` and the page says "or less".

### 4. Goods that vendors sell

`vendor-goods.ts` lists materials that vendors sell without a limit, checked by hand. Prices are the game's own. Goods in limited supply and holiday vendors are left out. Mister Graphed in Riverglades sells 14 rare materials at fixed prices, which caps what they can cost.

### 5. What a craft costs

`createCalculator` is a pure function: recipes, price levels and settings in, a priced craft out.

- The whole amount is priced by walking up the listings. A vendor's price caps every unit. No listing is counted twice within one craft.
- A material that can be made is bought or made, whichever is cheaper, all of it one way. When a recipe makes more than is needed, the whole craft is paid for. When the number varies, the fewest counts.
- Not used to make materials: recipes with a cooldown of 10 minutes or more, recipes of a specialization, and recipes nobody can learn yet. The page can also rule out other professions.
- A material that nobody lists, or too few, has no price. The craft then has no cost and no margin. It is never free.

### 6. What it sells for

- The lowest asking price, times what the craft makes (the average when it varies), less the auction house cut.
- **Fewer than 3 auctions is not a market** (`MIN_AUCTIONS`): the asking price is shown, but no margin. One absurd listing can therefore never look like a profit. Auctions are counted, not units, because one seller can list a stack.
- The page shows how many auctions there are, so a thin market is visible.
- An item that binds when picked up, and an enchant, cannot be sold, and the page says so.

### 7. The auction house cut is 5%, set once

`AUCTION_CUT_PERCENT` in `packages/auctions/src/fees.ts`.

- [FingerLakes1](https://www.fingerlakes1.com/2026/11/25/wow-forever-auction-house-what-selling-costs-and-where-to-check-prices/) and [PowerUpGaming](https://powerupgaming.co.uk/2026/11/24/wow-forever-auction-house-fees-deposits-and-price-checks/) give 5% for a faction house and 15% for Blackwater in Forever, and Forever addons calculate with 5%. Blizzard has not published it.
- The deposit is paid up front and comes back when the item sells (its minimum is 1 copper since 2026-11-17), so it is not part of a margin. It is lost when an item does not sell.

## Accuracy, 2026-12-22

- 106 recipes in nine professions against WoW-Professions' Forever guides: every material and amount agrees.
- 2,110 recipes against Blizzard's API data as another project recorded it in October: 2,109 agree. White Wedding Dress takes 1 Bleach in the tables and none in that data.
- 314 Merchant's Favor recipes against the facts of ADR-004: skill and profession agree. The 315th, Disorienting Smog Potion, is not in the game's tables any more.
- 270 trainer skills that AllTheThings gives below the yellow skill, against trainer windows recorded in Forever: all agree.

## Consequences

- Blizzard changes some values on its servers without a new build. Those hotfixes are not in the exports, so a recipe can be out of date until the next build.
- The page uses the site's item cards (ADR-005). The feed looks up what it shows, listed or not, after the favor items: about 3,300 more lookups every four weeks, which is one to two hourly runs.
- A margin says what the listings ask now. It does not say that anyone buys.

## Open questions

- **Q-01: the cut.** Compare one sale's mail with its price to confirm 5%.
- **Q-02: skills marked `skillUnsure`.** A trainer's window settles each of them.
