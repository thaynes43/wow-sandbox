import { sql, type SQL } from "drizzle-orm";
import type { Database } from "@wow/db";
import { FileRefused } from "@wow/uploads";
import { GEAR_LIMITS } from "./limits.js";
import type { Ledger, LedgerPart } from "./ledger/read-ledger.js";

// Puts a file into the store (ADR-015): only the latest of each part is kept,
// and a part replaces the stored one only when it was seen later. Whatever the
// file leaves out stays as it is.

export interface Stored {
  /** Characters in the file. */
  characters: number;
  /** Parts, or facts about a character, that were newer than the stored ones. */
  parts: number;
  /** Items in those parts. */
  items: number;
}

type Tx = Pick<Database, "execute">;
type Row = Record<string, unknown>;
const ROWS_PER_INSERT = 5_000;

const at = (seconds: number) => new Date(seconds * 1000).toISOString();

/** `rows` as a table inside a query: one JSON parameter, however many there are. */
const rowsOf = (rows: readonly Row[], columns: SQL): SQL => sql`json_to_recordset(${JSON.stringify(rows)}::json) AS r (${columns})`;

export async function storeLedger(db: Database, input: { userId: string; ledger: Ledger }): Promise<Stored> {
  const { userId, ledger } = input;
  return db.transaction(async (tx) => {
    // One upload of a person at a time: two at once would each miss what the
    // other adds. Rows that only refer to the person are not held up.
    await tx.execute(sql`SELECT 1 FROM public.users WHERE id = ${userId} FOR NO KEY UPDATE`);
    const accountId = await accountOf(tx, userId, ledger);
    const newer = await storeCharacters(tx, userId, accountId, ledger);
    const ids = await characterIds(tx, userId, ledger);

    const parts: OwnedPart[] = ledger.characters.flatMap((c) => c.parts.map((part) => ({ owner: { character_id: ids.get(c.guid)!, account_id: null }, part })));
    if (ledger.accountBank) parts.push({ owner: { character_id: null, account_id: accountId }, part: ledger.accountBank });
    const stored = await storeParts(tx, userId, parts);
    return { characters: ledger.characters.length, parts: newer + stored.parts, items: stored.items };
  });
}

const guidsOf = (ledger: Ledger) => sql.param(ledger.characters.map((c) => c.guid));

/**
 * The game account the file is from. The file does not name it, so its
 * characters do: those the site knows say which account it is, and if they
 * belong to several, these were one account all along.
 */
async function accountOf(tx: Tx, userId: string, ledger: Ledger): Promise<string> {
  const known = await tx.execute(sql`
    SELECT a.id FROM gear.accounts a
     WHERE a.user_id = ${userId}
       AND EXISTS (SELECT 1 FROM gear.characters c WHERE c.account_id = a.id AND c.guid = ANY(${guidsOf(ledger)}::text[]))
     ORDER BY a.created_at, a.id`);
  const [first, ...others] = known.rows.map((r) => String(r.id));
  if (!first) {
    const made = await tx.execute(sql`INSERT INTO gear.accounts (user_id) VALUES (${userId}) RETURNING id`);
    return String(made.rows[0]!.id);
  }
  if (others.length > 0) {
    const all = sql.param([first, ...others]);
    await tx.execute(sql`UPDATE gear.characters SET account_id = ${first} WHERE account_id = ANY(${all}::uuid[])`);
    // One account has one bank: the one seen last.
    await tx.execute(sql`
      DELETE FROM gear.parts WHERE account_id = ANY(${all}::uuid[])
         AND id NOT IN (SELECT id FROM gear.parts WHERE account_id = ANY(${all}::uuid[]) ORDER BY seen_at DESC, id LIMIT 1)`);
    await tx.execute(sql`UPDATE gear.parts SET account_id = ${first} WHERE account_id = ANY(${all}::uuid[])`);
    await tx.execute(sql`DELETE FROM gear.accounts WHERE id = ANY(${sql.param(others)}::uuid[])`);
  }
  return first;
}

/** Writes the facts about each character that are newer than the stored ones. Returns how many characters that was. */
async function storeCharacters(tx: Tx, userId: string, accountId: string, ledger: Ledger): Promise<number> {
  const rows = ledger.characters.map((c) => ({
    guid: c.guid,
    name: c.name,
    surname: c.surname,
    class: c.class,
    race: c.race,
    faction: c.faction,
    level: c.level,
    money: c.money,
    spec_count: c.specCount,
    active_spec: c.activeSpec,
    seen_at: at(c.seenAt),
  }));
  const written = await tx.execute(sql`
    INSERT INTO gear.characters AS c
           (user_id, account_id, guid, name, surname, class, race, faction, level, money, spec_count, active_spec, seen_at)
    SELECT ${userId}::uuid, ${accountId}::uuid, r.*
      FROM ${rowsOf(rows, sql`guid text, name text, surname text, class text, race text, faction text, level smallint, money bigint, spec_count smallint, active_spec smallint, seen_at timestamptz`)}
    ON CONFLICT (user_id, guid) DO UPDATE
       SET name = coalesce(excluded.name, c.name),
           -- Left out when there is none, so it goes with the name.
           surname = CASE WHEN excluded.name IS NULL THEN c.surname ELSE excluded.surname END,
           class = coalesce(excluded.class, c.class), race = coalesce(excluded.race, c.race),
           faction = coalesce(excluded.faction, c.faction), level = coalesce(excluded.level, c.level),
           money = coalesce(excluded.money, c.money), spec_count = coalesce(excluded.spec_count, c.spec_count),
           active_spec = coalesce(excluded.active_spec, c.active_spec), seen_at = excluded.seen_at
     WHERE excluded.seen_at > c.seen_at
    RETURNING id, guid`);
  const count = await tx.execute(sql`SELECT count(*)::int AS n FROM gear.characters WHERE user_id = ${userId}`);
  if (Number(count.rows[0]!.n) > GEAR_LIMITS.characters) {
    throw new FileRefused("too_many_characters", `With this file you would have more than ${GEAR_LIMITS.characters} characters here, which is the most the site keeps for one person. Nothing was stored.`);
  }
  // Talents have no time of their own; they are as of the character's.
  const newer = new Map(written.rows.map((r) => [String(r.guid), String(r.id)]));
  const specs = ledger.characters.flatMap((c) =>
    newer.has(c.guid) ? Object.entries(c.trees).map(([group, trees]) => ({ character_id: newer.get(c.guid)!, spec_group: Number(group), trees })) : [],
  );
  if (specs.length > 0) {
    await tx.execute(sql`
      INSERT INTO gear.specs (character_id, user_id, spec_group, trees)
      SELECT r.character_id, ${userId}::uuid, r.spec_group, r.trees
        FROM ${rowsOf(specs, sql`character_id uuid, spec_group smallint, trees jsonb`)}
      ON CONFLICT (character_id, spec_group) DO UPDATE SET trees = excluded.trees`);
  }
  return newer.size;
}

