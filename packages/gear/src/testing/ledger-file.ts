// Made-up GearLedger files in the form the game writes them, for tests and
// `pnpm --filter @wow/gear made-up-file`. Nothing here comes from a real file:
// characters, ids and gear are invented.

export type LuaValue = string | number | boolean | null | LuaValue[] | { [key: string]: LuaValue } | Map<number, LuaValue>;

const quoted = (text: string) => `"${text.replace(/[\\"]/g, "\\$&").replace(/\n/g, "\\n").replace(/\r/g, "\\r").replace(/\0/g, "\\0")}"`;

/** A value as the game writes it to SavedVariables: no indentation, a comma after every entry. */
export function lua(value: LuaValue): string {
  if (value === null) return "nil";
  if (typeof value === "string") return quoted(value);
  if (typeof value !== "object") return String(value);
  const entries = Array.isArray(value)
    ? value.map((v) => lua(v))
    : value instanceof Map
      ? [...value].map(([k, v]) => `[${k}] = ${lua(v)}`)
      : Object.entries(value).map(([k, v]) => `[${quoted(k)}] = ${lua(v)}`);
  return `{\n${entries.map((e) => `${e},\n`).join("")}}`;
}

export interface FakeItem {
  id: number;
  enchant?: number;
  gems?: number[];
  bonuses?: number[];
  count?: number;
  bound?: boolean;
}

/** `item:<id>:<enchant>:<4 gems>:…:<level>:…:<n>:<n bonus ids>` */
export function itemLink(item: FakeItem | number): string {
  const i = typeof item === "number" ? { id: item } : item;
  const gems = Array.from({ length: 4 }, (_, n) => i.gems?.[n] ?? "").join(":");
  const bonuses = i.bonuses?.length ? `${i.bonuses.length}:${i.bonuses.join(":")}` : "";
  return `item:${i.id}:${i.enchant ?? ""}:${gems}:::60:1482:::${bonuses}::::::`;
}

type Slots = Record<number, FakeItem | number>;
export interface FakeContainer {
  slots?: number;
  /** The bag itself. */
  bag?: number;
  items?: Slots;
}
type Containers = Record<number, FakeContainer>;

export interface FakeSet {
  id: number;
  name: string;
  /** A negative id stands for an item the game could not find. */
  items: Slots;
  ignored?: number[];
}

export interface FakeSpec {
  trees?: [name: string, points: number][];
  wornAt?: number;
  worn?: Slots;
}

export interface FakeCharacter {
  guid?: string;
  name?: string;
  surname?: string | null;
  class?: string;
  race?: string;
  faction?: string;
  level?: number;
  money?: number;
  specCount?: number;
  activeSpec?: number;
  seenAt: number;
  specs?: Record<number, FakeSpec>;
  equipped?: { at: number; items: Slots };
  bags?: { at: number; containers: Containers };
  bank?: { at: number; containers: Containers };
  sets?: { at: number; list: FakeSet[] };
}

export interface FakeLedger {
  format?: LuaValue;
  savedAt?: number;
  characters: FakeCharacter[];
  accountBank?: { at: number; containers: Containers };
  /** Written beside the format's own fields. */
  extra?: Record<string, LuaValue>;
}

const defined = (entries: Record<string, LuaValue | undefined>): { [key: string]: LuaValue } =>
  Object.fromEntries(Object.entries(entries).filter((e): e is [string, LuaValue] => e[1] !== undefined));
/** Slots in an order the game could write them: none in particular. */
const numbered = <T>(slots: Record<number, T>, write: (value: T) => LuaValue): Map<number, LuaValue> =>
  new Map(Object.entries(slots).reverse().map(([k, v]) => [Number(k), write(v as T)]));

const links = (slots: Slots) => numbered(slots, itemLink);
const containers = (all: Containers) =>
  numbered(all, (c) =>
    defined({
      slots: c.slots ?? 16,
      bag: c.bag === undefined ? undefined : itemLink(c.bag),
      items: numbered(c.items ?? {}, (item) => {
        const i = typeof item === "number" ? { id: item } : item;
        return defined({ link: itemLink(i), count: i.count, bound: i.bound });
      }),
    }),
  );
const kept = (part: { at: number; containers: Containers } | undefined) => part && { at: part.at, containers: containers(part.containers) };

export const FAKE_GUID = "Player-9999-0A0B0C0D";

