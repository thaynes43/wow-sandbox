import { sql, type SQL } from "drizzle-orm";
import { groupCategories, itemFact, joinItemFacts, normalizeQuery, suffixName, type AuctionCategory, type CategoryFilter } from "@wow/auctions";
import type { Database } from "@wow/db";
import type { GearCharacter, Role } from "./characters.js";
import { copyKey, describeItems, toCopy, type GearItem } from "./describe.js";
import { usedBySpecs } from "./spec-gear.js";
import { FITS, type Place, type SlotFilter } from "./slots.js";

// Everything people own and where it is (ADR-015): one row per item, with
// copies that differ by enchant, gems or suffix apart, filtered and paged in
// one statement.

export const OWNED_LIMITS = { pageSizeDefault: 50, pageSizeMax: 100, pageMax: 1000 } as const;

export interface OwnedFilters {
  place?: Place;
  /** Words of a name or suffix, all of them, or an item id. */
  query?: string;
  /** What fits an equipment slot. */
  slot?: SlotFilter;
  category?: CategoryFilter | null;
}

/** Where some of it is. */
export interface OwnedPlace {
  /** Null in the account bank, which all characters of the account share. */
  characterId: string | null;
  place: Place;
  /** The game's numbers of the bags or tabs it is in. */
  containers: number[];
  /** The equipment slots it is in, when it is equipped. */
  slots: number[];
  count: number;
  /** Null where the addon does not say. */
  bound: boolean | null;
  /** It is a bag, and in use as one. */
  asBag: boolean;
}

export interface OwnedRow {
  item: GearItem;
  /** All of it together. */
  count: number;
  places: OwnedPlace[];
  /** The specs whose gear it is part of. */
  usedBy: { characterId: string; role: Role }[];
}

export interface OwnedPage {
  rows: OwnedRow[];
  /** Different items that match. */
  total: number;
  /** The page given: the last one when a later one was asked for. */
  page: number;
  pages: number;
}

/** What these characters own, the best first: by quality, item level and name. */
export async function listOwnedItems(
  db: Database,
  input: { userId: string; characters: readonly GearCharacter[]; filters?: OwnedFilters; page?: number; pageSize?: number },
): Promise<OwnedPage> {
  const { userId, characters, filters = {} } = input;
  const size = Math.min(OWNED_LIMITS.pageSizeMax, Math.max(1, Math.trunc(input.pageSize ?? OWNED_LIMITS.pageSizeDefault)));
  const page = Math.min(OWNED_LIMITS.pageMax, Math.max(1, Math.trunc(input.page ?? 1)));
  const [result, used] = await Promise.all([
    db.execute(sql`
      WITH mine AS MATERIALIZED (
        SELECT o.*, (o.place <> 'equipped' AND o.slot = 0) AS as_bag FROM gear.owned_items o
         WHERE o.user_id = ${userId} ${filters.place ? sql`AND o.place = ${filters.place}` : sql``}
           AND ${ofCharacters(characters)}
      ), kinds AS (
        SELECT item_id, enchant_id, gem_ids, bonus_ids, sum(count)::bigint AS count, bool_and(link_known) AS link_known FROM mine GROUP BY 1, 2, 3, 4
      ), named AS (
        SELECT k.*, ${itemFact.name} AS name, ${itemFact.quality} AS quality, ${itemFact.classId} AS class_id, ${itemFact.subclassId} AS subclass_id,
               ${itemFact.slot} AS worn_in, ${itemFact.itemLevel} AS item_level, (${suffixOf(sql`k.bonus_ids`)}) AS suffix
          FROM kinds k ${joinItemFacts(sql`k.item_id`)}
      ), matching AS MATERIALIZED (SELECT * FROM named WHERE ${conditions(filters)}),
      pages AS (SELECT count(*)::int AS total, greatest(1, ceil(count(*) / ${size}::float8))::int AS pages FROM matching),
      page AS (
        SELECT row_number() OVER (ORDER BY quality DESC NULLS LAST, item_level DESC NULLS LAST, lower(name) NULLS LAST, item_id, enchant_id NULLS FIRST, gem_ids, bonus_ids) AS n, matching.*
          FROM matching ORDER BY n LIMIT ${size} OFFSET (least(${page}::int, (SELECT pages FROM pages)) - 1) * ${size}
      )
      SELECT pages.total, pages.pages, page.item_id, page.enchant_id, page.gem_ids, page.bonus_ids, page.link_known, page.count,
             (SELECT json_agg(w) FROM (
                SELECT m.character_id, m.place, m.bound, m.as_bag, sum(m.count)::bigint AS count,
                       array_agg(DISTINCT m.container ORDER BY m.container) AS containers, array_agg(DISTINCT m.slot ORDER BY m.slot) AS slots
                  FROM mine m
                 WHERE m.item_id = page.item_id AND m.enchant_id IS NOT DISTINCT FROM page.enchant_id AND m.gem_ids = page.gem_ids AND m.bonus_ids = page.bonus_ids
                 GROUP BY 1, 2, 3, 4 ORDER BY 1 NULLS LAST, 2 DESC, 4, 3) w) AS places
        FROM pages LEFT JOIN page ON true ORDER BY page.n`),
    usedBySpecs(db, userId, characters),
  ]);
  const head = result.rows[0]!;
  const rows = result.rows.filter((r) => r.item_id !== null);
  const items = await describeItems(db, rows.map(toCopy));
  return {
    total: Number(head.total),
    pages: Number(head.pages),
    page: Math.min(page, Number(head.pages)),
    rows: rows.map((row, i) => ({
      item: items[i]!,
      count: Number(row.count),
      places: (row.places as Record<string, unknown>[]).map((p) => ({
        characterId: (p.character_id as string | null) ?? null,
        place: p.place as Place,
        containers: p.place === "equipped" ? [] : (p.containers as number[]),
        slots: p.place === "equipped" ? (p.slots as number[]) : [],
        count: Number(p.count),
        bound: (p.bound as boolean | null) ?? null,
        asBag: p.as_bag === true,
      })),
      usedBy: used.get(copyKey(toCopy(row))) ?? [],
    })),
  };
}

