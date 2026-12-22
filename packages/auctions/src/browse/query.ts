import { sql, type SQL } from "drizzle-orm";
import type { Database } from "@wow/db";
import type { BlizzardSnapshot } from "../blizzard-queries.js";
import { itemLabel, normalizeQuery } from "../queries.js";
import { newestSnapshot, toComparison, type Comparison } from "./comparison.js";
import { RANKING } from "./ranking.js";

// Browsing the whole auction house (ADR-006): one row per item of a market's
// newest Blizzard snapshot, filtered, sorted and paged in one statement. The
// statement sees one state of the database, so a feed run replacing the item
// totals at the same moment never yields an empty or mixed page. Everything is
// read through the live_* views and every result is bounded.
//
// To add something to sort or filter by, add it to `listed` and to ORDERS or
// `conditions`; pages and tools share this one query.

export const BROWSE_LIMITS = { pageSizeDefault: 50, pageSizeMax: 100, pageMax: 1000 } as const;

export const BROWSE_SORTS = ["name", "price", "median", "listed", "change", "gap"] as const;
export type BrowseSortKey = (typeof BROWSE_SORTS)[number];
export interface BrowseSort {
  by: BrowseSortKey;
  descending: boolean;
}

/** An item class, optionally one of its subclasses, or the items without a known class. */
export type CategoryFilter = { classId: number; subclassId: number | null } | "none";

export interface BrowseFilters {
  /** Part of a name, or an item id. */
  query?: string;
  category?: CategoryFilter | null;
  qualities?: number[];
  /** Required character level. An item that needs none counts as 0. */
  levelMin?: number | null;
  levelMax?: number | null;
  /** Lowest asking price per unit, in copper. */
  priceMin?: number | null;
  priceMax?: number | null;
  /** Units listed. */
  quantityMin?: number | null;
  /** Percent, up or down. */
  changeMin?: number | null;
}

export interface BrowseRow {
  itemId: number;
  name: string;
  nameKnown: boolean;
  quality: number | null;
  category: string | null;
  subcategory: string | null;
  requiredLevel: number | null;
  variants: number;
  auctions: number;
  quantity: number;
  /** Lowest unit buyout of any variant. */
  minUnitBuyout: number | null;
  /** Median over the units of all variants. */
  medianUnitBuyout: number | null;
  /** The variant with the most auctions, which change and gap are about. */
  leadSuffixId: number;
  /** Its name, once an upload has named the suffix on any item. */
  leadSuffixName: string | null;
  /** Its third-cheapest auction, now and in the compared snapshot. */
  thirdUnitBuyout: number | null;
  thirdUnitBuyoutBefore: number | null;
  /** Percent, one decimal; null without a comparison or with too few auctions. */
  change: number | null;
  /** How far the third-cheapest auction is below the middle one, in percent. */
  gap: number | null;
  /** Fewer auctions than the ranking rule needs: sorted last by price. */
  thin: boolean;
}

export interface BrowseResult {
  snapshot: BlizzardSnapshot;
  /** What `change` compares with, or null when no snapshot is close enough to a day older. */
  comparison: Comparison | null;
  rows: BrowseRow[];
  /** Items that match the filters. */
  total: number;
  page: number;
  pages: number;
  /** Items that match apart from a category, level or quality nobody knows. */
  unknown: number;
}

const int = (value: number): number => Math.min(2_147_483_647, Math.max(0, Math.trunc(value)));
const copper = (value: number): number => Math.min(Number.MAX_SAFE_INTEGER, Math.max(0, Math.trunc(value)));
const given = (value: number | null | undefined): value is number => typeof value === "number" && Number.isFinite(value);

/** A filter on something about an item that nobody may know. */
interface FactFilter {
  matches: SQL;
  unknown: SQL;
}