function character(c: FakeCharacter): LuaValue {
  return defined({
    name: c.name ?? "Madeup",
    surname: c.surname === undefined ? "Example" : (c.surname ?? undefined),
    class: c.class ?? "PALADIN",
    race: c.race ?? "Human",
    faction: c.faction ?? "Alliance",
    level: c.level ?? 60,
    seenAt: c.seenAt,
    money: c.money ?? 1_234_567,
    specCount: c.specCount ?? 2,
    activeSpec: c.activeSpec ?? 1,
    specs:
      c.specs &&
      numbered(c.specs, (s) =>
        defined({ trees: s.trees?.map(([name, points]) => ({ name, points })), wornAt: s.wornAt, worn: s.worn && links(s.worn) }),
      ),
    equipped: c.equipped && { at: c.equipped.at, items: links(c.equipped.items) },
    bags: kept(c.bags),
    bank: kept(c.bank),
    sets: c.sets && {
      at: c.sets.at,
      list: c.sets.list.map((s) =>
        defined({
          id: s.id,
          name: s.name,
          items: numbered(s.items, (item) => {
            const i = typeof item === "number" ? { id: item } : item;
            return defined({ id: Math.abs(i.id), link: i.id < 0 ? undefined : itemLink(i) });
          }),
          ignored: s.ignored && new Map(s.ignored.map((slot) => [slot, true])),
        }),
      ),
    },
  });
}

/** The file. */
export function fakeLedger(ledger: FakeLedger): string {
  const savedAt = ledger.savedAt ?? Math.max(...ledger.characters.map((c) => c.seenAt));
  const table = defined({
    characters: Object.fromEntries(ledger.characters.map((c) => [c.guid ?? FAKE_GUID, character(c)])),
    accountBank: kept(ledger.accountBank),
    savedAt,
    addon: "1.0.0",
    format: ledger.format === undefined ? 1 : ledger.format,
    ...ledger.extra,
  });
  return `\nGearLedgerDB = ${lua(table)}\n`;
}

/** Text as bytes in network-sized pieces. */
export async function* asBytes(text: string, piece = 64 * 1024): AsyncGenerator<Uint8Array> {
  const bytes = Buffer.from(text, "utf8");
  for (let i = 0; i < bytes.length; i += piece) yield bytes.subarray(i, i + piece);
}

/**
 * One made-up paladin with a bit of everything: two specs, an equipment set,
 * bags, a bank and an account bank. `at` is when they logged out, in Unix
 * seconds. The items are the game's, so that they have names.
 */
export function exampleLedger(at: number): FakeLedger {
  const day = 86_400;
  const helm = 250597;
  const chest = 272739;
  const bracers = { id: 10377, bonuses: [12718] };
  const ring = 19065;
  const trinket = 272437;
  const spareTrinket = 19024;
  const mace = { id: 12781, enchant: 1900 };
  const shield = 274418;
  const twoHander = { id: 12784, enchant: 1900 };
  const cloth = 14047;
  const healing = { 1: helm, 5: chest, 9: bracers, 11: ring, 12: ring, 13: trinket, 16: mace, 17: shield };
  return {
    characters: [
      {
        seenAt: at,
        specs: {
          1: { trees: [["Holy", 31], ["Protection", 20], ["Retribution", 0]], wornAt: at - 600, worn: healing },
          2: { trees: [["Holy", 0], ["Protection", 11], ["Retribution", 40]], wornAt: at - 3 * day, worn: { 1: helm, 5: chest, 13: trinket, 16: twoHander } },
        },
        equipped: { at, items: healing },
        bags: {
          at,
          containers: {
            0: { slots: 16, items: { 1: { id: 6948, bound: true }, 2: { id: spareTrinket, bound: true }, 5: { id: cloth, count: 20 } } },
            1: { slots: 16, bag: 14046, items: { 3: { id: cloth, count: 7 } } },
          },
        },
        bank: { at: at - 2 * day, containers: { 6: { slots: 98, items: { 1: { ...twoHander, bound: true }, 2: { id: 13446, count: 5 } } } } },
        sets: { at, list: [{ id: 0, name: "Tank", items: { 1: helm, 5: chest, 16: mace, 17: -shield }, ignored: [4, 19] }] },
      },
    ],
    accountBank: { at: at - 2 * day, containers: { 15: { slots: 98, items: { 1: { id: cloth, count: 200 } } } } },
  };
}
