import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import type { Database } from "@wow/db";
import { SITE_NAME } from "@wow/site";
import { registerAuctionTools } from "./tools/auctions.js";

// One MCP server for the whole site. Each tool family registers itself here
// and prefixes its tool names with its section (auctions_ today).

export const INSTRUCTIONS = [
  `Read-only tools for ${SITE_NAME}, a site for a small invited group of World of Warcraft Forever players.`,
  "Tool names start with their section: auctions_ tools cover auction house prices.",
  "A market is a region, a ruleset and a faction. Prices are asking prices from auction house scans, in copper (1g = 100s = 10000c); they are not sale prices, and history has gaps when nobody scanned.",
  "Results marked sampleData are made up and must not be presented as real prices.",
].join(" ");

export function createMcpServer(db: Database): McpServer {
  const server = new McpServer({ name: "wowforever", title: SITE_NAME, version: "0.1.0" }, { instructions: INSTRUCTIONS });
  registerAuctionTools(server, db);
  return server;
}
