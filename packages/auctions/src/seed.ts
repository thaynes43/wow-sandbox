import { sql } from "drizzle-orm";
import type { Database } from "@wow/db";
import { itemVariants, items, markets, scanItemSummaries, scanPriceLevels, scans } from "./schema.js";

// Made-up sample data so the site has something to show before the first
// upload. Every price, count and scan time here is invented. Item names and ids
// are the game's for common trade goods; the two items with random suffixes use
// invented names and ids (99000x) that cannot collide with real ones. Seeded
// scans carry source 'seed', the pages label them as sample data, and running
// the seed again replaces only seeded scans, never uploads. The newest scan of
// each market also gets made-up price levels that agree with its summary
// (same lowest price, same total quantity).

export const SEED_MARKETS = [
  // The owner's market first: it is the default market.
  { region: "us", ruleset: "normal", faction: "alliance" as const, latestHoursAgo: 2 },
  { region: "us", ruleset: "normal", faction: "horde" as const, latestHoursAgo: 30 },
];

interface SeedItem {
  id: number;
  name: string;
  quality: number;
  /** Typical per-unit asking price in copper. */
  base: number;
  stack: boolean;
  suffixes?: { id: number; name: string; factor: number }[];
}

export const SEED_ITEMS: SeedItem[] = [
  { id: 2589, name: "Linen Cloth", quality: 1, base: 14, stack: true },
  { id: 2592, name: "Wool Cloth", quality: 1, base: 38, stack: true },
  { id: 4306, name: "Silk Cloth", quality: 1, base: 125, stack: true },
  { id: 4338, name: "Mageweave Cloth", quality: 1, base: 215, stack: true },
  { id: 14047, name: "Runecloth", quality: 1, base: 310, stack: true },
  { id: 2447, name: "Peacebloom", quality: 1, base: 9, stack: true },
  { id: 765, name: "Silverleaf", quality: 1, base: 11, stack: true },
  { id: 785, name: "Mageroyal", quality: 1, base: 32, stack: true },
  { id: 2450, name: "Briarthorn", quality: 1, base: 44, stack: true },
  { id: 3356, name: "Kingsblood", quality: 1, base: 160, stack: true },
  { id: 3821, name: "Goldthorn", quality: 1, base: 205, stack: true },
  { id: 8838, name: "Sungrass", quality: 1, base: 330, stack: true },
  { id: 13463, name: "Dreamfoil", quality: 1, base: 640, stack: true },
  { id: 13465, name: "Mountain Silversage", quality: 1, base: 910, stack: true },
  { id: 13466, name: "Plaguebloom", quality: 1, base: 720, stack: true },
  { id: 13468, name: "Black Lotus", quality: 1, base: 452_000, stack: true },
  { id: 2770, name: "Copper Ore", quality: 1, base: 17, stack: true },
  { id: 2771, name: "Tin Ore", quality: 1, base: 42, stack: true },
  { id: 2772, name: "Iron Ore", quality: 1, base: 118, stack: true },
  { id: 3858, name: "Mithril Ore", quality: 1, base: 205, stack: true },
  { id: 10620, name: "Thorium Ore", quality: 1, base: 298, stack: true },
  { id: 2840, name: "Copper Bar", quality: 1, base: 24, stack: true },
  { id: 12360, name: "Arcanite Bar", quality: 2, base: 182_000, stack: true },
  { id: 12363, name: "Arcane Crystal", quality: 2, base: 91_500, stack: true },
  { id: 2318, name: "Light Leather", quality: 1, base: 16, stack: true },
  { id: 2319, name: "Medium Leather", quality: 1, base: 31, stack: true },
  { id: 4234, name: "Heavy Leather", quality: 1, base: 84, stack: true },
  { id: 4304, name: "Thick Leather", quality: 1, base: 152, stack: true },
  { id: 8170, name: "Rugged Leather", quality: 1, base: 210, stack: true },
  { id: 7068, name: "Elemental Fire", quality: 1, base: 1_820, stack: true },
  { id: 7076, name: "Essence of Earth", quality: 2, base: 24_500, stack: true },
  { id: 14344, name: "Large Brilliant Shard", quality: 3, base: 15_200, stack: true },
  { id: 16203, name: "Greater Eternal Essence", quality: 2, base: 40_400, stack: true },
  { id: 13926, name: "Golden Pearl", quality: 2, base: 30_800, stack: true },
  { id: 13446, name: "Major Healing Potion", quality: 1, base: 6_100, stack: true },
  { id: 13510, name: "Flask of the Titans", quality: 1, base: 121_000, stack: true },
  {
    id: 990001,
    name: "Trailworn Cloak",
    quality: 2,
    base: 18_500,
    stack: false,
    suffixes: [
      { id: 1201, name: "of the Bear", factor: 1 },
      { id: 1202, name: "of the Eagle", factor: 0.8 },
      { id: 1203, name: "of the Monkey", factor: 1.35 },
    ],
  },
  {
    id: 990002,
    name: "Ridgeback Leggings",
    quality: 2,
    base: 42_000,
    stack: false,
    suffixes: [
      { id: 1301, name: "of the Wolf", factor: 1.1 },
      { id: 1302, name: "of the Tiger", factor: 1.4 },
    ],
  },
  // A few Waylaid Crates and what fills them, so the Merchant's Favor page has a plan to show.
  { id: 2841, name: "Bronze Bar", quality: 1, base: 95, stack: true },
  { id: 8172, name: "Cured Thick Hide", quality: 1, base: 2_100, stack: true },
  { id: 248703, name: "Waylaid Crate: Apprentice Ingots", quality: 2, base: 1_400, stack: true },
  { id: 248688, name: "Waylaid Crate: Journeyman Textiles", quality: 1, base: 700, stack: true },
  { id: 248698, name: "Waylaid Crate: Artisan Textiles", quality: 1, base: 1_100, stack: true },
  { id: 248711, name: "Waylaid Crate: Artisan Fabrics", quality: 2, base: 3_900, stack: true },
  // A few crafted goods, so the Crafting page has margins to show.
  { id: 4305, name: "Bolt of Silk Cloth", quality: 1, base: 590, stack: true },
  { id: 14048, name: "Bolt of Runecloth", quality: 1, base: 1_640, stack: true },
  { id: 14046, name: "Runecloth Bag", quality: 1, base: 21_500, stack: true },
  { id: 13856, name: "Runecloth Belt", quality: 2, base: 9_800, stack: true },
  { id: 13863, name: "Runecloth Gloves", quality: 2, base: 88_000, stack: false },
  { id: 2455, name: "Minor Mana Potion", quality: 1, base: 95, stack: true },
  { id: 5997, name: "Elixir of Minor Defense", quality: 1, base: 40, stack: true },
  { id: 3827, name: "Mana Potion", quality: 1, base: 900, stack: true },
];

