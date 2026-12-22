// AllTheThings' list of Forever's items (MIT), which its authors export from
// the running game. The game's own tables leave out about 4,700 items that the
// server only sends when asked, and Blizzard's API has no record of them; this
// list has most of them. One item per line:
//   [13093]={class=4,equippable=1,iLvl=37,inventoryType=11,lvl=32,name="Blush Ember Ring",q=3,subclass=0},

export const ATT_ITEM_FILE = ".contrib/.db/forever/.config/exports/ItemDB.lua";

export interface AttItem {
  id: number;
  name: string;
  quality: number;
  classId: number;
  subclassId: number;
  slot: number;
  /** Null when the list leaves it out, which it does for levels 0 and 1. */
  itemLevel: number | null;
  requiredLevel: number | null;
  /** Binds when picked up. */
  binds: boolean;
}

const LINE = /^\[(\d+)\]=\{(.*)\},?\s*$/;
const NAME = /\bname="((?:\\.|[^"\\])*)"/;
const STRINGS = /"(?:\\.|[^"\\])*"/g;
const BINDS_ON_PICKUP = 1;

export function readAttItems(source: string): Map<number, AttItem> {
  const out = new Map<number, AttItem>();
  let unread = 0;
  for (const line of source.split("\n")) {
    if (!line.startsWith("[")) continue;
    const m = LINE.exec(line);
    if (!m) {
      unread++;
      continue;
    }
    const name = NAME.exec(m[2]!)?.[1]?.replace(/\\(.)/g, "$1").replace(/\s+/g, " ").trim();
    // Numbers only, so nothing inside a name can look like a field.
    const numbers = new Map([...m[2]!.replace(STRINGS, '""').matchAll(/\b([A-Za-z]+)=(-?\d+)/g)].map((f) => [f[1]!, Number(f[2])]));
    if (!name || !numbers.has("class") || !numbers.has("subclass")) continue;
    const id = Number(m[1]);
    out.set(id, {
      id,
      name,
      quality: numbers.get("q") ?? 0,
      classId: numbers.get("class")!,
      subclassId: numbers.get("subclass")!,
      slot: numbers.get("inventoryType") ?? 0,
      itemLevel: numbers.get("iLvl") ?? null,
      requiredLevel: numbers.get("lvl") ?? null,
      binds: numbers.get("b") === BINDS_ON_PICKUP,
    });
  }
  // The format changed, or the file is not the list.
  if (out.size === 0 || unread > out.size / 100) throw new Error(`Could not read AllTheThings' item list: ${out.size} items read, ${unread} lines not understood`);
  return out;
}