/** The filters as SQL: those every listed item can answer, and those that need a fact about it. */
function conditions(filters: BrowseFilters): { plain: SQL[]; facts: FactFilter[] } {
  const plain: SQL[] = [];
  const facts: FactFilter[] = [];

  const query = normalizeQuery(filters.query ?? "");
  if (query) {
    const pattern = `%${query.replace(/[\\%_]/g, (c) => `\\${c}`)}%`;
    plain.push(sql`(name ILIKE ${pattern} OR item_id = ${/^\d{1,9}$/.test(query) ? Number(query) : -1})`);
  }
  if (given(filters.priceMin)) plain.push(sql`min_unit_buyout >= ${copper(filters.priceMin)}`);
  if (given(filters.priceMax)) plain.push(sql`min_unit_buyout <= ${copper(filters.priceMax)}`);
  if (given(filters.quantityMin)) plain.push(sql`quantity >= ${int(filters.quantityMin)}`);
  if (given(filters.changeMin)) plain.push(sql`abs(change) >= ${Math.abs(filters.changeMin)}::float8`);

  if (filters.category === "none") plain.push(sql`class_id IS NULL`);
  else if (filters.category) {
    const { classId, subclassId } = filters.category;
    const inClass = sql`class_id = ${int(classId)}`;
    facts.push({ matches: subclassId === null ? inClass : sql`${inClass} AND subclass_id = ${int(subclassId)}`, unknown: sql`class_id IS NULL` });
  }
  if (given(filters.levelMin) || given(filters.levelMax)) {
    const from = given(filters.levelMin) ? int(filters.levelMin) : 0;
    const to = given(filters.levelMax) ? int(filters.levelMax) : int(Infinity);
    facts.push({ matches: sql`required_level BETWEEN ${from} AND ${to}`, unknown: sql`required_level IS NULL` });
  }
  if (filters.qualities?.length) {
    facts.push({ matches: sql`quality IN ${filters.qualities.slice(0, 8).map(int)}`, unknown: sql`quality IS NULL` });
  }
  return { plain, facts };
}

const all = (parts: SQL[]): SQL => (parts.length ? sql.join(parts, sql` AND `) : sql`true`);
const any = (parts: SQL[]): SQL => (parts.length ? sql`(${sql.join(parts, sql` OR `)})` : sql`false`);

// In a price order, items with too few auctions to trust come after the rest
// (RANKING). Change and gap are null for them, so NULLS LAST does the same.
const ORDERS: Record<BrowseSortKey, (direction: SQL) => SQL> = {
  name: (d) => sql`lower(name) ${d} NULLS LAST`,
  price: (d) => sql`thin, min_unit_buyout ${d} NULLS LAST`,
  median: (d) => sql`thin, median_unit_buyout ${d} NULLS LAST`,
  listed: (d) => sql`quantity ${d}`,
  change: (d) => sql`change ${d} NULLS LAST, auctions DESC`,
  gap: (d) => sql`gap ${d} NULLS LAST, auctions DESC`,
};

const num = (v: unknown): number => Number(v);
const numOrNull = (v: unknown): number | null => (v === null || v === undefined ? null : Number(v));
const textOrNull = (v: unknown): string | null => (typeof v === "string" ? v : null);

