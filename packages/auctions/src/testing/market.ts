import { sql } from "drizzle-orm";
import type { Database } from "@wow/db";
import { buildDeals } from "../deals/build.js";
import { parseItem, type ItemResult } from "../feed/items.js";
import { ensureMarket, storeItems, writeSnapshot } from "../feed/store.js";
import { Summarizer, type Summary } from "../feed/summarize.js";
import { SEED_ITEMS } from "../seed.js";
import { itemRecord } from "./item-record.js";

export * from "./listings.js";

// A made-up auction house of real size, for tests, measurements and `pnpm dev`
// only (exported as @wow/auctions/testing/market, never imported by the app). Its
// shape follows the counts of 2026-12-22: about 7,450 items in 27,500 variants,
// 155,000 auctions, 107,000 commodity listings. Every price, amount and name is
// invented; ids start at 900000 so none can be a real item's, except the seed
// items, which the favor page needs.

const HOUR = 60 * 60 * 1000;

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

export interface MadeUpItem {
  id: number;
  /** Null for the third of items Blizzard has no record of. */
  name: string | null;
  quality: number;
  classId: number;
  className: string;
  subclassId: number;
  subclassName: string;
  inventoryType: string;
  itemLevel: number;
  requiredLevel: number;
  /** Typical unit price in copper. */
  base: number;
  commodity: boolean;
  /** Bonus ids; empty for an item without variants. */
  bonuses: number[];
  /** Mean number of auctions, of each variant where there are any. */
  auctions: number;
}

const FIRST = ["Ashen", "Briar", "Cinder", "Dusk", "Ember", "Fern", "Gale", "Hollow", "Iron", "Juniper", "Kelp", "Lantern", "Moss", "Night", "Ochre", "Pine", "Quarry", "River", "Salt", "Thistle", "Umber", "Vale", "Willow", "Yarrow"];
const SECOND = ["bound", "crest", "fall", "forged", "guard", "heart", "hide", "mark", "reach", "ridge", "shade", "song", "spun", "stone", "tide", "ward", "watch", "wind", "wood", "worn"];

const KINDS: { classId: number; className: string; subclasses: [number, string, string[]][]; commodity: boolean; slot: string; share: number }[] = [
  { classId: 2, className: "Weapon", commodity: false, slot: "WEAPON", share: 0.17, subclasses: [[0, "Axe", ["Axe", "Hatchet"]], [4, "Mace", ["Mace", "Club"]], [7, "Sword", ["Sword", "Blade"]], [8, "Sword", ["Greatsword"]], [10, "Staff", ["Staff"]], [15, "Dagger", ["Dagger", "Knife"]], [2, "Bow", ["Bow"]]] },
  { classId: 4, className: "Armor", commodity: false, slot: "CHEST", share: 0.4, subclasses: [[1, "Cloth", ["Robe", "Slippers", "Mantle"]], [2, "Leather", ["Jerkin", "Gloves", "Boots"]], [3, "Mail", ["Hauberk", "Bracers"]], [4, "Plate", ["Breastplate", "Greaves"]], [0, "Miscellaneous", ["Ring", "Amulet"]]] },
  { classId: 1, className: "Container", commodity: false, slot: "BAG", share: 0.01, subclasses: [[0, "Bag", ["Satchel", "Pack"]]] },
  { classId: 0, className: "Consumable", commodity: true, slot: "NON_EQUIP", share: 0.09, subclasses: [[1, "Potions", ["Potion", "Draught"]], [2, "Elixirs", ["Elixir"]], [5, "Food & Drink", ["Stew", "Bread", "Tea"]], [4, "Scrolls", ["Scroll"]]] },
  { classId: 7, className: "Trade Goods", commodity: true, slot: "NON_EQUIP", share: 0.13, subclasses: [[5, "Cloth", ["Cloth", "Bolt"]], [7, "Metal & Stone", ["Ore", "Bar"]], [9, "Herb", ["Leaf", "Root"]], [6, "Leather", ["Leather", "Hide"]], [12, "Enchanting", ["Dust", "Shard"]]] },
  { classId: 9, className: "Recipe", commodity: false, slot: "NON_EQUIP", share: 0.13, subclasses: [[1, "Leatherworking", ["Pattern"]], [4, "Blacksmithing", ["Plans"]], [6, "Alchemy", ["Recipe"]], [8, "Enchanting", ["Formula"]]] },
  { classId: 15, className: "Miscellaneous", commodity: true, slot: "NON_EQUIP", share: 0.07, subclasses: [[0, "Junk", ["Trinket", "Token"]], [4, "Other", ["Charm"]]] },
];