async function characterIds(tx: Tx, userId: string, ledger: Ledger): Promise<Map<string, string>> {
  const found = await tx.execute(sql`SELECT guid, id FROM gear.characters WHERE user_id = ${userId} AND guid = ANY(${guidsOf(ledger)}::text[])`);
  return new Map(found.rows.map((r) => [String(r.guid), String(r.id)]));
}

interface OwnedPart {
  owner: { character_id: string | null; account_id: string | null };
  part: LedgerPart;
}
const keyOf = (characterId: unknown, kind: unknown, group: unknown) => `${characterId ?? ""} ${String(kind)} ${String(group)}`;

async function storeParts(tx: Tx, userId: string, parts: OwnedPart[]): Promise<{ parts: number; items: number }> {
  if (parts.length === 0) return { parts: 0, items: 0 };
  const rows = parts.map(({ owner, part }) => ({ ...owner, kind: part.kind, spec_group: part.group, seen_at: at(part.at) }));
  // Only the parts that are newer come back. Their old content goes, whole.
  const written = await tx.execute(sql`
    INSERT INTO gear.parts AS p (user_id, character_id, account_id, kind, spec_group, seen_at)
    SELECT ${userId}::uuid, r.* FROM ${rowsOf(rows, sql`character_id uuid, account_id uuid, kind text, spec_group smallint, seen_at timestamptz`)}
    ON CONFLICT ON CONSTRAINT parts_one_of_each DO UPDATE SET seen_at = excluded.seen_at, stored_at = now()
     WHERE excluded.seen_at > p.seen_at
    RETURNING id, character_id, kind, spec_group`);
  if (written.rows.length === 0) return { parts: 0, items: 0 };
  const ids = sql.param(written.rows.map((r) => Number(r.id)));
  for (const table of [sql`gear.items`, sql`gear.containers`, sql`gear.sets`]) await tx.execute(sql`DELETE FROM ${table} WHERE part_id = ANY(${ids}::bigint[])`);

  const byKey = new Map(parts.map(({ owner, part }) => [keyOf(owner.character_id, part.kind, part.group), part]));
  const newer = written.rows.map((r) => ({ id: Number(r.id), part: byKey.get(keyOf(r.character_id, r.kind, r.spec_group))! }));

  const items = newer.flatMap(({ id, part }) =>
    part.items.map((i) => ({
      part_id: id,
      container: i.container,
      slot: i.slot,
      item_id: i.itemId,
      enchant_id: i.enchantId,
      gem_ids: `{${i.gemIds.join(",")}}`,
      bonus_ids: `{${i.bonusIds.join(",")}}`,
      count: i.count,
      bound: i.bound,
      link_known: i.linkKnown,
    })),
  );
  for (let i = 0; i < items.length; i += ROWS_PER_INSERT) {
    await tx.execute(sql`
      INSERT INTO gear.items (part_id, container, slot, item_id, enchant_id, gem_ids, bonus_ids, count, bound, link_known)
      SELECT r.part_id, r.container, r.slot, r.item_id, r.enchant_id, r.gem_ids::int[], r.bonus_ids::int[], r.count, r.bound, r.link_known
        FROM ${rowsOf(items.slice(i, i + ROWS_PER_INSERT), sql`part_id bigint, container int, slot smallint, item_id int, enchant_id int, gem_ids text, bonus_ids text, count int, bound boolean, link_known boolean`)}`);
  }
  const containers = newer.flatMap(({ id, part }) => part.containers.map((c) => ({ part_id: id, container: c.id, slots: c.slots })));
  if (containers.length > 0) {
    await tx.execute(sql`
      INSERT INTO gear.containers (part_id, container, slots)
      SELECT r.* FROM ${rowsOf(containers, sql`part_id bigint, container smallint, slots smallint`)}`);
  }
  const sets = newer.flatMap(({ id, part }) => part.sets.map((s) => ({ part_id: id, set_id: s.id, name: s.name, ignored: `{${s.ignored.join(",")}}` })));
  if (sets.length > 0) {
    await tx.execute(sql`
      INSERT INTO gear.sets (part_id, set_id, name, ignored)
      SELECT r.part_id, r.set_id, r.name, r.ignored::smallint[] FROM ${rowsOf(sets, sql`part_id bigint, set_id int, name text, ignored text`)}`);
  }
  return { parts: newer.length, items: items.length };
}
