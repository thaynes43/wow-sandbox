# ADR-011: Every item gets a name: which source wins, and where the lists live

Date: 2026-12-22. Status: accepted. Builds on [ADR-003](003-blizzard-auction-feed.md), [ADR-005](005-item-details.md) and [ADR-007](007-recipes-and-crafting-margins.md). Tracker: OP1396.

## Context

Four in ten listed items have no record in Blizzard's API. The site showed them as "Item 12345", without a category, so filters and search missed them. Random suffixes showed as "Bonus 12718".

What the sources hold, checked on 2026-12-22 against game build 1.60.1.71542:

- **The game's item table and Blizzard's API know the same items.** All 2,907 listed items with a record are in the table. Of 817 without one, 816 are not. The game client gets these items from the server only, and older builds do not have them either.
- **The game's tables do have category and slot for every item**, in a second table, and every suffix name.
- **AllTheThings** has a list of Forever's items that its authors export from the running game. It names 2,621 of the 3,096 listed items the game's tables do not.

## Decisions

### 1. One order, in one place

> Each fact about an item comes from the first of these that has it: a name we own from uploads, Blizzard's record while it is live, the game's tables, AllTheThings.

- It covers name, quality, category, slot, item level and required level. `packages/auctions/src/item-facts.ts` holds it as SQL fragments, and every query that names items uses them: the browser and its categories, item pages, search, scans, the planner's names and the MCP tools.
- Blizzard's record wins over the tables because it is live. The tables describe one build, and Blizzard changes items on its servers in between.
- An item nobody can name stays "Item 12345", with its category.
- `named_by` says who names an item. The card and the MCP tools show it.
- **Suffix names** come from the game's table, else from uploads.
- It is a fragment and not a database function. Postgres cannot merge a function made of outer joins into the query around it, so it ran once per item and made the browser's first page twice as slow (78 ms against 35 ms).

### 2. The lists are files that the migrate role loads

`packages/db/reference/<schema>.<table>.tsv`, one row per line, with the source, build and date at the top.

- **A file, because it is reviewed.** The next import shows each changed item as a changed line.
- **A table, because lists are searched, filtered and sorted in the database.** 32,080 items (1.5 MB) would otherwise sit in the memory of every process. No page or tool imports the file, so it cannot reach the browser bundle.
- The `migrate` role compares each file's hash with the one it loaded last. A changed file replaces its table's rows in one transaction. Loading all three takes 0.4 s and 118 MiB; without a change it costs a few milliseconds.
- The tables hold no Blizzard API data, so the 30-day rule does not apply to them. They are apart from the `api_*` tables, and nothing else writes to them.
- Any section can add a reference file for a table in its schema.

| Table | Rows | From |
| --- | --- | --- |
| `auctions.game_items` | 32,080: 19,470 named by the game, 4,709 by AllTheThings, 7,901 with only a category | Category and slot: the game. Name, quality and levels: `named_by` |
| `auctions.game_item_categories` | 100 | The game |
| `auctions.game_suffixes` | 344 | The game |

AllTheThings is MIT; its notice is in `packages/db/reference/ALLTHETHINGS-LICENSE`.

### 3. The import is repeated for a new build

`pnpm --filter @wow/game-data import-items` rewrites the three files for the newest build (or `--build` and `--att`) and prints what is new, gone and changed. Then run `pnpm --filter @wow/crafting import-recipes`, which names its items from the same sources. Tests fail when the two, or the favor facts, call an item something else.

Where AllTheThings and the game's tables disagree, the tables win, and the import lists the cases.

### 4. The card shows what is known

Without a Blizzard record, the item card has the name, quality, slot, type, levels and, for things that are not worn, the category. It says that the rest is not known, or not here yet, and where the facts are from. It never guesses stats or effects.

### 5. Search leaves out what no player meets

The game's list holds thousands of items for monsters and tests. Search offers an item from it only when the site has met it: listed once, or looked up for a section. Its id finds any item.

## Accuracy, 2026-12-22

- **Against Blizzard's live records:** all 4,195 agree in name, quality, class, subclass, slot, item level and required level.
- **AllTheThings against the game's tables,** 19,378 items in both: 7 names, 12 qualities, 317 item levels and 123 required levels differ. For the items it alone names, its class, subclass and slot always match the game's.

## Measured on US Normal Alliance, 2026-12-22

7,460 listed items, 270,099 auctions.

| Without | Before | After |
| --- | --- | --- |
| A name, that day | 4,553 items (61%) | 475 items (6.4%), 1.9% of auctions |
| A name, once the feed has looked every item up | 3,096 items (41.5%) | the same 475 |
| A category | the same as without a name | 0 |

The browser's first page takes 40 ms instead of 35, and its category list 16 ms instead of 9, on made-up data of real size.

## Consequences

- The 475 items are mostly weapons and armor. An upload names whatever it contains, these included.
- AllTheThings leaves out levels 0 and 1, so an item level it does not give stays unknown.
- A new item has no name until Blizzard, an import or an upload brings one.