/** The market's items: the same every time for the same count. */
export function madeUpItems(count = 7_450, seed = 384): MadeUpItem[] {
  const random = prng(seed);
  const pick = <T>(list: readonly T[]): T => list[Math.floor(random() * list.length)]!;
  const items: MadeUpItem[] = SEED_ITEMS.filter((i) => !i.suffixes).map((i) => ({
    id: i.id,
    name: i.name,
    quality: i.quality,
    classId: 7,
    className: "Trade Goods",
    subclassId: 11,
    subclassName: "Other",
    inventoryType: "NON_EQUIP",
    itemLevel: 1,
    requiredLevel: 0,
    base: i.base,
    commodity: true,
    bonuses: [],
    auctions: 60,
  }));
  for (let n = items.length; n < count; n++) {
    let roll = random() * KINDS.reduce((sum, k) => sum + k.share, 0);
    const kind = KINDS.find((k) => (roll -= k.share) < 0) ?? KINDS[0]!;
    const [subclassId, subclassName, nouns] = pick(kind.subclasses);
    const level = 1 + Math.floor(random() * 60);
    const gear = kind.classId === 2 || kind.classId === 4;
    // About a third of gear comes in up to 32 random-suffix variants.
    const suffixed = gear && random() < 0.4;
    const quality = suffixed ? 2 : random() < 0.5 ? 1 : random() < 0.75 ? 2 : random() < 0.9 ? 3 : 4;
    items.push({
      id: 900_000 + n,
      name: random() < 0.34 ? null : `${pick(FIRST)}${pick(SECOND)} ${pick(nouns)}`,
      quality,
      classId: kind.classId,
      className: kind.className,
      subclassId,
      subclassName,
      inventoryType: kind.slot,
      itemLevel: level + 5,
      requiredLevel: gear || kind.classId === 0 ? level : 0,
      base: Math.max(1, Math.round(level ** 1.8 * (0.4 + random() * 3) * (gear ? 12 * quality : 1.2))),
      commodity: kind.commodity,
      bonuses: suffixed ? Array.from({ length: 5 + Math.floor(random() * 28) }, (_, b) => 12_700 + b) : [],
      // A few items have hundreds of auctions, most have a handful.
      auctions: suffixed ? 0.6 + random() * 3.2 : Math.min(700, Math.ceil(1.5 / Math.max(0.0021, random() ** 1.5))) * (kind.commodity ? 2.2 : 0.9),
    });
  }
  return items;
}

/**
 * One hour of the market, summarised by the feed's own code. `hour` moves every
 * price on a slow walk of its own, so two hours differ as markets do. A few
 * listings are absurd, as in the real house.
 */
export function madeUpSummary(items: readonly MadeUpItem[], hour: number): Summary {
  const summarizer = new Summarizer();
  const auctions: unknown[] = [];
  const commodities: unknown[] = [];
  for (const item of items) {
    const random = prng(item.id * 31 + hour * 7919);
    const phase = prng(item.id)();
    const level = item.base * (1 + 0.35 * Math.sin((hour / 24) * (1 + phase * 3) + phase * 6.283));
    for (const bonus of item.bonuses.length ? item.bonuses : [0]) {
      const worth = level * (bonus ? 0.5 + prng(item.id * 97 + bonus)() * 2 : 1);
      const count = bonus ? Math.floor(item.auctions * random() * 2) : Math.max(1, Math.round(item.auctions * (0.7 + random() * 0.6)));
      let absurdLows = 0;
      for (let i = 0; i < count; i++) {
        // Sellers match each other's prices, so most listings share a few.
        const spread = 0.85 + Math.floor(random() ** 2 * 12) * 0.08;
        // Silly low prices are bought at once, so an item never has more than one.
        const roll = random();
        const absurd = roll < 0.002 ? 400 : roll < 0.012 && absurdLows++ === 0 ? 0.01 : 1;
        const price = Math.max(1, Math.round(worth * spread * absurd));
        if (item.commodity) commodities.push({ item: { id: item.id }, quantity: 1 + Math.floor(random() * 40), unit_price: price });
        else auctions.push({ item: { id: item.id, ...(bonus ? { bonus_lists: [bonus] } : {}) }, buyout: price, quantity: 1 });
      }
    }
  }
  summarizer.addAuctions(auctions);
  summarizer.addCommodities(commodities);
  return summarizer.finish();
}

export interface MadeUpMarket {
  marketId: number;
  /** Snapshot ids, oldest first. */
  snapshots: number[];
  items: MadeUpItem[];
}

/**
 * Writes the market with the feed's own writer: one snapshot for each entry of
 * `hoursAgo` (oldest first), and the names Blizzard would know. Without
 * writeMadeUpDetails() the items have no category yet, as after a release.
 * `days` puts that many older days before them, copies of the oldest snapshot,
 * so that items have a usual price; the newest snapshot's deals follow.
 */
