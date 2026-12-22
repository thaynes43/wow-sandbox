# ADR-005: What items do: Blizzard's item records, one card, one line

Date: 2026-12-22. Status: accepted. Builds on [ADR-003](003-blizzard-auction-feed.md) and [ADR-004](004-merchants-favor-planner.md). Tracker: OP1381.

## What Blizzard's records hold

Checked against the live API on 2026-12-22 with about 1,300 calls to `/data/wow/item/{id}`.

| Items | Have a record |
| --- | --- |
| Favor rewards | 326 of 327 (not Recipe: Disorienting Smog Potion) |
| What the reward recipes make | 292 of 292 |
| Other materials those recipes take | 95 of 95 |
| Crates, empty and filled | 38 of 38 |
| Crate materials | 95 of 96 (not Dark Iron Ore) |
| Listed items, 250 spread over 7,430 | 154 |

- Class, subclass, slot code, item level and required level are on every record found.
- `preview_item` is the tooltip: binding, armor, damage, stats, effects, durability, needs, flavour text, vendor price.
- A recipe's `preview_item.recipe` holds the whole tooltip of the item it makes and the materials with amounts. The 22 enchants on the favor list make no item: they have the effect in words and no materials.
- Not there: how many a recipe makes, where it is learned, and the stats of a random bonus.

## Decisions

1. **Details live in the row that holds the name.** One call gives both, so `auctions.api_item_names` carries both under one expiry, one guard and one purge (ADR-001, ADR-003). `auctions.live_api_item_details` is the view to read. Only a parsed, bounded shape is stored (`packages/auctions/src/details.ts`), never the record.
2. **The category is columns.** `item_class_id`, `item_class`, `item_subclass_id`, `item_subclass`, `inventory_type`, `item_level` and `required_level` are indexed, so lists can filter by them. Many listed items have no record: join with LEFT JOIN and show those items too.
3. **The shape has a version.** Raise `DETAILS_VERSION` when it changes. The feed then fetches every item again, and readers skip rows of another version. Names stored before this record had none, so the first runs fill them in.
4. **Sections name the items they need.** `runFeed` takes `wantedItems`. `apps/jobs` is where sections meet: its feed script passes `FAVOR_ITEM_IDS`, then `CRAFTING_ITEM_IDS` (ADR-007), so `packages/auctions` never imports a section that uses it. The feed looks these up first, listed or not, then what their recipes make and take, then listed items.
5. **2,500 lookups a run, for at most ten minutes** (it was 400). Measured at four calls a second, so a full run does about 2,400 and ends on time. That is well under Blizzard's 36,000 an hour, and the ten-minute stop leaves room in the job's fifteen. Results are stored every 100 items, so a run that is cut off keeps them. An item that fails waits for the next run. Five failures in a row, or a 401, 403 or 429, end the lookups.
6. **One card for the whole site, loaded when wanted.** Pages mark names with an item id. One listener per section fetches `/auctions/items/<id>/details` (signed-in people only) and shows the card. A page of 200 items would carry about 130 KB of details nobody may look at; this way it carries none.
   - Pointing at a name, or tabbing to its link or tick box, shows the card as a tooltip.
   - A name that belongs to no link or control is a button, and touch screens get a small button beside the others. Either opens the card as a dialog and moves focus in, so a tap on a link or tick box still does its own job.
   - Escape or a press outside closes it.
7. **Blizzard's text is text.** It is never rendered as HTML. Where Blizzard has no record the card shows what other sources know ([ADR-011](011-item-names-from-the-game.md)), says that the rest is not known, and links to the item's Wowhead page. It never shows a guess.
8. **The favor page shows one line per reward,** built by `itemLine` from the details: slot, type and stats for gear, the effect for the rest. The search covers that line.
9. **No icons.** Blizzard serves them from `render.worldofwarcraft.com`. Loading them from there would tell Blizzard which items each visitor looks at. Serving them ourselves takes a second call per item and a store for the images.

## Consequences

- After the release the favor items are complete after one run. All listed items take about four hourly runs.
- When Blizzard changes a tooltip, the site follows within 26 to 29 days.
