import { FileRefused, LuaReader, Pacer, readFileInto, readItemString, type ItemString, type Key, type LuaEvents, type StringUse, type Value } from "@wow/uploads";
import { EARLIEST, GEAR_LIMITS, LEDGER_FORMAT } from "../limits.js";
import { CONTAINERS, LAST_EQUIPMENT_SLOT, type Place } from "../slots.js";
import { Picker, type Shape, type Table } from "./pick.js";

// Reads GearLedger.lua, the file the GearLedger addon has the game write
// (format 1). SHAPE below is all that is ever taken from it. What is not as the
// format says is left out and counted; a file that is not GearLedger's, is
// damaged or has another format number is refused with what to do about it.

export type PartKind = Place | "worn" | "sets";
export type SpecGroup = 1 | 2;

export interface LedgerItem extends ItemString {
  /** Bag, bank tab or equipment set; 0 for what is worn. */
  container: number;
  /** Place in the bag, 0 for the bag itself; equipment slot otherwise. */
  slot: number;
  count: number;
  /** Null where the addon does not say. */
  bound: boolean | null;
  /** False when only the item is known, not its enchant, gems and suffix: the game had not loaded it, or could not find it for a set. */
  linkKnown: boolean;
}

export interface LedgerSet {
  id: number;
  name: string;
  /** Equipment slots the set leaves as they are. */
  ignored: number[];
}

/** What was seen together. */
export interface LedgerPart {
  kind: PartKind;
  /** The talent spec of 'worn', else 0. */
  group: SpecGroup | 0;
  /** Unix seconds. */
  at: number;
  items: LedgerItem[];
  containers: { id: number; slots: number }[];
  sets: LedgerSet[];
}

export interface TalentTree {
  name: string;
  points: number;
}

export interface LedgerCharacter {
  /** The game's id of the character. Never shown to anyone. */
  guid: string;
  name: string | null;
  surname: string | null;
  class: string | null;
  race: string | null;
  faction: string | null;
  level: number | null;
  money: number | null;
  specCount: number | null;
  activeSpec: number | null;
  seenAt: number;
  trees: Partial<Record<SpecGroup, TalentTree[]>>;
  parts: LedgerPart[];
}

export interface Ledger {
  /** When the game wrote the file, or null when it does not say. */
  savedAt: number | null;
  characters: LedgerCharacter[];
  accountBank: LedgerPart | null;
  /** Entries that are not as the format says, left out. */
  skipped: number;
}

// --- the format -------------------------------------------------------------

export const SPEC_GROUPS = [1, 2] as const;

const worn: Shape = { each: "string", keys: [0, LAST_EQUIPMENT_SLOT] };
const kept = (place: keyof typeof CONTAINERS): Shape => ({
  fields: {
    at: "number",
    containers: {
      keys: CONTAINERS[place],
      each: {
        fields: {
          slots: "number",
          bag: "string",
          items: { keys: [1, GEAR_LIMITS.containerSlots], each: { fields: { link: "string", count: "number", bound: "boolean" } } },
        },
      },
    },
  },
});

const SHAPE: Shape = {
  fields: {
    savedAt: "number",
    accountBank: kept("account_bank"),
    characters: {
      keys: "text",
      max: {
        entries: GEAR_LIMITS.characters,
        code: "too_many_characters",
        message: `The file has more than ${GEAR_LIMITS.characters} characters, which is more than the site reads.`,
      },
      each: {
        fields: {
          name: "string",
          surname: "string",
          class: "string",
          race: "string",
          faction: "string",
          level: "number",
          seenAt: "number",
          money: "number",
          specCount: "number",
          activeSpec: "number",
          specs: {
            keys: [SPEC_GROUPS[0], SPEC_GROUPS[1]],
            each: {
              fields: {
                trees: { keys: [1, GEAR_LIMITS.trees], each: { fields: { name: "string", points: "number" } } },
                wornAt: "number",
                worn,
              },
            },
          },
          equipped: { fields: { at: "number", items: worn } },
          bags: kept("bags"),
          bank: kept("bank"),
          sets: {
            fields: {
              at: "number",
              list: {
                keys: [1, GEAR_LIMITS.sets],
                each: {
                  fields: {
                    id: "number",
                    name: "string",
                    items: { keys: [0, LAST_EQUIPMENT_SLOT], each: { fields: { id: "number", link: "string" } } },
                    ignored: { keys: [0, LAST_EQUIPMENT_SLOT], each: "boolean" },
                  },
                },
              },
            },
          },
        },
      },
    },
  },
};