export async function writeMadeUpMarket(
  db: Database,
  options: { hoursAgo?: number[]; count?: number; now?: number; days?: number } = {},
): Promise<MadeUpMarket> {
  const now = options.now ?? Date.now();
  const items = madeUpItems(options.count);
  const marketId = await ensureMarket(db, { slug: "us-normal-alliance", region: "us", ruleset: "normal", rulesetId: 2, faction: "alliance", houseId: 4001 });
  const snapshots: number[] = [];
  const hours = options.hoursAgo ?? [24.6, 0.6];
  let summary!: Summary;
  for (const hoursAgo of hours) {
    const dataAt = new Date(now - hoursAgo * HOUR);
    summary = madeUpSummary(items, Math.round((now - hoursAgo * HOUR) / HOUR) % 1000);
    snapshots.push(
      await writeSnapshot(db, {
        marketId,
        houseId: 4001,
        fetchedAt: new Date(Math.min(now, dataAt.getTime() + 9 * 60 * 1000)),
        auctionsModifiedAt: dataAt,
        commoditiesModifiedAt: dataAt,
        auctionCount: summary.auctionCount,
        commodityCount: summary.commodityCount,
        skippedCount: 0,
        rows: summary.rows,
        levels: summary.levels,
      }),
    );
  }
  if (options.days) await padHistory(db, snapshots[0]!, Array.from({ length: options.days }, (_, i) => hours[0]! + (i + 1) * 24));
  if (snapshots.length > 0) await buildDeals(db, { snapshotId: snapshots.at(-1)!, levels: summary.levels });
  await storeNew(
    db,
    items.map(({ id, name, quality }) => ({ itemId: id, found: name !== null, name, quality: name ? quality : null, category: null, details: null })),
  );
  return { marketId, snapshots, items };
}

/** Stores the items as the feed would after looking them all up: with categories, levels and a small tooltip. */
export async function writeMadeUpDetails(db: Database, items: readonly MadeUpItem[]): Promise<void> {
  await storeNew(
    db,
    items.map((i) =>
      i.name === null
        ? parseItem(i.id, null)
        : parseItem(
            i.id,
            itemRecord({
              id: i.id,
              name: i.name,
              quality: QUALITY_CODES[i.quality],
              class: [i.classId, i.className],
              subclass: [i.subclassId, i.subclassName],
              slot: i.inventoryType === "NON_EQUIP" ? undefined : [i.inventoryType, i.inventoryType === "CHEST" ? "Chest" : i.inventoryType === "BAG" ? "Bag" : "One-Hand"],
              level: i.itemLevel,
              requiredLevel: i.requiredLevel,
              sell: Math.max(1, Math.round(i.base / 5)),
            }),
          ),
    ),
  );
}

const QUALITY_CODES = ["POOR", "COMMON", "UNCOMMON", "RARE", "EPIC"];

/** Leaves items that already have details alone, such as the ones `pnpm dev` writes by hand. */
async function storeNew(db: Database, results: ItemResult[]): Promise<void> {
  const stored = await db.execute(sql`SELECT item_id FROM auctions.live_api_item_details`);
  const done = new Set(stored.rows.map((row) => Number(row.item_id)));
  const fresh = results.filter((r) => !done.has(r.itemId));
  for (let i = 0; i < fresh.length; i += 1000) await storeItems(db, fresh.slice(i, i + 1000));
}

/** Copies a snapshot's rows into older snapshots, for a database as full as a month of real data. */
export async function padHistory(db: Database, snapshotId: number, hoursAgo: number[]): Promise<void> {
  for (const hours of hoursAgo) {
    await db.execute(sql`
      WITH old AS (
        INSERT INTO auctions.api_snapshots (market_id, fetched_at, expires_at, house_id, auctions_modified_at, commodities_modified_at, auction_count, commodity_count)
        SELECT market_id, now() - make_interval(mins => ${Math.round(hours * 60)}), now() - make_interval(mins => ${Math.round(hours * 60)}) + interval '29 days', house_id,
               now() - make_interval(mins => ${Math.round(hours * 60) + 9}), now() - make_interval(mins => ${Math.round(hours * 60) + 9}), auction_count, commodity_count
          FROM auctions.api_snapshots WHERE id = ${snapshotId}
        RETURNING id, market_id, fetched_at, expires_at
      )
      INSERT INTO auctions.api_item_prices
        (snapshot_id, market_id, fetched_at, expires_at, item_id, suffix_id, auctions, quantity, min_unit_buyout, median_unit_buyout, third_unit_buyout, middle_unit_buyout)
      SELECT old.id, old.market_id, old.fetched_at, old.expires_at, p.item_id, p.suffix_id, p.auctions, p.quantity,
             p.min_unit_buyout, p.median_unit_buyout, p.third_unit_buyout, p.middle_unit_buyout
        FROM old, auctions.api_item_prices p WHERE p.snapshot_id = ${snapshotId}`);
  }
}
