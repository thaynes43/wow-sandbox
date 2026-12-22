import { marketLabel, type MarketKey } from "../markets.js";

// Which market an export's server key belongs to. The key is
// `<realm>_<faction>`. Until client build 71037 (2026-11-20) the realm was an
// internal name such as CAMWOWUS1Realm7PvE, which carries the region and the
// ruleset. Since then the game gives addons an empty realm name, so the key
// proves the faction and nothing else, and the uploader names the market.
// What a key does not prove is null; nothing here guesses.

export const UPLOAD_RULESETS = ["normal", "pvp", "roleplay", "roleplay-pvp"] as const;
export const UPLOAD_REGIONS = ["us", "eu"] as const;

export interface UploadMarket extends MarketKey {
  slug: string;
  label: string;
}

/** Every market an upload can be for. */
export const UPLOAD_MARKETS: UploadMarket[] = UPLOAD_REGIONS.flatMap((region) =>
  UPLOAD_RULESETS.flatMap((ruleset) =>
    (["alliance", "horde"] as const).map((faction) => {
      const market = { region, ruleset, faction };
      return { ...market, slug: `${region}-${ruleset}-${faction}`, label: marketLabel(market) };
    }),
  ),
);

export function findUploadMarket(slug: string): UploadMarket | null {
  return UPLOAD_MARKETS.find((m) => m.slug === slug) ?? null;
}

export interface HouseIdentity {
  region: string | null;
  ruleset: string | null;
  faction: "alliance" | "horde" | "neutral" | null;
}

const RULESET_WORDS: Record<string, string> = { PvE: "normal", PvP: "pvp", RP: "roleplay", RPPvP: "roleplay-pvp" };

export function readServerKey(key: string): HouseIdentity {
  const split = /^(.*)_(Alliance|Horde|Neutral)$/s.exec(key);
  if (!split) return { region: null, ruleset: null, faction: null };
  const faction = split[2]!.toLowerCase() as "alliance" | "horde" | "neutral";
  const realm = /^CAMWOW([A-Z]{2})\d+Realm\d+(PvE|PvP|RPPvP|RP)$/.exec(split[1]!);
  if (!realm) return { region: null, ruleset: null, faction };
  const region = realm[1]!.toLowerCase();
  return {
    // Shards of other regions exist (AU) whose auction house is not established.
    region: ["us", "eu", "kr", "tw"].includes(region) ? region : null,
    ruleset: RULESET_WORDS[realm[2]!]!,
    faction,
  };
}

/** False when the key proves something the chosen market is not. */
export function identityAllows(identity: HouseIdentity, market: MarketKey): boolean {
  return (
    (identity.region === null || identity.region === market.region) &&
    (identity.ruleset === null || identity.ruleset === market.ruleset) &&
    (identity.faction === null || identity.faction === market.faction)
  );
}

/** What a key proves, in words: "Horde", "EU Normal Alliance". */
export function identityLabel(identity: HouseIdentity): string {
  const words = [
    identity.region?.toUpperCase(),
    identity.ruleset ? marketLabel({ region: "", ruleset: identity.ruleset, faction: "alliance" }).replace(/ Alliance$/, "").trim() : null,
    identity.faction ? identity.faction[0]!.toUpperCase() + identity.faction.slice(1) : null,
  ];
  return words.filter(Boolean).join(" ");
}