/** One page of the market's newest Blizzard data, or null when it has none. */
export async function browseAuctions(
  db: Database,
  input: { marketId: number; filters?: BrowseFilters; sort: BrowseSort; page?: number; pageSize?: number },
): Promise<BrowseResult | null> {
  const size = Math.min(BROWSE_LIMITS.pageSizeMax, Math.max(1, Math.trunc(input.pageSize ?? BROWSE_LIMITS.pageSizeDefault)));
  const page = Math.min(BROWSE_LIMITS.pageMax, Math.max(1, Math.trunc(input.page ?? 1)));
  const { plain, facts } = conditions(input.filters ?? {});
  // Left out only because something is unknown: no filter says no, and at least one cannot say.
  const cannotSay = facts.map((f) => f.unknown);
  const noneSaysNo = [...plain, ...facts.map((f) => sql`(${f.matches} OR ${f.unknown})`)];
  const order = sql`${ORDERS[input.sort.by](input.sort.descending ? sql`DESC` : sql`ASC`)}, item_id`;

  const result = await db.execute(sql`
    WITH head AS MATERIALIZED (${newestSnapshot(input.marketId)}),
    listed AS MATERIALIZED (
      SELECT t.item_id, coalesce(i.name, n.name) AS name, coalesce(i.quality, n.quality) AS quality,
             d.item_class_id AS class_id, d.item_class AS class, d.item_subclass_id AS subclass_id, d.item_subclass AS subclass,
             CASE WHEN d.item_id IS NOT NULL THEN coalesce(d.required_level, 0) END AS required_level,
             t.variants, t.auctions, t.quantity, t.min_unit_buyout, t.median_unit_buyout, t.lead_suffix_id,
             t.third_unit_buyout, was.third_unit_buyout AS third_before,
             round((t.third_unit_buyout::float8 / was.third_unit_buyout - 1) * 1000) / 10 AS change,
             round((1 - t.third_unit_buyout::float8 / t.middle_unit_buyout) * 1000) / 10 AS gap,
             t.auctions < ${RANKING.minAuctions} AS thin
        FROM auctions.live_api_item_totals t
        LEFT JOIN auctions.items i ON i.id = t.item_id
        LEFT JOIN auctions.live_api_item_names n ON n.item_id = t.item_id AND n.found
        LEFT JOIN auctions.live_api_item_details d ON d.item_id = t.item_id
        LEFT JOIN auctions.live_api_item_prices was
          ON was.snapshot_id = (SELECT compared_id FROM head) AND was.item_id = t.item_id AND was.suffix_id = t.lead_suffix_id
       WHERE t.snapshot_id = (SELECT id FROM head)
    ),
    matching AS MATERIALIZED (SELECT * FROM listed WHERE ${all([...plain, ...facts.map((f) => f.matches)])}),
    pages AS (SELECT count(*)::int AS total, greatest(1, ceil(count(*) / ${size}::float8))::int AS pages FROM matching),
    page AS (
      SELECT row_number() OVER (ORDER BY ${order}) AS n, matching.* FROM matching
       ORDER BY n LIMIT ${size} OFFSET (least(${page}::int, (SELECT pages FROM pages)) - 1) * ${size}
    )
    SELECT head.id, head.fetched_at, head.data_at, head.compared_at, pages.total, pages.pages,
           ${facts.length ? sql`(SELECT count(*)::int FROM listed WHERE ${all(noneSaysNo)} AND ${any(cannotSay)})` : sql`0`} AS unknown,
           page.*,
           (SELECT max(v.suffix_name) FROM auctions.item_variants v
             WHERE v.suffix_id = page.lead_suffix_id AND v.suffix_name IS NOT NULL) AS lead_suffix_name
      FROM head CROSS JOIN pages LEFT JOIN page ON true
     ORDER BY page.n`);

  const head = result.rows[0];
  if (!head) return null;
  const at = new Date(head.data_at as string);
  const pages = num(head.pages);
  return {
    snapshot: { id: num(head.id), fetchedAt: new Date(head.fetched_at as string), dataAt: at },
    comparison: toComparison(at, head.compared_at),
    total: num(head.total),
    page: Math.min(page, pages),
    pages,
    unknown: num(head.unknown),
    rows: result.rows
      .filter((row) => row.item_id !== null)
      .map((row) => {
        const itemId = num(row.item_id);
        const name = textOrNull(row.name);
        return {
          itemId,
          name: name ?? itemLabel(itemId),
          nameKnown: name !== null,
          quality: numOrNull(row.quality),
          category: textOrNull(row.class),
          subcategory: textOrNull(row.subclass),
          requiredLevel: numOrNull(row.required_level),
          variants: num(row.variants),
          auctions: num(row.auctions),
          quantity: num(row.quantity),
          minUnitBuyout: numOrNull(row.min_unit_buyout),
          medianUnitBuyout: numOrNull(row.median_unit_buyout),
          leadSuffixId: num(row.lead_suffix_id),
          leadSuffixName: textOrNull(row.lead_suffix_name),
          thirdUnitBuyout: numOrNull(row.third_unit_buyout),
          thirdUnitBuyoutBefore: numOrNull(row.third_before),
          change: numOrNull(row.change),
          gap: numOrNull(row.gap),
          thin: row.thin === true,
        };
      }),
  };
}