/** Rows `o` of gear.owned_items that are these characters' or in their accounts' banks. */
const ofCharacters = (characters: readonly GearCharacter[]): SQL => sql`
  (o.character_id = ANY(${sql.param(characters.map((c) => c.id))}::uuid[]) OR o.account_id = ANY(${sql.param(characters.map((c) => c.accountId))}::uuid[]))`;

/** The categories of what these characters own, for the filter. `items` counts different items, wherever they are. */
export async function listOwnedCategories(
  db: Database,
  { userId, characters }: { userId: string; characters: readonly GearCharacter[] },
): Promise<{ categories: AuctionCategory[]; uncategorized: number }> {
  const result = await db.execute(sql`
    SELECT f.class_id, max(f.class) AS class, f.subclass_id, max(f.subclass) AS subclass, count(*)::int AS items FROM (
      SELECT ${itemFact.classId} AS class_id, ${itemFact.class} AS class, ${itemFact.subclassId} AS subclass_id, ${itemFact.subclass} AS subclass
        FROM (SELECT DISTINCT o.item_id FROM gear.owned_items o WHERE o.user_id = ${userId} AND ${ofCharacters(characters)}) own
             ${joinItemFacts(sql`own.item_id`)}
    ) f
     GROUP BY f.class_id, f.subclass_id
     ORDER BY f.class_id, f.subclass_id
     LIMIT 500`);
  return groupCategories(result.rows);
}

/** What the first bonus id that has a name is called. */
const suffixOf = (bonusIds: SQL): SQL => sql`
  SELECT b.name FROM (SELECT u.n, ${suffixName(sql`u.id`)} AS name FROM unnest(${bonusIds}) WITH ORDINALITY AS u (id, n)) b
   WHERE b.name IS NOT NULL ORDER BY b.n LIMIT 1`;

function conditions(filters: OwnedFilters): SQL {
  const all: SQL[] = [];
  const query = normalizeQuery(filters.query ?? "");
  if (/^\d{1,9}$/.test(query)) all.push(sql`item_id = ${Number(query)}`);
  else {
    for (const word of query.split(" ").filter(Boolean)) {
      all.push(sql`concat_ws(' ', name, suffix) ILIKE ${`%${word.replace(/[\\%_]/g, (c) => `\\${c}`)}%`}`);
    }
  }
  if (filters.slot) all.push(sql`worn_in = ANY(${sql.param([...FITS[filters.slot]])}::text[])`);
  if (filters.category === "none") all.push(sql`class_id IS NULL`);
  else if (filters.category) {
    all.push(sql`class_id = ${filters.category.classId}`);
    if (filters.category.subclassId !== null) all.push(sql`subclass_id = ${filters.category.subclassId}`);
  }
  return all.length > 0 ? sql.join(all, sql` AND `) : sql`true`;
}

/**
 * Every item anybody has here, for the auction feed to look up what it does.
 * Ids only, each once, what people wear before what they only keep.
 */
export async function getGearItemIds(db: Database, limit = 5_000): Promise<number[]> {
  const result = await db.execute(sql`
    SELECT i.item_id FROM gear.items i JOIN gear.parts p ON p.id = i.part_id
     GROUP BY i.item_id ORDER BY min(CASE WHEN p.kind IN ('equipped', 'worn', 'sets') THEN 0 ELSE 1 END), i.item_id
     LIMIT ${Math.max(0, Math.trunc(limit))}`);
  return result.rows.map((r) => Number(r.item_id));
}
