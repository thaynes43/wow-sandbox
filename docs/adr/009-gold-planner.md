# ADR-009: Making gold with one's own trade skills: the ranking, what can be farmed, and saved professions

Date: 2026-12-22. Status: accepted. Builds on [ADR-007](007-recipes-and-crafting-margins.md), [ADR-006](006-auction-browser.md) and [ADR-002](002-site-stack-and-access.md). Tracker: OP1389.

## Context

The owner asked for this first: say what trade skills you have, and get told how to make gold with them, by farming all the materials, farming some, or buying everything and crafting. ADR-007 prices any craft. This record covers which crafts to recommend, what counts as farmable, and whose professions they are for.

## Decisions

### 1. It is the front of the Crafting section

`/crafting` shows the recommendations. The list of a profession's recipes moved to `/crafting/recipes`; old links redirect. Both answer "what do I do with my trade skill", share the data and the row design, and a phone has no room for another section in the header.

### 2. One number ranks everything: what crafting adds

> The sale after the cut, less what you pay, less what your own materials would have sold for.

- Farmed materials are not free: they could be sold. For someone who buys everything the last part is zero, so one rule serves all three ways.
- The page also shows the gain itself, the sale less what is paid, because that is the money in hand.
- There is one calculation, `createCalculator`. It learned that materials can be gathered. It gets each material the way that gives up least, counting money paid and sales missed.
- Farmed materials are worth what that many cost at the auction house now, less the cut. At the lowest price alone, one absurdly cheap listing made them look worthless and crafting look good: on 2026-12-22 a single listing put Runecloth at 1 silver for an hour, against 5 before and after.

### 3. What is left out, so that luck never tops the list

A craft is left out, not ranked low, when any of these holds:

| Rule | Why |
| --- | --- |
| Fewer than 20 auctions of the result (`DEEP_MARKET_AUCTIONS`) | One or two sellers set the price of a thin market. Auctions are counted, not units: one seller can list a stack of 5,000 |
| Fewer than 4 listed for each one you would sell (`LISTED_PER_SOLD`) | 20 more of something with 30 listed pushes the price down |
| Crafting adds under 10% of what goes in (`MIN_ADDS_PERCENT`) | From one hour to the next, one item in ten moved its lowest price by 12% or more |
| No price for the result, a material, or a farmed material to compare with | A missing price is never free (ADR-007) |

- **A spike counts at the usual price.** When the cheap listings are gone, the next one may ask ten times as much. A sale therefore counts at the lower of the lowest price now and the usual price, which the whole site shares ([ADR-010](010-deals-and-watchlist.md), decision 1). It is computed when read and never stored. *Changed 2026-12-22 by ADR-010: it was the last seven days, from one source, however few auctions stood behind a price.*
- A recipe with a cooldown counts once, whatever the batch.
- Within the list the order is what crafting adds for the chosen batch (1, 5 or 20), not a percentage. Doubling two copper helps nobody.

Checked on live prices on 2026-12-22 with characters of skill 300. Sorted by plain margin, the first ten crafts had 3 to 6 auctions each. By this rule none can have fewer than 20.

### 4. Three ways that do not overlap

- **Farm everything:** every material is gathered or made from gathered ones; only vendors are paid.
- **Farm some, buy the rest:** something is gathered and something is bought from other players. Vendor goods do not count as bought, so nothing shows up under both.
- **Buy everything.**
- The player can say what they do not go out for. Materials then get bought, or the craft drops out.
- Farmable materials that no recommended craft of theirs uses are listed as **better sold as they are**. That is often the best advice.

### 5. What can be farmed comes from AllTheThings

The import of ADR-007 now also reads, from the same files and commit (MIT), what each gathering profession yields, what every node holds and from which skill, and what drops where. It writes one line per material and way into `recipes.json` and reports changes.

Of the 494 materials of recipes someone can learn:

| | Materials |
| --- | --- |
| Someone can go out and collect them | 202 |
| Only as a rare find, in dungeons, or part of the year | 75 |
| Made, or sold by vendors | 198 |
| Nobody knows (Coarse Gorilla Hair, Ironfeather, …) | 19 |

- **Only the first row counts as farmable.** A rare find is what AllTheThings calls rare, or a green or better item that turns up beside the ordinary yield: gems, hides, Black Lotus, Truesilver, shards. It is bought instead. An unknown origin is never called farmable.
- By source: 99 loot, 29 herbs, 25 skins, 23 fish, 15 from disenchanting green gear, 12 ore and stone. Some have two.
- **Skill** is known for herbs and ore, the lowest of any node that holds the item. All 17 skills that WoW-Professions' Forever guides for Herbalism and Mining state agree. For skins and fish no source gives it per material, so any skill passes and the tools say "not known". Disenchanting needs no skill ([WoW-Professions](https://www.wow-professions.com/forever/disenchanting-guide)).
- How long gathering takes is not known, and the page says so. Nothing is ranked by time.

### 6. Which recipes someone has

- A recipe that every trainer teaches, or that comes with the profession, is assumed at the right skill.
- Any other recipe (drop, vendor, quest, favor, event, or a specialization's) is assumed missing. It stands in a list of its own with where to get it, its auction house price, its favor, and after how many crafts it has paid for itself. One press says "I have this recipe".
- Materials are only made with recipes the person has.

### 7. Saved professions

- Schema `crafting`, migration 0009: `professions` and `known_recipes`, one set per person. Deleting the user deletes both.
- Two primary professions plus Cooking, First Aid and Fishing, skill up to 300 ([allthings.how](https://allthings.how/wow-forever-professions/), [Warcraft Tavern](https://www.warcrafttavern.com/forever/guides/professions/)).
- **They belong to the signed-in person.** Every function takes the user's id, which callers take from the session or the agent's token. No page, form or tool accepts another person. Tests cover the functions, the forms and the tools.
- The URL carries the way, the batch and what is not gathered, never the professions.

### 8. Agents

- `crafting_recommend` gives the same ranking. It uses the saved professions, or others passed as arguments.
- `crafting_get_my_professions` reads the caller's own. `crafting_set_my_professions` saves them and needs the site-wide scope `personal` ([ADR-010](010-deals-and-watchlist.md), decision 8), with its own line on the consent screen. Like `upload` ([ADR-008](008-export-uploads-and-records.md)) it is never a default, and a connection without it is told what to do. *Changed 2026-12-22 by ADR-010: it was a scope of its own, `professions`.*

## Left out: how fast things sell

Hourly snapshots show listings disappearing, but not honestly enough yet.

- A snapshot holds totals per item, not auctions, so new listings hide the ones that went. In one hour, of the 320 crafted goods with 60 or more auctions, 156 had fewer units than before and 160 had more.
- Sold, cancelled and expired look the same.
- There were three snapshots when this was built.

A better signal is within reach: the feed could count which auctions of the last snapshot are gone although their time left cannot have run out. That leaves sold and cancelled. Until then the page shows how many are listed and claims nothing more.

## Consequences

- Nothing here says that anyone buys. An item with 300 listed may simply be one that nobody wants.
- For someone who could also buy the materials, farming them adds about as much as buying does, plus the cut they would have paid. That follows from counting farmed materials at their price, and it is true.
- The recommendations take 100 to 260 ms on live data, for all three ways together.

## Open questions

- **Q-01: 20, 4 and 10%.** Look again after a week of daily changes.
- **Q-02: several characters.** One set per person. Someone with alts changes it, or has an agent pass other professions.
- **Q-03: skill for skins and fish.** Skinning goes by the creature's level, but no Forever source says which leather comes at which level.