// --- the file ---------------------------------------------------------------

export const LEDGER_FILE = "GearLedger.lua";
const VARIABLE = "GearLedgerDB";
const WHERE = `Choose ${LEDGER_FILE} in _forever_/WTF/Account/<account>/SavedVariables.`;
const wrongFile = (name?: string) =>
  new FileRefused(
    "wrong_file",
    name === "AucScanData"
      ? `This is an Auctioneer scan, which goes to the auction upload. For gear, ${WHERE.replace("Choose", "choose")}`
      : `This is not the GearLedger addon's file. ${WHERE}`,
  );

class LedgerEvents implements LuaEvents {
  readonly picker = new Picker(SHAPE);
  private assigned = false;
  private format: number | null = null;

  assign(name: string): void {
    // The first name settles whether this is the right file, before the rest arrives.
    if (name !== VARIABLE || this.assigned) throw wrongFile(name);
    this.assigned = true;
  }
  open(key: Key | null, depth: number): void {
    this.picker.open(key, depth);
  }
  close(): void {
    this.picker.close();
  }
  string(key: Key | null, depth: number): StringUse {
    return this.picker.string(key, depth);
  }
  value(key: Key | null, value: Value, depth: number): void {
    if (depth === 1 && key === "format") {
      // The game writes a table in no particular order, so this can come first or last.
      this.format = typeof value === "number" && Number.isFinite(value) ? value : null;
      this.checkFormat();
    }
    this.picker.value(key, value, depth);
  }

  private checkFormat(): void {
    if (this.format === LEDGER_FORMAT) return;
    const has = this.format === null ? "no format number" : `format ${this.format}`;
    throw new FileRefused(
      "wrong_format",
      `The file has ${has} and the site reads format ${LEDGER_FORMAT}. Update the GearLedger addon, log in and out once, and upload again. If it is up to date, the site has to catch up.`,
    );
  }

  finish(): Table {
    if (!this.assigned) throw new FileRefused("empty", "The file is empty.");
    if (!this.picker.root) throw nothingYet();
    this.checkFormat();
    return this.picker.root;
  }
}

const nothingYet = () =>
  new FileRefused("no_characters", "The file has no character in it yet. Log in with the GearLedger addon on, log out again, and upload the file then.");

/** Bytes in, characters out. `now` is in Unix seconds. */
export async function readLedger(body: AsyncIterable<Uint8Array>, now: number, pacer = new Pacer()): Promise<Ledger> {
  const events = new LedgerEvents();
  const reader = new LuaReader(events, { shape: "assignments", maxDepth: GEAR_LIMITS.fileDepth, maxString: GEAR_LIMITS.stringBytes });
  const limits = { fileName: LEDGER_FILE, bodyBytes: GEAR_LIMITS.bodyBytes, textBytes: GEAR_LIMITS.textBytes };
  await readFileInto(body, limits, (piece) => reader.push(piece), pacer);
  reader.end();
  const interpreter = new Interpreter(events.finish(), now);
  const ledger = interpreter.read();
  ledger.skipped += events.picker.skipped;
  if (ledger.characters.length === 0) throw nothingYet();
  return ledger;
}

// --- what it means ----------------------------------------------------------

const GUID = /^Player-\d{1,10}-[0-9A-Fa-f]{4,16}$/;
const MAX_ID = 2_147_483_647;
const MAX_COUNT = 1_000_000;
const MAX_COPPER = 1e13;
/** Above the game's 60, so that a new cap needs no change here. */
const MAX_LEVEL = 100;

/**
 * A name as it may be stored: one line without control, invisible or
 * direction-changing characters, cut to `max`. It is still anybody's text, so
 * it is shown as text, never as HTML.
 */
