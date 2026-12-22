// Configuration for the `feed` role (ADR-003). Everything comes from the
// environment and nothing has a default that could point the feed at the
// wrong auction house: a missing or malformed value stops the run before it
// fetches or writes anything.

export class FeedConfigError extends Error {
  override name = "FeedConfigError";
}

/** Blizzard's ruleset ids for WoW Forever. The ruleset in the URL does not filter
 * the data (ADR-003), but every auction URL needs one. */
export const RULESET_IDS: Record<string, number> = {
  pvp: 1,
  normal: 2,
  roleplay: 3,
  "roleplay-pvp": 15,
};

export const REGIONS = ["us", "eu", "kr", "tw"] as const;
export type Region = (typeof REGIONS)[number];

export interface FeedMarket {
  slug: string;
  region: Region;
  ruleset: string;
  rulesetId: number;
  faction: "alliance" | "horde";
  houseId: number;
}

const ENTRY = /^([a-z]{2})-([a-z]+(?:-[a-z]+)*)-(alliance|horde)=([1-9][0-9]{0,5})$/;

/**
 * Parses FEED_HOUSES: one or more `<market slug>=<Blizzard auction house id>`
 * entries separated by commas, e.g. `us-normal-alliance=<id>`. The mapping is
 * explicit on purpose: the API names each house's faction but not its ruleset.
 */
export function parseHouses(raw: string | undefined): FeedMarket[] {
  if (raw === undefined || raw.trim() === "") {
    throw new FeedConfigError("FEED_HOUSES is not set; it maps each market to its auction house id, e.g. us-normal-alliance=<id>");
  }
  const markets: FeedMarket[] = [];
  for (const part of raw.split(",")) {
    const entry = part.trim();
    const match = ENTRY.exec(entry);
    if (!match) throw new FeedConfigError(`FEED_HOUSES entry is malformed: ${JSON.stringify(entry.slice(0, 80))}`);
    const [, region, ruleset, faction, house] = match as unknown as [string, string, string, "alliance" | "horde", string];
    if (!(REGIONS as readonly string[]).includes(region)) throw new FeedConfigError(`FEED_HOUSES: unknown region ${region}`);
    const rulesetId = RULESET_IDS[ruleset];
    if (rulesetId === undefined) throw new FeedConfigError(`FEED_HOUSES: unknown ruleset ${ruleset}`);
    const slug = `${region}-${ruleset}-${faction}`;
    if (markets.some((m) => m.slug === slug)) throw new FeedConfigError(`FEED_HOUSES names ${slug} twice`);
    const houseId = Number(house);
    if (markets.some((m) => m.region === region && m.houseId === houseId)) {
      throw new FeedConfigError(`FEED_HOUSES maps two markets to house ${houseId}`);
    }
    markets.push({ slug, region: region as Region, ruleset, rulesetId, faction, houseId });
  }
  return markets;
}

function positiveInt(env: Record<string, string | undefined>, name: string, fallback: number, max: number): number {
  const raw = env[name];
  if (raw === undefined || raw === "") return fallback;
  if (!/^\d{1,9}$/.test(raw) || Number(raw) > max) throw new FeedConfigError(`${name} must be a whole number up to ${max}`);
  return Number(raw);
}

function ratio(env: Record<string, string | undefined>, name: string, fallback: number): number {
  const raw = env[name];
  if (raw === undefined || raw === "") return fallback;
  const value = Number(raw);
  if (!/^0?\.\d+$|^0$|^1$/.test(raw) || !(value >= 0 && value <= 1)) throw new FeedConfigError(`${name} must be between 0 and 1`);
  return value;
}

export interface FeedConfig {
  markets: FeedMarket[];
  clientId: string;
  clientSecret: string;
  /** A response with fewer listings than this (auctions plus commodities) is refused. */
  minListings: number;
  /** A response with fewer than this share of the previous snapshot's auctions, or of its commodities, is refused... */
  minRatio: number;
  /** ...unless the previous snapshot's data is at least this many hours older than the new data (ADR-003). */
  ratioGraceHours: number;
  /** Items to look up per run, name and details in one call each. */
  nameBudget: number;
  /** Pause between item lookups, in milliseconds. */
  namePauseMs: number;
}

/** Reads and checks the whole configuration. Key values are trimmed: a stray
 * space or newline in a pasted credential makes Blizzard refuse it. */
export function readFeedConfig(env: Record<string, string | undefined> = process.env): FeedConfig {
  const markets = parseHouses(env.FEED_HOUSES);
  const clientId = (env.BLIZZARD_CLIENT_ID ?? "").trim();
  const clientSecret = (env.BLIZZARD_CLIENT_SECRET ?? "").trim();
  if (!clientId || !clientSecret) throw new FeedConfigError("BLIZZARD_CLIENT_ID and BLIZZARD_CLIENT_SECRET must both be set");
  if (/\s/.test(clientId) || /\s/.test(clientSecret)) throw new FeedConfigError("the Blizzard key contains whitespace");
  const ratioGraceHours = positiveInt(env, "FEED_RATIO_GRACE_HOURS", 3, 720);
  if (ratioGraceHours < 1) throw new FeedConfigError("FEED_RATIO_GRACE_HOURS must be at least 1");
  return {
    markets,
    clientId,
    clientSecret,
    minListings: positiveInt(env, "FEED_MIN_LISTINGS", 1000, 10_000_000),
    minRatio: ratio(env, "FEED_MIN_RATIO", 0.5),
    ratioGraceHours,
    nameBudget: positiveInt(env, "FEED_NAME_BUDGET", 2500, 10_000),
    namePauseMs: positiveInt(env, "FEED_NAME_PAUSE_MS", 50, 60_000),
  };
}
