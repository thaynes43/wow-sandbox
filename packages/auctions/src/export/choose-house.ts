import type { MarketKey } from "../markets.js";
import { ExportRefused } from "./errors.js";
import { identityAllows, identityLabel, readServerKey, type UploadMarket } from "./market-key.js";
import { pickScan, type PickedScan } from "./pick-scan.js";
import type { House } from "./scan-file.js";

/**
 * The scan in the file that belongs to the chosen market. The file must not
 * contradict the choice: what a server key proves (faction, and in older files
 * region and ruleset) has to agree. With several that agree, the newest one
 * that holds a full scan is used.
 */
export function chooseHouse(houses: readonly House[], market: UploadMarket & MarketKey, now: number): { house: House; scan: PickedScan } {
  const listed = houses.filter((h) => h.rows > 0).map((house) => ({ house, identity: readServerKey(house.key) }));
  if (listed.length === 0) {
    throw new ExportRefused("no_full_scan", "The file has no scan. Do a full scan with Auctioneer, type /reload and upload again.");
  }
  const matching = listed.filter((x) => identityAllows(x.identity, market)).sort((a, b) => b.house.updated - a.house.updated);
  if (matching.length === 0) {
    if (listed.every((x) => x.identity.faction === "neutral")) {
      throw new ExportRefused("neutral_house", "The file only has the goblin auction house, which the site does not track.");
    }
    const found = [...new Set(listed.map((x) => identityLabel(x.identity)))].slice(0, 3).join(" and ");
    throw new ExportRefused("wrong_market", `The file is from ${found}, not ${market.label}. Check the market.`);
  }
  let first: unknown;
  for (const { house } of matching) {
    try {
      return { house, scan: pickScan(house, now) };
    } catch (error) {
      first ??= error;
    }
  }
  throw first;
}
