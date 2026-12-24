import { ExportRefused } from "./errors.js";
import { EXPORT_LIMITS } from "./limits.js";
import { cleanName, splitSuffix } from "./names.js";
import { Pacer } from "@wow/uploads";
import type { PickedScan } from "./pick-scan.js";
import type { House, Skipped } from "./scan-file.js";

// One row per item variant, in the same terms as the Blizzard feed
// (feed/summarize.ts): asking prices per unit in copper, the median over units,
// bid-only listings counted but without a price.

export interface ScanRow {
  itemId: number;
  suffixId: number;
  auctions: number;
  quantity: number;
  minUnitBuyout: number | null;
  /** The second-cheapest auction's unit buyout. */
  secondUnitBuyout: number | null;
  medianUnitBuyout: number | null;
  minUnitBid: number | null;
  /** Unix seconds, when a later search refreshed the variant; else null. */
  seenAt: number | null;
}

export interface ScanLevel {
  itemId: number;
  suffixId: number;
  unitPrice: number;
  quantity: number;
}

export interface ItemNameReport {
  id: number;
  name: string;
  quality: number | null;
}

export interface ScanSummary {
  rows: ScanRow[];
  levels: ScanLevel[];
  listings: number;
  items: number;
  skipped: Skipped;
  itemNames: ItemNameReport[];
  suffixNames: { id: number; name: string }[];
}

const MAX_INT = 2_147_483_647;

export async function summarizeHouse(house: House, scan: PickedScan, now: number, pacer = new Pacer()): Promise<ScanSummary> {
  pacer.start();
  const skipped: Skipped = { bad: house.skipped.bad, multiBonus: house.skipped.multiBonus, gone: house.skipped.unseen };

  // Group listings by variant: count, then place.
  const starts = new Int32Array(house.variants.length + 1);
  const keep = new Uint8Array(house.count);
  for (let i = 0; i < house.count; i++) {
    if (house.seen[i]! > now + 300) skipped.bad++;
    else if (house.seen[i]! < scan.from) skipped.gone++;
    else {
      keep[i] = 1;
      starts[house.variantOf[i]! + 1]!++;
    }
  }
  for (let v = 0; v < house.variants.length; v++) starts[v + 1]! += starts[v]!;
  const listings = starts[house.variants.length]!;

  if (house.rows > 0 && skipped.bad / house.rows > EXPORT_LIMITS.badShare) {
    throw new ExportRefused("bad_listings", "Too many listings in the file could not be read. The addon may have changed its format.");
  }
  if (listings < EXPORT_LIMITS.minListings) {
    throw new ExportRefused("too_few_listings", `The scan has only ${listings} listings. Do a full scan, type /reload and upload again.`);
  }

  const next = starts.slice(0, house.variants.length);
  const order = new Int32Array(listings);
  for (let i = 0; i < house.count; i++) if (keep[i]) order[next[house.variantOf[i]!]!++] = i;
  if (pacer.due) await pacer.pause();

  const rows: ScanRow[] = [];
  const levels: ScanLevel[] = [];
  const items = new Set<number>();
  for (let v = 0; v < house.variants.length; v++) {
    const from = starts[v]!;
    const to = starts[v + 1]!;
    if (from === to) continue;
    const { itemId, bonusId } = house.variants[v]!;
    items.add(itemId);
    const members = order.subarray(from, to);
    const priced = members.filter((i) => house.unitPrice[i]! > 0).sort((a, b) => house.unitPrice[a]! - house.unitPrice[b]!);

    let quantity = 0;
    let bid = 0;
    let newest = 0;
    for (const i of members) {
      quantity += house.units[i]!;
      if (house.seen[i]! > newest) newest = house.seen[i]!;
      const b = house.unitBid[i]!;
      if (b > 0 && (bid === 0 || b < bid)) bid = b;
    }
    let pricedUnits = 0;
    for (const i of priced) pricedUnits += house.units[i]!;
    const middle = Math.ceil(pricedUnits / 2);
    let seenUnits = 0;
    let median: number | null = null;
    let level: ScanLevel | null = null;
    for (const i of priced) {
      const price = house.unitPrice[i]!;
      const units = house.units[i]!;
      seenUnits += units;
      if (median === null && seenUnits >= middle) median = price;
      if (level && level.unitPrice === price) level.quantity = Math.min(MAX_INT, level.quantity + units);
      else levels.push((level = { itemId, suffixId: bonusId, unitPrice: price, quantity: units }));
    }
    rows.push({
      itemId,
      suffixId: bonusId,
      auctions: members.length,
      quantity: Math.min(MAX_INT, quantity),
      minUnitBuyout: priced.length > 0 ? house.unitPrice[priced[0]!]! : null,
      secondUnitBuyout: priced.length > 1 ? house.unitPrice[priced[1]!]! : null,
      medianUnitBuyout: median,
      minUnitBid: bid > 0 ? bid : null,
      seenAt: newest > scan.at ? newest : null,
    });
    if (pacer.due) await pacer.pause();
  }

  const names = collectNames(house);
  pacer.stop();
  return { rows, levels, listings, items: items.size, skipped, ...names };
}

/** Item and suffix names the file supports, checked and split (ADR-008). */
function collectNames(house: House): Pick<ScanSummary, "itemNames" | "suffixNames"> {
  // A suffix is what a bonus id adds to the name, on every item that has it.
  const endings = new Map<number, Map<string, number>>();
  const named: { itemId: number; bonusId: number; name: string; quality: number | null }[] = [];
  for (const v of house.variants) {
    const name = v.name === null ? null : cleanName(v.name);
    if (name === null) continue;
    named.push({ itemId: v.itemId, bonusId: v.bonusId, name, quality: v.quality });
    if (v.bonusId === 0) continue;
    const split = splitSuffix(name);
    const counts = endings.get(v.bonusId) ?? new Map<string, number>();
    endings.set(v.bonusId, counts);
    const ending = split?.suffix ?? "";
    counts.set(ending, (counts.get(ending) ?? 0) + 1);
  }
  const suffixes = new Map<number, string>();
  for (const [bonusId, counts] of endings) {
    const total = [...counts.values()].reduce((a, b) => a + b, 0);
    const [best, count] = [...counts].sort((a, b) => b[1] - a[1])[0]!;
    if (best && count / total >= 0.8) suffixes.set(bonusId, best);
  }

  const itemNames = new Map<number, ItemNameReport>();
  // A listing without a bonus id has the plain name, so those go first.
  for (const v of named.sort((a, b) => Number(a.bonusId !== 0) - Number(b.bonusId !== 0))) {
    if (itemNames.has(v.itemId)) continue;
    const suffix = suffixes.get(v.bonusId);
    const base = suffix && v.name.endsWith(` ${suffix}`) ? cleanName(v.name.slice(0, -suffix.length - 1)) : v.name;
    if (base) itemNames.set(v.itemId, { id: v.itemId, name: base, quality: v.quality });
  }
  return { itemNames: [...itemNames.values()], suffixNames: [...suffixes].map(([id, name]) => ({ id, name })) };
}