export function plainText(raw: unknown, max: number): string | null {
  if (typeof raw !== "string") return null;
  const text = raw.normalize("NFC").replace(/\s/g, " ").replace(/\p{C}/gu, "").replace(/ +/g, " ").trim();
  return [...text].slice(0, max).join("").trim() || null;
}

class Interpreter {
  private skipped = 0;
  private items = 0;

  constructor(
    private readonly file: Table,
    private readonly now: number,
  ) {}

  read(): Ledger {
    const characters = new Map<string, LedgerCharacter>();
    for (const [guid, entry] of table(this.file, "characters") ?? []) {
      const one = entry instanceof Map ? this.character(String(guid), entry) : null;
      if (one && !characters.has(one.guid)) characters.set(one.guid, one);
    }
    const accountBank = this.kept("account_bank", table(this.file, "accountBank"));
    return { savedAt: this.time(this.file.get("savedAt")), characters: [...characters.values()], accountBank, skipped: this.skipped };
  }

  private skip(): null {
    this.skipped++;
    return null;
  }

  /**
   * When something was seen. The addon asks the game's server, so a time ahead
   * of the site's clock is wrong. It counts as now: kept as it is, it would
   * make every later upload look older.
   */
  private time(value: unknown): number | null {
    const at = whole(value, EARLIEST, Number.MAX_SAFE_INTEGER);
    return at === null ? null : Math.min(at, this.now);
  }

  private character(guid: string, c: Table): LedgerCharacter | null {
    const seenAt = this.time(c.get("seenAt"));
    if (!GUID.test(guid) || seenAt === null) return this.skip();
    const className = c.get("class");
    const out: LedgerCharacter = {
      guid: `Player-${guid.slice("Player-".length).toUpperCase()}`,
      name: plainText(c.get("name"), GEAR_LIMITS.name),
      surname: plainText(c.get("surname"), GEAR_LIMITS.name),
      class: typeof className === "string" && /^[A-Z]{2,30}$/.test(className) ? className : null,
      race: plainText(c.get("race"), GEAR_LIMITS.name),
      faction: plainText(c.get("faction"), GEAR_LIMITS.name),
      level: whole(c.get("level"), 1, MAX_LEVEL),
      money: whole(c.get("money"), 0, MAX_COPPER),
      specCount: whole(c.get("specCount"), 1, SPEC_GROUPS.length),
      activeSpec: whole(c.get("activeSpec"), 1, SPEC_GROUPS.length),
      seenAt,
      trees: {},
      parts: [],
    };
    for (const group of SPEC_GROUPS) {
      const spec = table(table(c, "specs"), group);
      const trees = this.trees(table(spec, "trees"));
      if (trees) out.trees[group] = trees;
      const gear = table(spec, "worn");
      if (gear) out.parts.push(...this.part("worn", spec!.get("wornAt"), { group, items: () => this.worn(gear) }));
    }
    const equipped = table(c, "equipped");
    const on = table(equipped, "items");
    if (on) out.parts.push(...this.part("equipped", equipped!.get("at"), { items: () => this.worn(on) }));
    else if (equipped) this.skip();
    out.parts.push(...[this.kept("bags", table(c, "bags")), this.kept("bank", table(c, "bank")), this.sets(table(c, "sets"))].filter((p) => p !== null));
    return out;
  }

  /**
   * A part with a time; without one it cannot be compared with what is stored.
   * When most of its entries cannot be read, it is not used at all: it would
   * pass for a nearly empty place and replace what is known.
   */
  private part(kind: PartKind, at: unknown, rest: { group?: SpecGroup; items?: () => LedgerItem[]; containers?: LedgerPart["containers"]; sets?: LedgerSet[] }): LedgerPart[] {
    const time = this.time(at);
    if (time === null) {
      this.skip();
      return [];
    }
    const before = this.skipped;
    const items = rest.items?.() ?? [];
    if (this.skipped - before > items.length) return [];
    return [{ kind, group: rest.group ?? 0, at: time, items, containers: rest.containers ?? [], sets: rest.sets ?? [] }];
  }

