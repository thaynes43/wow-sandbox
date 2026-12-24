import { sql } from "drizzle-orm";
import type { Database } from "@wow/db";
import type { SpecGroup, TalentTree } from "./ledger/read-ledger.js";
import { PLACES, type Place } from "./slots.js";

// A person's own characters (ADR-015). Every function takes the user's id and
// touches only that user's rows. Callers take the id from the session or the
// agent's token, never from what someone sent.

export type Role = "main" | "off";

/** A place that was seen. An empty one was seen too; one nobody opened has no entry. */
export interface SeenPart {
  seenAt: Date;
  /** Items in it; a stack is one, and the bags themselves don't count. */
  items: number;
  /** Room in all its bags or tabs together. Null for what is worn. */
  slots: number | null;
}

export interface GearSpec {
  /** The game's number: 1 is its primary tab, 2 its secondary. */
  group: SpecGroup;
  role: Role;
  /** Null until seen. */
  trees: TalentTree[] | null;
  /** When the gear last worn in this spec was seen; null when it never was. */
  wornAt: Date | null;
  /** The game's equipment set the person chose in place of the gear last worn. */
  chosenSet: string | null;
  /** False when the game no longer has a set of that name. */
  chosenSetExists: boolean;
}

export interface GearCharacter {
  /** The site's own id. The game's stays in the database. */
  id: string;
  /** The game account it is on, which has the account bank. For queries, not for showing. */
  accountId: string;
  name: string | null;
  surname: string | null;
  /** The game's word: "PALADIN". */
  class: string | null;
  race: string | null;
  faction: string | null;
  level: number | null;
  /** Copper. */
  money: number | null;
  /** When the character was last played with the addon on. */
  lastPlayed: Date;
  /** Null when the addon does not say. */
  specCount: number | null;
  activeSpec: SpecGroup | null;
  /** False: nobody chose a main spec, so it is the game's primary. */
  mainChosen: boolean;
  /** The main spec, then the off spec when there is one. */
  specs: GearSpec[];
  /** Null for a place that was never seen. */
  places: Record<Place, SeenPart | null>;
  /** The game's equipment sets by name, and when they were read. Null: never. */
  sets: { seenAt: Date; names: string[] } | null;
  /** When the site last stored items of it. A list of them is the same only while this is. */
  storedAt: Date;
}

type Row = Record<string, unknown>;
const text = (v: unknown): string | null => (typeof v === "string" ? v : null);
const int = (v: unknown): number | null => (v === null || v === undefined ? null : Number(v));

/** The person's characters, the one played last first. At most GEAR_LIMITS.characters. */
export async function listGearCharacters(db: Database, userId: string): Promise<GearCharacter[]> {
  const result = await db.execute(sql`
    SELECT c.*,
           (SELECT json_agg(json_build_object('kind', p.kind, 'group', p.spec_group, 'seenAt', p.seen_at, 'storedAt', p.stored_at,
                                              'items', (SELECT count(*) FROM gear.items i WHERE i.part_id = p.id AND (p.kind = 'equipped' OR i.slot > 0)),
                                              'slots', (SELECT sum(b.slots) FROM gear.containers b WHERE b.part_id = p.id)))
              FROM gear.parts p WHERE p.user_id = c.user_id AND (p.character_id = c.id OR p.account_id = c.account_id)) AS parts,
           (SELECT json_agg(json_build_object('group', s.spec_group, 'trees', s.trees, 'set', s.set_name))
              FROM gear.specs s WHERE s.character_id = c.id) AS specs,
           (SELECT json_agg(e.name ORDER BY e.set_id)
              FROM gear.sets e JOIN gear.parts p ON p.id = e.part_id WHERE p.character_id = c.id) AS sets
      FROM gear.characters c
     WHERE c.user_id = ${userId}
     ORDER BY c.seen_at DESC, c.id`);
  return result.rows.map(toCharacter);
}

interface PartRow {
  kind: string;
  group: number;
  seenAt: string;
  storedAt: string;
  items: number;
  slots: number | null;
}
interface SpecRow {
  group: number;
  trees: TalentTree[] | null;
  set: string | null;
}

function toCharacter(row: Row): GearCharacter {
  const parts = (row.parts ?? []) as PartRow[];
  const specRows = (row.specs ?? []) as SpecRow[];
  const setNames = (row.sets ?? []) as string[];
  const part = (kind: string, group = 0) => parts.find((p) => p.kind === kind && p.group === group);
  const seen = (kind: Place): SeenPart | null => {
    const p = part(kind);
    return p ? { seenAt: new Date(p.seenAt), items: Number(p.items), slots: kind === "equipped" ? null : Number(p.slots ?? 0) } : null;
  };
  const specCount = int(row.spec_count);
  // With one spec in the game that is the main one, whatever was chosen before.
  const main = (specCount === 1 ? 1 : (int(row.main_group) ?? 1)) as SpecGroup;
  const spec = (group: SpecGroup, role: Role): GearSpec => {
    const own = specRows.find((s) => s.group === group);
    const worn = part("worn", group);
    return {
      group,
      role,
      trees: own?.trees ?? null,
      wornAt: worn ? new Date(worn.seenAt) : null,
      chosenSet: own?.set ?? null,
      chosenSetExists: own?.set ? setNames.includes(own.set) : false,
    };
  };
  const sets = part("sets");
  return {
    id: String(row.id),
    accountId: String(row.account_id),
    name: text(row.name),
    surname: text(row.surname),
    class: text(row.class),
    race: text(row.race),
    faction: text(row.faction),
    level: int(row.level),
    money: int(row.money),
    lastPlayed: new Date(row.seen_at as string),
    specCount,
    activeSpec: int(row.active_spec) as SpecGroup | null,
    mainChosen: row.main_group !== null,
    specs: specCount === 1 ? [spec(1, "main")] : [spec(main, "main"), spec(main === 1 ? 2 : 1, "off")],
    places: Object.fromEntries(PLACES.map((place) => [place, seen(place)])) as Record<Place, SeenPart | null>,
    sets: sets ? { seenAt: new Date(sets.seenAt), names: setNames } : null,
    storedAt: new Date(Math.max(0, ...parts.map((p) => new Date(p.storedAt).getTime()))),
  };
}