/** Deterministic pseudo-random numbers (mulberry32), so every seed run matches. */
function prng(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const HOUR = 60 * 60 * 1000;

/** Scan times for one market: about 45 days, one or two a day, with gap days. */
function scanTimes(now: number, latestHoursAgo: number, random: () => number): Date[] {
  const times: Date[] = [];
  let at = now - latestHoursAgo * HOUR;
  const oldest = now - 45 * 24 * HOUR;
  while (at > oldest) {
    times.push(new Date(at));
    const gapDay = random() < 0.12;
    at -= (gapDay ? 36 : 9 + random() * 14) * HOUR;
  }
  return times.reverse();
}

/** Made-up levels for one summary row: the lowest price first, quantities adding up to the row's. */
export function sampleLevels(
  row: { auctions: number; quantity: number; minUnitBuyout: number | null },
  random: () => number,
): { unitPrice: number; quantity: number }[] {
  if (row.minUnitBuyout === null) return [];
  const count = Math.min(row.auctions, 6);
  const levels: { unitPrice: number; quantity: number }[] = [];
  let price = row.minUnitBuyout;
  let left = row.quantity;
  for (let i = 0; i < count; i++) {
    const share = i === count - 1 ? left : Math.max(1, Math.min(left - (count - 1 - i), Math.round((left / (count - i)) * (0.6 + random() * 0.8))));
    levels.push({ unitPrice: price, quantity: share });
    left -= share;
    price = Math.max(price + 1, Math.round(price * (1.02 + random() * 0.08)));
  }
  return levels;
}

export async function seedSampleData(db: Database, now = Date.now()): Promise<{ scans: number; summaries: number }> {
  return db.transaction(async (tx) => {
    for (const market of SEED_MARKETS) {
      await tx
        .insert(markets)
        .values({ region: market.region, ruleset: market.ruleset, faction: market.faction })
        .onConflictDoNothing();
    }
    for (const item of SEED_ITEMS) {
      await tx
        .insert(items)
        .values({ id: item.id, name: item.name, quality: item.quality })
        .onConflictDoUpdate({ target: items.id, set: { name: item.name, quality: item.quality, updatedAt: new Date() } });
      const variants = item.suffixes
        ? item.suffixes.map((s) => ({ itemId: item.id, suffixId: s.id, suffixName: s.name }))
        : [{ itemId: item.id, suffixId: 0, suffixName: null }];
      await tx.insert(itemVariants).values(variants).onConflictDoNothing();
    }

    const marketRows = await tx.execute<{ id: number; slug: string }>(sql`SELECT id, slug FROM auctions.markets`);
    const ids = new Map(marketRows.rows.map((r) => [String(r.slug), Number(r.id)]));

    let scanCount = 0;
    let summaryCount = 0;
    for (const [marketIndex, market] of SEED_MARKETS.entries()) {
      const marketId = ids.get(`${market.region}-${market.ruleset}-${market.faction}`)!;
      await tx.execute(sql`DELETE FROM auctions.scans WHERE market_id = ${marketId} AND source = 'seed'`);

      const random = prng(1000 + marketIndex);
      const times = scanTimes(now, market.latestHoursAgo, random);
      // A slow random walk per variant, so history lines look like markets.
      const level = new Map<string, number>();

      let newest: { scanId: number; rows: (typeof scanItemSummaries.$inferInsert)[] } | null = null;
      for (const scannedAt of times) {
        const [scan] = await tx
          .insert(scans)
          .values({ marketId, scannedAt, source: "seed", createdAt: new Date(now) })
          .returning({ id: scans.id });
        scanCount++;

        const rows: (typeof scanItemSummaries.$inferInsert)[] = [];
        for (const item of SEED_ITEMS) {
          const variants = item.suffixes ?? [{ id: 0, name: "", factor: 1 }];
          for (const variant of variants) {
            const listedChance = item.stack ? (item.base > 50_000 ? 0.7 : 0.93) : 0.55;
            if (random() > listedChance) continue;
            const key = `${item.id}:${variant.id}`;
            const factionSkew = market.faction === "horde" ? 1.06 : 1;
            const previous = level.get(key) ?? item.base * variant.factor * factionSkew;
            const drift = previous * (1 + (random() - 0.5) * 0.12);
            const target = item.base * variant.factor * factionSkew;
            const next = drift + (target - drift) * 0.15;
            level.set(key, next);

            const minUnit = Math.max(1, Math.round(next * (0.85 + random() * 0.1)));
            const median = Math.max(minUnit, Math.round(next * (1 + random() * 0.25)));
            const auctions = item.stack ? 1 + Math.floor(random() * (item.base > 50_000 ? 4 : 40)) : 1 + Math.floor(random() * 3);
            const quantity = item.stack ? auctions * (1 + Math.floor(random() * (item.base > 50_000 ? 2 : 20))) : auctions;
            const bid = Math.max(1, Math.round(minUnit * (0.7 + random() * 0.2)));
            rows.push({
              scanId: scan!.id,
              marketId,
              scannedAt,
              itemId: item.id,
              suffixId: variant.id,
              auctions,
              quantity,
              minUnitBuyout: minUnit,
              medianUnitBuyout: median,
              minUnitBid: bid,
            });
          }
        }
        if (rows.length > 0) {
          await tx.insert(scanItemSummaries).values(rows);
          summaryCount += rows.length;
        }
        newest = { scanId: scan!.id, rows };
      }

      // Price levels for the newest scan only, from their own random stream so
      // the scans above stay as they were.
      if (newest) {
        const levelRandom = prng(5000 + marketIndex);
        const levels = newest.rows.flatMap((row) =>
          sampleLevels({ auctions: row.auctions, quantity: row.quantity, minUnitBuyout: row.minUnitBuyout ?? null }, levelRandom).map(
            (level) => ({ scanId: newest!.scanId, itemId: row.itemId, suffixId: row.suffixId, ...level }),
          ),
        );
        if (levels.length > 0) await tx.insert(scanPriceLevels).values(levels);
      }
    }
    return { scans: scanCount, summaries: summaryCount };
  });
}