  private trees(list: Table | undefined): TalentTree[] | null {
    if (!list) return null;
    const trees = inOrder(list).flatMap(([, t]) => {
      const name = plainText(t.get("name"), GEAR_LIMITS.name);
      const points = whole(t.get("points"), 0, 1000);
      return name !== null && points !== null ? [{ name, points }] : (this.skip() ?? []);
    });
    return trees.length > 0 ? trees : null;
  }

  private worn(items: Table): LedgerItem[] {
    return [...items].flatMap(([slot, link]) => this.item(link, { container: 0, slot: Number(slot) }) ?? []);
  }

  private kept(kind: keyof typeof CONTAINERS, part: Table | undefined): LedgerPart | null {
    const containers = table(part, "containers");
    if (!containers) return part ? this.skip() : null;
    const sizes: LedgerPart["containers"] = [];
    const items = () =>
      inOrder(containers).flatMap(([id, c]) => {
        sizes.push({ id, slots: whole(c.get("slots"), 0, GEAR_LIMITS.containerSlots) ?? 0 });
        const bag = c.get("bag");
        return [
          ...(bag === undefined ? [] : [this.item(bag, { container: id, slot: 0 })]),
          ...inOrder(table(c, "items") ?? new Map()).map(([slot, entry]) =>
            this.item(entry.get("link"), { container: id, slot, count: entry.has("count") ? whole(entry.get("count"), 1, MAX_COUNT) : 1, bound: entry.get("bound") === true }),
          ),
        ].filter((i) => i !== null);
      });
    return this.part(kind, part!.get("at"), { items, containers: sizes })[0] ?? null;
  }

  private sets(part: Table | undefined): LedgerPart | null {
    const list = table(part, "list");
    if (!list) return part ? this.skip() : null;
    const sets: LedgerSet[] = [];
    const items = () =>
      inOrder(list).flatMap(([, s]) => {
        const id = whole(s.get("id"), 0, MAX_ID);
        const name = plainText(s.get("name"), GEAR_LIMITS.setName);
        if (id === null || name === null || sets.some((other) => other.id === id)) return this.skip() ?? [];
        sets.push({ id, name, ignored: [...(table(s, "ignored") ?? [])].flatMap(([slot, on]) => (on === true ? [Number(slot)] : [])).sort((a, b) => a - b) });
        return inOrder(table(s, "items") ?? new Map()).flatMap(([slot, entry]) => {
          const link = entry.get("link");
          const itemId = whole(entry.get("id"), 1, MAX_ID);
          if (link !== undefined || itemId === null) return this.item(link, { container: id, slot }) ?? [];
          return this.count({ itemId, enchantId: null, gemIds: [], bonusIds: [], container: id, slot, count: 1, bound: null, linkKnown: false });
        });
      });
    return this.part("sets", part!.get("at"), { items, sets })[0] ?? null;
  }

  private item(link: unknown, at: { container: number; slot: number; count?: number | null; bound?: boolean }): LedgerItem | null {
    const item = typeof link === "string" ? readItemString(link) : null;
    if (!item || at.count === null) return this.skip();
    // The addon writes an item the game never loaded as its id alone.
    const linkKnown = !/^item:\d+$/.test(link as string);
    return this.count({ ...item, container: at.container, slot: at.slot, count: at.count ?? 1, bound: at.bound ?? null, linkKnown });
  }

  private count(item: LedgerItem): LedgerItem {
    if (++this.items > GEAR_LIMITS.items) {
      throw new FileRefused("too_many_items", `The file has more than ${GEAR_LIMITS.items.toLocaleString("en-US")} items, which is more than the site reads.`);
    }
    return item;
  }
}

function table(parent: Table | undefined, key: Key): Table | undefined {
  const found = parent?.get(key);
  return found instanceof Map ? found : undefined;
}

/** The entries that are tables, by number. */
const inOrder = (list: Table): [number, Table][] =>
  [...list].flatMap(([key, entry]): [number, Table][] => (entry instanceof Map ? [[Number(key), entry]] : [])).sort(([a], [b]) => a - b);

function whole(value: unknown, min: number, max: number): number | null {
  return Number.isInteger(value) && (value as number) >= min && (value as number) <= max ? (value as number) : null;
}
