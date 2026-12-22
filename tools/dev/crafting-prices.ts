import { sql } from "drizzle-orm";
import { items, itemVariants, scanItemSummaries, scanPriceLevels, scans } from "@wow/auctions";
import { canBeLearned, findItem, findVendorGood, RECIPES, waysToGather } from "@wow/crafting";
import type { Database } from "@wow/db";

// A made-up scan with a price for everything a recipe needs or makes, so the
// crafting pages have something to rank under `pnpm dev`. Every number is
// invented from the item's id. It carries source 'seed' like the rest of the
// sample data, and is the market's newest scan.

/** The same made-up number from 0 up to 1 for the same id and purpose, every time. */
function made(id: number, purpose: number): number {
  let x = Math.imul(id ^ (purpose * 0x9e3779b1), 0x85ebca6b) >>> 0;
  x = Math.imul(x ^ (x >>> 13), 0xc2b2ae35) >>> 0;
  return ((x ^ (x >>> 16)) >>> 0) / 4294967296;
}

export async function writeMadeUpCraftingPrices(db: Database, marketSlug: string, now = Date.now()): Promise<number> {
  const recipes = RECIPES.filter(canBeLearned);
  const makers = new Map(recipes.filter((r) => r.makes !== null).map((r) => [r.makes!, r]));
  const prices = new Map<number, number>();
  const priceOf = (id: number, above: ReadonlySet<number> = new Set()): number => {
    const known = prices.get(id);
    if (known) return known;
    const vendor = findVendorGood(id);
    const maker = above.has(id) || waysToGather(id).length > 0 ? undefined : makers.get(id);
    const inside = new Set([...above, id]);
    const base = vendor
      ? vendor.copper
      : maker
        ? maker.materials.reduce((sum, [m, n]) => sum + n * priceOf(m, inside), 0) / maker.count
        : 20 + 3000 * made(id, 1) ** 3;
    const price = Math.max(1, Math.round(base * (vendor ? 1 : 0.75 + 0.9 * made(id, 2))));
    prices.set(id, price);
    return price;
  };

  const ids = [...new Set(recipes.flatMap((r) => [...(r.makes === null ? [] : [r.makes]), ...r.materials.map(([m]) => m), ...r.taughtBy]))].filter((id) => !findItem(id)!.binds);
  const rows = ids.map((id) => {
    const auctions = 1 + Math.floor(160 * made(id, 3) ** 1.5);
    return { id, auctions, quantity: auctions * (makers.has(id) && made(id, 4) > 0.4 ? 1 : 1 + Math.floor(20 * made(id, 5))), price: priceOf(id) };
  });

  await db.transaction(async (tx) => {
    const market = await tx.execute(sql`SELECT id FROM auctions.markets WHERE slug = ${marketSlug}`);
    const marketId = Number(market.rows[0]!.id);
    const scannedAt = new Date(now - 45 * 60_000);
    const before = await tx.execute(sql`SELECT id FROM auctions.scans WHERE market_id = ${marketId} ORDER BY scanned_at DESC LIMIT 1`);
    const [scan] = await tx.insert(scans).values({ marketId, scannedAt, source: "seed", createdAt: new Date(now) }).returning({ id: scans.id });
    for (let i = 0; i < rows.length; i += 500) {
      const part = rows.slice(i, i + 500);
      await tx.insert(items).values(part.map((r) => ({ id: r.id, name: findItem(r.id)!.name, quality: findItem(r.id)!.quality }))).onConflictDoNothing();
      await tx.insert(itemVariants).values(part.map((r) => ({ itemId: r.id, suffixId: 0, suffixName: null }))).onConflictDoNothing();
      await tx.insert(scanItemSummaries).values(part.map((r) => ({ scanId: scan!.id, marketId, scannedAt, itemId: r.id, suffixId: 0, auctions: r.auctions, quantity: r.quantity, minUnitBuyout: r.price, medianUnitBuyout: Math.round(r.price * 1.1) })));
      // A quarter at the lowest price, the rest a little dearer.
      const levels = part.flatMap((r) => {
        const cheap = Math.max(1, Math.floor(r.quantity / 4));
        const rest = r.quantity - cheap;
        return [{ unitPrice: r.price, quantity: cheap }, ...(rest > 0 ? [{ unitPrice: Math.ceil(r.price * 1.15) + 1, quantity: rest }] : [])].map((l) => ({ scanId: scan!.id, itemId: r.id, suffixId: 0, ...l }));
      });
      await tx.insert(scanPriceLevels).values(levels);
    }
    // What the seed's newest scan lists besides, such as the crates of the favor page.
    const missing = sql`old.scan_id = ${before.rows[0]!.id} AND NOT EXISTS (SELECT 1 FROM auctions.scan_item_summaries n WHERE n.scan_id = ${scan!.id} AND n.item_id = old.item_id)`;
    await tx.execute(sql`
      INSERT INTO auctions.scan_price_levels (scan_id, item_id, suffix_id, unit_price, quantity)
      SELECT ${scan!.id}, old.item_id, old.suffix_id, old.unit_price, old.quantity FROM auctions.scan_price_levels old WHERE ${missing}`);
    await tx.execute(sql`
      INSERT INTO auctions.scan_item_summaries (scan_id, market_id, scanned_at, item_id, suffix_id, auctions, quantity, min_unit_buyout, median_unit_buyout, min_unit_bid)
      SELECT ${scan!.id}, old.market_id, ${scannedAt.toISOString()}, old.item_id, old.suffix_id, old.auctions, old.quantity, old.min_unit_buyout, old.median_unit_buyout, old.min_unit_bid
        FROM auctions.scan_item_summaries old WHERE ${missing}`);
  });
  return rows.length;
}