/** What a character is called, or what is known instead. */
export function characterName(c: Pick<GearCharacter, "name" | "surname" | "class">): string {
  if (c.name) return c.surname ? `${c.name} ${c.surname}` : c.name;
  return `Unnamed ${c.class ? className(c.class) : "character"}`;
}

/** "PALADIN" as people write it. */
export const className = (code: string): string => code.charAt(0) + code.slice(1).toLowerCase();

const same = (a: string) => a.normalize("NFC").replace(/\s+/g, " ").trim().toLowerCase();

/**
 * The characters that `wanted` may mean: an id, a whole name, or a first name.
 * The whole name wins. More than one means that it does not say which.
 */
export function matchCharacters(characters: readonly GearCharacter[], wanted: string): GearCharacter[] {
  const asked = same(wanted);
  // The id may stand behind a name that two characters share.
  const byId = characters.filter((c) => asked === c.id || asked.endsWith(`(${c.id})`));
  if (byId.length > 0) return byId;
  const whole = characters.filter((c) => same(characterName(c)) === asked);
  return whole.length > 0 ? whole : characters.filter((c) => c.name !== null && same(c.name) === asked);
}

// --- choices ----------------------------------------------------------------

export class ChoiceRefused extends Error {
  constructor(
    readonly about: "character" | "main" | "mainSet" | "offSet",
    readonly why: "no_such_character" | "no_such_set" | "one_spec",
    message: string,
  ) {
    super(message);
  }
}

export interface GearChoices {
  /** Which of the game's two specs is the main one. */
  main?: SpecGroup;
  /** One of the game's equipment sets by name, or null for the gear last worn. */
  mainSet?: string | null;
  offSet?: string | null;
}

/**
 * Saves what the person says about one of their characters. The sets are those
 * of the main and the off spec as they are after `main`. All of it or nothing.
 */
export async function saveGearChoices(db: Database, input: { userId: string; characterId: string; choices: GearChoices }): Promise<void> {
  const { userId, characterId, choices } = input;
  await db.transaction(async (tx) => {
    const found = await tx.execute(sql`
      SELECT main_group, spec_count FROM gear.characters WHERE id = ${characterId} AND user_id = ${userId} FOR UPDATE`);
    const row = found.rows[0];
    if (!row) throw new ChoiceRefused("character", "no_such_character", "You have no such character.");
    const onlyOne = int(row.spec_count) === 1;
    const main = choices.main ?? ((onlyOne ? 1 : (int(row.main_group) ?? 1)) as SpecGroup);
    if (onlyOne && choices.main === 2) throw new ChoiceRefused("main", "one_spec", "This character has one talent spec in the game, so that is the main one.");
    if (choices.main) await tx.execute(sql`UPDATE gear.characters SET main_group = ${choices.main} WHERE id = ${characterId} AND user_id = ${userId}`);

    for (const [about, name] of [["mainSet", choices.mainSet], ["offSet", choices.offSet]] as const) {
      if (name === undefined) continue;
      let chosen: string | null = null;
      const group = about === "mainSet" ? main : main === 1 ? 2 : 1;
      if (about === "offSet" && onlyOne && name !== null) throw new ChoiceRefused(about, "one_spec", "This character has one talent spec in the game, so there is no off spec.");
      if (name !== null) {
        const set = await tx.execute(sql`
          SELECT e.name FROM gear.sets e JOIN gear.parts p ON p.id = e.part_id
           WHERE p.character_id = ${characterId} AND p.user_id = ${userId} AND lower(e.name) = lower(${name})
           ORDER BY e.name = ${name} DESC, e.set_id LIMIT 1`);
        if (set.rows.length === 0) throw new ChoiceRefused(about, "no_such_set", "This character has no equipment set of that name in the game.");
        chosen = String(set.rows[0]!.name);
      }
      await tx.execute(sql`
        INSERT INTO gear.specs (character_id, user_id, spec_group, set_name) VALUES (${characterId}, ${userId}, ${group}, ${chosen})
        ON CONFLICT (character_id, spec_group) DO UPDATE SET set_name = excluded.set_name`);
    }
  });
}

/**
 * Forgets one of the person's characters, and the account bank with the last
 * one of an account. The next file with that character brings it back.
 */
export async function removeGearCharacter(db: Database, input: { userId: string; characterId: string }): Promise<boolean> {
  return db.transaction(async (tx) => {
    const gone = await tx.execute(sql`
      DELETE FROM gear.characters WHERE id::text = ${input.characterId} AND user_id = ${input.userId} RETURNING account_id`);
    if (gone.rows.length === 0) return false;
    await tx.execute(sql`
      DELETE FROM gear.accounts a WHERE a.id = ${gone.rows[0]!.account_id} AND a.user_id = ${input.userId}
         AND NOT EXISTS (SELECT 1 FROM gear.characters c WHERE c.account_id = a.id)`);
    return true;
  });
}
