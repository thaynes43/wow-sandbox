# Apps

The apps ship in one image (`ghcr.io/thaynes43/wowforever`, see the [Dockerfile](../Dockerfile) and [deployment](../docs/deploy.md)).

## `web`

The site, Next.js. Every page needs a signed-in Authentik user whose `groups` claim carries the site's value ([ADR-002](../docs/adr/002-site-stack-and-access.md)).

| Path | What |
| --- | --- |
| `/signin` | Sign in with Authentik |
| `/` | The site's tools, from `app/sections.ts` |
| `/auctions` | Every item on the auction house: search, categories, filters, sorting and change since yesterday ([ADR-006](../docs/adr/006-auction-browser.md)). The view is in the URL. `src=scan` shows the latest scan instead |
| `/auctions/deals` | Listings well below what an item is worth, with the browser's filters ([ADR-010](../docs/adr/010-deals-and-watchlist.md)) |
| `/auctions/watchlist` | The viewer's own watchlist: what qualifies now, what is new, target prices. `/auctions/watchlist/count` feeds the star in the header. Alerts to phones and desktops are turned on here ([ADR-012](../docs/adr/012-alerts.md)); `alerts.ts` sends them |
| `/auctions/items/<id>` | An item's latest price per variant, the cheapest listings and what buying many costs, history chart and scans |
| `/auctions/items/<id>/details` | What an item does, as JSON for the item card ([ADR-005](../docs/adr/005-item-details.md)); signed-in people only |
| `/auctions/upload` | Send an Auctioneer scan, see and take back your own ([ADR-008](../docs/adr/008-export-uploads-and-records.md)). `/auctions/upload/send` takes the page's file, `/auctions/upload/<token>` an agent's one-time link (`GET` only asks whether it works). Every section's upload endpoints are made by `lib/uploads`, where a new answer to a request with a file goes through `answerWhenSent` |
| `/favor` | Pick Merchant's Favor rewards, get what to buy, fill and hand in ([ADR-004](../docs/adr/004-merchants-favor-planner.md)). The choice is in the URL |
| `/crafting` | Ways to make gold with the viewer's saved professions: farm everything, farm some, or buy everything ([ADR-009](../docs/adr/009-gold-planner.md)) |
| `/crafting/recipes` | A profession's recipes with material cost, selling price and margin ([ADR-007](../docs/adr/007-recipes-and-crafting-margins.md)). The choice is in the URL |
| `/gear` | One of the viewer's characters: main and off spec side by side by slot, where each piece is, and how old that is ([ADR-015](../docs/adr/015-gear.md)). The character is in the URL (`c`) and remembered for half a day. The main spec and an equipment set for a spec are chosen here, and a character is removed here |
| `/gear/items` | Everything the character owns, filtered by place, name, slot and category. The view is in the URL |
| `/gear/upload` | Send the GearLedger addon's file, how to get it, and what came of the last ones. `/gear/upload/send` takes the page's file, `/gear/upload/<token>` an agent's one-time link |
| `/uploads` | Set up a Windows PC that sends both files by itself, see your PCs and remove them ([ADR-016](../docs/adr/016-automatic-uploads.md)). `/uploads/pc.ps1` is the script (`public/uploads/pc.ps1`), `/uploads/pc` trades a setup code for a key, and `/auctions/upload/pc` and `/gear/upload/pc` take the files (`lib/uploads/pcs.ts`). `pcs.ts` checks the owners' access once a day |
| `/api/auth/*` | Better Auth (the Authentik callback is `/api/auth/callback/authentik`) |
| `/oauth/*`, `/.well-known/*` | The authorization server MCP clients sign in through |
| `/api/health` | Liveness |

A new tool adds an entry to `app/sections.ts` and its own route folder. A `mark` there puts a star with a count in the header. Site-wide parts (layout, sign-in, OAuth) never import a tool's package.

## `mcp`

One MCP server for the whole site at `/mcp` (Streamable HTTP, stateless). Every request needs a bearer token from the site's authorization server with the `read` scope. Tool names start with their section:

| Tool | Returns |
| --- | --- |
| `auctions_list_markets` | Markets (region, ruleset, faction) and each one's latest scan |
| `auctions_browse` | The auction house filtered and sorted like the page, at most 50 items a call. `nextPage` is null on the last page |
| `auctions_find_deals` | Deals with what they cost, what they would gain and what that rests on, at most 50 a call |
| `auctions_get_watchlist` | The caller's own watchlist: what qualifies and what is new, at most 200 |
| `auctions_watch_item`, `auctions_unwatch_item`, `auctions_mark_watchlist_seen` | Change the caller's own watchlist. Need the `personal` scope |
| `auctions_search_items` | Items by name or id with the latest lowest buyout, at most 25 |
| `auctions_get_item_price` | An item's latest prices per variant in one market, and its tooltip |
| `auctions_price_quantity` | What a number of units costs now and the stock at each price, for a shopping list of at most 20 items ([ADR-014](../docs/adr/014-pricing-a-quantity.md)) |
| `auctions_get_item_history` | Per-scan history of one variant, at most 200 points and 365 days |
| `auctions_get_item_records` | A variant's all-time low and high from uploaded full scans, with dates |
| `auctions_create_upload_link` | A one-time link to send an Auctioneer export to. Needs the `upload` scope |
| `auctions_get_upload` | What became of the caller's own uploads, at most 20 |
| `favor_list_rewards` | What Merchant's Favor buys and what it does, with cost, needs, materials and sources, at most 100 |
| `favor_list_crates` | The Waylaid Crates, what fills them and what they give |
| `favor_plan` | The same plan as the page: what to buy, fill and hand in for chosen rewards |
| `crafting_recommend` | Ways to make gold with trade skills, best first, at most 10 a list, with every material and where to get it |
| `crafting_get_my_professions` | The caller's own saved professions and recipes |
| `crafting_set_my_professions` | Saves them. Needs the `personal` scope |
| `crafting_list_professions` | The professions, how many recipes each has, and the recipe data's sources |
| `crafting_search_recipes` | Recipes by words, profession and skill, at most 50 |
| `crafting_margins` | A profession's recipes with cost, selling price and margin, at most 50 a call |
| `crafting_price_recipe` | One recipe down to where each material comes from |
| `gear_list_characters` | The caller's own characters: talents, equipment sets, and when each place was last seen, at most 50 ([ADR-015](../docs/adr/015-gear.md)) |
| `gear_get_spec_gear` | What a character wears in its main and off spec, or in one of the game's equipment sets, slot by slot, and where each piece is now |
| `gear_list_items` | Everything a character or all of them own, filtered by place, name, slot or category, with counts, places and the specs that use it, at most 50 a call |
| `gear_save_choices` | Saves which spec is the main one and an equipment set for a spec. Needs the `personal` scope |
| `gear_create_upload_link` | A one-time link to send the GearLedger file to. Needs the `upload` scope |
| `gear_get_upload` | What became of the caller's own gear uploads, at most 20 |

All prices are asking prices in copper, not sales. Results built on seed data say `sampleData: true`.

A failed call says why in a fixed word, with the arguments it is about and a tool that helps ([ADR-013](../docs/adr/013-tool-failures-and-pages.md)). The words are in [`errors.ts`](mcp/src/tools/errors.ts).

## `jobs`

The commands that run and exit: `feed`, `purge` and `seed` ([deployment](../docs/deploy.md)). They live here because the feed needs to know which items each section shows, and packages of different sections do not import each other's lists.
