import { sql } from "drizzle-orm";
import type { Database } from "@wow/db";
import type { GearCharacter, GearSpec, Role } from "./characters.js";
import { copyKey, describeItems, toCopy, type Copy, type GearItem } from "./describe.js";
import { EQUIPMENT_SLOTS, PLACES, type Place } from "./slots.js";

// The gear of a talent spec (ADR-015): what was last worn in it, or the game's
// equipment set the person chose for it, and where each piece is now.

export interface Whereabouts {
  place: Place;
  /** The game's number of the bag or tab. */
  container: number;
  /** The place in it, or the equipment slot. Together they say which copy it is. */
  slot: number;
}

export interface GearPiece {
  /** The game's equipment slot. */
  slot: number;
  item: GearItem;
  /** Where the site last saw it, or null when it is in no place that was seen. */
  where: Whereabouts | null;
}

export interface WornGear {
  from: "last_worn" | "equipment_set";
  setName: string | null;
  seenAt: Date;
  /** In the character window's order. */
  pieces: GearPiece[];
  /** Slots with nothing in them. */
  empty: number[];
  /** Slots an equipment set leaves as they are. */
  ignored: number[];
}

/** Where a spec's gear is stored: the gear last worn, or one of the game's sets. */
interface Source {
  character: GearCharacter;
  role: Role | null;
  partId: number;
  container: number;
  seenAt: Date;
  setName: string | null;
  ignored: number[];
}

interface Piece extends Copy {
  slot: number;
}

interface OwnedCopy extends Copy, Whereabouts {
  characterId: string | null;
  accountId: string | null;
}

/** What each piece of a source is, and which owned copy that is. */
type Matched = Map<Source, { piece: Piece; copy: OwnedCopy | null }[]>;

type Row = Record<string, unknown>;

/** Every spec's gear and set of these characters. */
async function readSources(db: Database, userId: string, characters: readonly GearCharacter[]): Promise<{ worn(c: GearCharacter, s: GearSpec): Source | null; set(c: GearCharacter, name: string, role: Role | null): Source | null }> {
  const found = await db.execute(sql`
    SELECT p.id, p.character_id, p.kind, p.spec_group, p.seen_at, e.set_id, e.name, e.ignored
      FROM gear.parts p LEFT JOIN gear.sets e ON e.part_id = p.id
     WHERE p.user_id = ${userId} AND p.kind IN ('worn', 'sets') AND p.character_id = ANY(${sql.param(characters.map((c) => c.id))}::uuid[])
     ORDER BY e.set_id`);
  const source = (character: GearCharacter, role: Role | null, row: Row | undefined): Source | null =>
    row
      ? {
          character,
          role,
          partId: Number(row.id),
          container: Number(row.set_id ?? 0),
          seenAt: new Date(row.seen_at as string),
          setName: (row.name as string | null) ?? null,
          ignored: (row.ignored as number[] | null) ?? [],
        }
      : null;
  return {
    worn: (c, s) => source(c, s.role, found.rows.find((r) => r.character_id === c.id && r.kind === "worn" && Number(r.spec_group) === s.group)),
    set: (c, name, role) => source(c, role, found.rows.find((r) => r.character_id === c.id && r.kind === "sets" && r.name === name)),
  };
}

/** The gear that counts as each spec's: the chosen set while the game has it, else what was last worn. */
async function specSources(db: Database, userId: string, characters: readonly GearCharacter[]): Promise<Source[]> {
  const read = await readSources(db, userId, characters);
  return characters.flatMap((c) =>
    c.specs.flatMap((s) => (s.chosenSet !== null && s.chosenSetExists ? read.set(c, s.chosenSet, s.role) : read.worn(c, s)) ?? []),
  );
}

async function matchSources(db: Database, userId: string, sources: readonly Source[]): Promise<Matched> {
  if (sources.length === 0) return new Map();
  const rows = await db.execute(sql`
    SELECT i.part_id, i.container, i.slot, i.item_id, i.enchant_id, i.gem_ids, i.bonus_ids, i.link_known
      FROM gear.items i
      JOIN unnest(${sql.param(sources.map((s) => s.partId))}::bigint[], ${sql.param(sources.map((s) => s.container))}::int[]) AS w (part_id, container)
        ON w.part_id = i.part_id AND w.container = i.container`);
  const itemIds = [...new Set(rows.rows.map((r) => Number(r.item_id)))];
  const characters = [...new Set(sources.map((s) => s.character))];
  const owned = await db.execute(sql`
    SELECT o.character_id, o.account_id, o.place, o.container, o.slot, o.item_id, o.enchant_id, o.gem_ids, o.bonus_ids, o.link_known
      FROM gear.owned_items o
     WHERE o.user_id = ${userId} AND o.item_id = ANY(${sql.param(itemIds)}::int[])
       AND (o.character_id = ANY(${sql.param(characters.map((c) => c.id))}::uuid[]) OR o.account_id = ANY(${sql.param(characters.map((c) => c.accountId))}::uuid[]))`);
  const copies = owned.rows.map((r): OwnedCopy => ({
    ...toCopy(r),
    characterId: r.character_id as string | null,
    accountId: r.account_id as string | null,
    place: r.place as Place,
    container: Number(r.container),
    slot: Number(r.slot),
  }));
  return new Map(
    sources.map((source) => {
      const pieces = rows.rows
        .filter((r) => Number(r.part_id) === source.partId && Number(r.container) === source.container)
        .map((r): Piece => ({ ...toCopy(r), slot: Number(r.slot) }));
      const { id, accountId } = source.character;
      return [source, matchPieces(pieces, copies.filter((c) => c.characterId === id || c.accountId === accountId))];
    }),
  );
}

