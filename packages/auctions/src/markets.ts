// A market is a region, a ruleset and a faction (ADR-001). Forever has no realms.

export interface MarketKey {
  region: string;
  ruleset: string;
  faction: "alliance" | "horde";
}

function title(word: string): string {
  return word
    .split("-")
    .map((part) => (part === "pvp" ? "PvP" : part ? part[0]!.toUpperCase() + part.slice(1) : part))
    .join(" ");
}

/** "US Normal Alliance". */
export function marketLabel(market: MarketKey): string {
  return `${market.region.toUpperCase()} ${title(market.ruleset)} ${title(market.faction)}`;
}

/** The market shown when nobody picked one: the owner's (seed data and docs agree). */
export const DEFAULT_MARKET_SLUG = "us-normal-alliance";
