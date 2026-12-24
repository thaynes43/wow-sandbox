import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import type { Database } from "@wow/db";
import { SITE_NAME } from "@wow/site";
import { explainFailures } from "./calls.js";
import { registerAuctionBrowseTool } from "./tools/auction-browse.js";
import { registerAuctionTools } from "./tools/auctions.js";
import { registerCraftingTools } from "./tools/crafting.js";
import { registerDealTools } from "./tools/deals.js";
import { registerFavorTools } from "./tools/favor.js";
import { registerGearTools } from "./tools/gear.js";
import { registerGoldTools } from "./tools/gold.js";
import { registerQuoteTool } from "./tools/quote.js";
import { registerUploadTools } from "./tools/uploads.js";

// One MCP server for the whole site. Each tool family registers itself here
// and prefixes its tool names with its section (auctions_, favor_, crafting_ and gear_ today).

export const INSTRUCTIONS = [
  `Tools for ${SITE_NAME}, a site for a small group of World of Warcraft Forever players. All of them only read, except auctions_create_upload_link, which prepares an upload of the user's own auction house scan, crafting_set_my_professions, which saves the user's own professions, gear_create_upload_link, which prepares an upload of the user's own gear, gear_save_choices, which saves what the user says about their specs, and the tools that change the user's own watchlist: auctions_watch_item, auctions_unwatch_item and auctions_mark_watchlist_seen.`,
  "Tool names start with their section: auctions_ tools cover auction house prices, what a number of units or a shopping list costs (auctions_price_quantity), deals and the user's watchlist, favor_ tools cover Merchant's Favor: its rewards, the crates that earn it, and what to buy to fill them. crafting_ tools cover trade skills: ways to make gold with the user's professions (start with crafting_recommend), recipes, what they cost to make and what the result sells for. gear_ tools cover the user's own characters: what they wear in their main and off spec (gear_get_spec_gear), what else they own and where it is (gear_list_items).",
  "A market is a region, a ruleset and a faction. Prices are asking prices in copper (1g = 100s = 10000c), not sale prices. Each price names its source: Blizzard's auction API (say \"Source: Blizzard\" when you show it; up to 30 days of history) or uploaded scans (history has gaps when nobody scanned). All-time records come from uploaded scans only.",
  "Gear is what the user's GearLedger addon recorded, as old as the answer says. A place marked seen false was never looked into, which does not mean that it is empty.",
  "Results marked sampleData are made up and must not be presented as real prices.",
  "A failed call says why in error.reason, a fixed list of words, with the arguments it is about (fields) and a tool that helps (useTool). A search that finds nothing is not a failure.",
].join(" ");

export function createMcpServer(db: Database): McpServer {
  const server = new McpServer({ name: "wowforever", title: SITE_NAME, version: "0.1.0" }, { instructions: INSTRUCTIONS });
  explainFailures(server);
  registerAuctionTools(server, db);
  registerAuctionBrowseTool(server, db);
  registerQuoteTool(server, db);
  registerDealTools(server, db);
  registerUploadTools(server, db);
  registerFavorTools(server, db);
  registerCraftingTools(server, db);
  registerGoldTools(server, db);
  registerGearTools(server, db);
  return server;
}