/**
 * Finds the owned copy that is each piece. The same link is best. An item that
 * was enchanted anew since still is that item, and where one of the two is
 * known by its id alone, that has to do. No copy is two pieces: a pair of rings is two.
 */
export function matchPieces(pieces: readonly Piece[], copies: readonly OwnedCopy[]): { piece: Piece; copy: OwnedCopy | null }[] {
  const left = new Set(copies);
  const taken = new Map<Piece, OwnedCopy>();
  const rank = (piece: Piece, copy: OwnedCopy) => PLACES.indexOf(copy.place) * 2 + (copy.place === "equipped" && copy.slot !== piece.slot ? 1 : 0);
  const tests: ((p: Piece, c: OwnedCopy) => boolean)[] = [
    (p, c) => p.linkKnown && c.linkKnown && copyKey(p) === copyKey(c),
    (p, c) => p.linkKnown && c.linkKnown && p.itemId === c.itemId && p.bonusIds.join() === c.bonusIds.join(),
    (p, c) => !(p.linkKnown && c.linkKnown) && p.itemId === c.itemId,
  ];
  for (const same of tests) {
    for (const piece of pieces) {
      if (taken.has(piece)) continue;
      let best: OwnedCopy | null = null;
      for (const copy of left) if (same(piece, copy) && (!best || rank(piece, copy) < rank(piece, best))) best = copy;
      if (!best) continue;
      taken.set(piece, best);
      left.delete(best);
    }
  }
  return pieces.map((piece) => ({ piece, copy: taken.get(piece) ?? null }));
}

const MAIN_HAND = 16;
const OFF_HAND = 17;
const ORDER = new Map<number, number>(EQUIPMENT_SLOTS.map(([slot], i) => [slot, i]));

async function toGear(db: Database, matched: Matched): Promise<Map<Source, WornGear>> {
  const all = [...matched].flatMap(([source, pieces]) => pieces.map((p) => ({ source, ...p })));
  // Of a piece known by its id alone, the owned copy may say more.
  const items = await describeItems(db, all.map(({ piece, copy }) => (piece.linkKnown ? piece : (copy ?? piece))));
  const described = new Map(all.map(({ piece }, i) => [piece, items[i]!]));
  return new Map(
    [...matched].map(([source, pieces]) => {
      const worn = new Set(pieces.map(({ piece }) => piece.slot));
      // A two-hander fills both hands.
      if (pieces.some(({ piece }) => piece.slot === MAIN_HAND && described.get(piece)!.slotCode === "TWOHWEAPON")) worn.add(OFF_HAND);
      const byOrder = (a: number, b: number) => (ORDER.get(a) ?? 99) - (ORDER.get(b) ?? 99);
      return [
        source,
        {
          from: source.setName === null ? "last_worn" : "equipment_set",
          setName: source.setName,
          seenAt: source.seenAt,
          pieces: pieces
            .map(({ piece, copy }) => ({
              slot: piece.slot,
              item: described.get(piece)!,
              where: copy ? { place: copy.place, container: copy.container, slot: copy.slot } : null,
            }))
            .sort((a, b) => byOrder(a.slot, b.slot)),
          empty: EQUIPMENT_SLOTS.map(([slot]) => slot as number).filter((slot) => !worn.has(slot) && !source.ignored.includes(slot)),
          ignored: [...source.ignored].sort(byOrder),
        },
      ];
    }),
  );
}

/** The gear of each of a character's specs; null for one whose gear was never seen. */
export async function getSpecGear(db: Database, userId: string, character: GearCharacter): Promise<{ spec: GearSpec; gear: WornGear | null }[]> {
  const sources = await specSources(db, userId, [character]);
  const gear = await toGear(db, await matchSources(db, userId, sources));
  return character.specs.map((spec) => {
    const source = sources.find((s) => s.role === spec.role);
    return { spec, gear: source ? gear.get(source)! : null };
  });
}

/** One of the game's equipment sets by name, or null when the character has none of that name. */
export async function getSetGear(db: Database, userId: string, character: GearCharacter, name: string): Promise<WornGear | null> {
  const source = (await readSources(db, userId, [character])).set(character, name, null);
  if (!source) return null;
  return (await toGear(db, await matchSources(db, userId, [source]))).get(source)!;
}

/** Which specs use a copy, by copyKey. */
export async function usedBySpecs(db: Database, userId: string, characters: readonly GearCharacter[]): Promise<Map<string, { characterId: string; role: Role }[]>> {
  const matched = await matchSources(db, userId, await specSources(db, userId, characters));
  const used = new Map<string, { characterId: string; role: Role }[]>();
  for (const [source, pieces] of matched) {
    for (const key of new Set(pieces.flatMap(({ copy }) => (copy ? [copyKey(copy)] : [])))) {
      used.set(key, [...(used.get(key) ?? []), { characterId: source.character.id, role: source.role! }]);
    }
  }
  return used;
}
