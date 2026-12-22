// What an item does, from Blizzard's item record (ADR-005): the lines of its
// tooltip and, for a recipe, what it makes and takes. Only this parsed, bounded
// shape is stored, never the record itself. No database here, so browser code
// can import it. Blizzard's text is data: show it as text, never as HTML.

/** Raise it when the stored shape changes; the feed then fetches every item again. */
export const DETAILS_VERSION = 1;

export const DETAIL_LIMITS = {
  name: 200,
  line: 160,
  effect: 600,
  stats: 16,
  effects: 8,
  needs: 8,
  materials: 20,
} as const;

export interface ItemMaterial {
  id: number;
  name: string;
  quantity: number;
}

/** Only what the record has; an absent field means Blizzard says nothing about it. */
export interface ItemDetails {
  id: number;
  name: string;
  /** 0 poor to 7 heirloom. */
  quality?: number;
  /** A word beside the name, such as "Journeyman". */
  label?: string;
  bind?: string;
  unique?: string;
  /** Where it is worn: "Feet". */
  slot?: string;
  /** The kind the game shows beside the slot: "Cloth". */
  type?: string;
  bag?: string;
  damage?: string;
  speed?: string;
  dps?: string;
  armor?: string;
  block?: string;
  stats?: string[];
  /** Stats the game shows in green. */
  bonuses?: string[];
  /** "Use: …", "Equip: …". */
  effects?: string[];
  charges?: string;
  durability?: string;
  /** Level, skill, class and reputation needs, as the game words them. */
  needs?: string[];
  flavor?: string;
  /** "Crafting Reagent", "Toy", "This Item Begins a Quest". */
  notes?: string[];
  /** What a vendor pays, in copper. */
  sell?: number;
  /** For a recipe that makes an item. An enchant makes none and has only its effect. */
  recipe?: { item: ItemDetails; materials: ItemMaterial[] };
}

/** Blizzard's category fields, stored as columns so lists can filter by them. */
export interface ItemCategory {
  classId: number | null;
  className: string | null;
  subclassId: number | null;
  subclassName: string | null;
  /** Blizzard's code: FEET, TWOHWEAPON, NON_EQUIP. */
  inventoryType: string | null;
  itemLevel: number | null;
  requiredLevel: number | null;
}

const QUALITY: Record<string, number> = {
  POOR: 0,
  COMMON: 1,
  UNCOMMON: 2,
  RARE: 3,
  EPIC: 4,
  LEGENDARY: 5,
  ARTIFACT: 6,
  HEIRLOOM: 7,
};

const MAX_ID = 2_147_483_647;
const MAX_SMALLINT = 32_767;

type Json = Record<string, unknown>;
const obj = (v: unknown): Json => (v !== null && typeof v === "object" && !Array.isArray(v) ? (v as Json) : {});
const list = (v: unknown): unknown[] => (Array.isArray(v) ? v : []);
const whole = (v: unknown, max: number, min = 0): number | undefined =>
  Number.isInteger(v) && (v as number) >= min && (v as number) <= max ? (v as number) : undefined;

/** Text as Blizzard wrote it, without control characters and at most `max` long. */
function paragraph(v: unknown, max: number): string | undefined {
  if (typeof v !== "string") return undefined;
  const text = v
    .replace(/\r\n?/g, "\n")
    // Control characters (Postgres refuses U+0000) and halves of surrogate pairs (jsonb refuses those).
    // eslint-disable-next-line no-control-regex
    .replace(/[\u0000-\u0008\u000b-\u001f\u007f]|\p{Surrogate}/gu, "")
    .replace(/[\t ]+/g, " ")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
  if (text.length <= max) return text || undefined;
  return `${text.slice(0, max - 1).replace(/\p{Surrogate}/gu, "").trimEnd()}…`;
}

const line = (v: unknown, max: number = DETAIL_LIMITS.line) => paragraph(typeof v === "string" ? v.replace(/\s+/g, " ") : v, max);
const shown = (v: unknown) => line(obj(v).display_string);
const some = <T>(values: T[]): T[] | undefined => (values.length > 0 ? values : undefined);
const lines = (values: unknown[], max: number, read: (v: unknown) => string | undefined) =>
  some(values.map(read).filter((v) => v !== undefined).slice(0, max));

/** Leaves out what the record does not say, so the stored JSON stays small. */
function compact<T extends object>(value: T): T {
  return Object.fromEntries(Object.entries(value).filter(([, v]) => v !== undefined)) as T;
}

export function parseQuality(v: unknown): number | undefined {
  const type = obj(v).type;
  return typeof type === "string" ? QUALITY[type] : undefined;
}

/** A tooltip from `preview_item`, or from the item inside a recipe. Undefined without an id and a name. */
function parsePreview(raw: unknown): ItemDetails | undefined {
  const p = obj(raw);
  const id = whole(obj(p.item).id, MAX_ID, 1);
  const name = line(p.name, DETAIL_LIMITS.name);
  if (id === undefined || name === undefined) return undefined;
  const slotType = obj(p.inventory_type).type;
  const weapon = obj(p.weapon);
  const stats = list(p.stats).map(obj);
  const stat = (v: unknown) => shown(obj(v).display);
  return compact<ItemDetails>({
    id,
    name,
    quality: parseQuality(p.quality),
    label: shown(p.name_description),
    bind: line(obj(p.binding).name),
    unique: line(p.unique_equipped),
    slot: slotType === "NON_EQUIP" ? undefined : line(obj(p.inventory_type).name),
    type: p.is_subclass_hidden === true ? undefined : line(obj(p.item_subclass).name),
    bag: shown(p.container_slots),
    damage: shown(weapon.damage),
    speed: shown(weapon.attack_speed),
    dps: shown(weapon.dps),
    armor: shown(obj(p.armor).display),
    block: shown(obj(p.shield_block).display),
    stats: lines(stats.filter((s) => s.is_equip_bonus !== true), DETAIL_LIMITS.stats, stat),
    bonuses: lines(stats.filter((s) => s.is_equip_bonus === true), DETAIL_LIMITS.stats, stat),
    effects: lines(list(p.spells), DETAIL_LIMITS.effects, (s) => paragraph(obj(s).description, DETAIL_LIMITS.effect)),
    charges: shown(p.charges),
    durability: shown(p.durability),
    needs: lines(Object.values(obj(p.requirements)), DETAIL_LIMITS.needs, shown),
    flavor: paragraph(p.description, DETAIL_LIMITS.effect),
    notes: lines([p.crafting_reagent, p.toy, obj(p.item_starts_quest).display_string], 3, (v) => line(v)),
    sell: whole(obj(p.sell_price).value, Number.MAX_SAFE_INTEGER, 1),
  });
}

function parseMaterials(raw: unknown): ItemMaterial[] {
  return list(raw)
    .flatMap((r): ItemMaterial[] => {
      const id = whole(obj(obj(r).reagent).id, MAX_ID, 1);
      const name = line(obj(obj(r).reagent).name, DETAIL_LIMITS.name);
      const quantity = whole(obj(r).quantity, 100_000, 1);
      return id !== undefined && name !== undefined && quantity !== undefined ? [{ id, name, quantity }] : [];
    })
    .slice(0, DETAIL_LIMITS.materials);
}

/** The tooltip in an item record. A record without a preview still has its name and quality. */
export function parseDetails(itemId: number, record: unknown): ItemDetails | undefined {
  const body = obj(record);
  const name = line(body.name, DETAIL_LIMITS.name);
  if (body.id !== itemId || name === undefined) return undefined;
  const preview = obj(body.preview_item);
  const parsed = parsePreview(preview);
  const details: ItemDetails = parsed?.id === itemId ? parsed : compact({ id: itemId, name, quality: parseQuality(body.quality) });
  const made = parsePreview(obj(preview.recipe).item);
  if (made) {
    details.recipe = { item: made, materials: parseMaterials(obj(preview.recipe).reagents) };
    // "Teaches you how to craft X." says less than the item right below it.
    if (details.flavor?.startsWith("Teaches you")) delete details.flavor;
  }
  return details;
}

export function parseCategory(record: unknown): ItemCategory {
  const body = obj(record);
  const itemClass = obj(body.item_class);
  const subclass = obj(body.item_subclass);
  const code = obj(body.inventory_type).type;
  return {
    classId: whole(itemClass.id, MAX_SMALLINT) ?? null,
    className: line(itemClass.name, 80) ?? null,
    subclassId: whole(subclass.id, MAX_SMALLINT) ?? null,
    subclassName: line(subclass.name, 80) ?? null,
    inventoryType: typeof code === "string" && /^[A-Z0-9_]{1,40}$/.test(code) ? code : null,
    itemLevel: whole(body.level, MAX_SMALLINT) ?? null,
    requiredLevel: whole(body.required_level, MAX_SMALLINT) ?? null,
  };
}

const COOLDOWN = /\s*\([\d.,]+ (?:Sec|Min|Hour|Hr|Day)s?(?: [\d.,]+ (?:Sec|Min|Hour|Hr)s?)* Cooldown\)$/i;

/** An effect without its label and cooldown: "Use: Restores 5 health. (2 Min Cooldown)" → "Restores 5 health." */
function plainEffect(effect: string): string {
  const text = effect
    .split("\n\n")[0]!
    .replace(/\s+/g, " ")
    .replace(COOLDOWN, "")
    .replace(/^(?:Use|Equip): /, "")
    .replace(/^Teaches you how to /, "");
  return text.charAt(0).toUpperCase() + text.slice(1);
}

/**
 * One line on what an item does, put together from its details. For a recipe
 * that makes an item it describes that item: a boot's slot, type and stats, a
 * potion's effect. Null when the record says nothing worth a line.
 */
export function itemLine(details: ItemDetails): string | null {
  const made = details.recipe?.item;
  const item = made ?? details;
  const stats = [...(item.stats ?? []), ...(item.bonuses ?? [])];
  const effects = (item.effects ?? []).map(plainEffect);
  const parts = [
    // A bag's size says it all: "12 Slot Reagent Bag".
    ...(item.bag ? [item.bag] : item.slot ? [item.slot, item.type === item.slot ? undefined : item.type] : []),
    item.dps?.replace(/^\((.*)\)$/, "$1"),
    stats.length > 0 ? stats.join(", ") : effects.length === 0 ? item.armor : undefined,
    ...effects,
  ].filter((p) => p !== undefined);
  // A slot alone ("Tabard") tells nothing new.
  if (parts.length > (item.slot && !made ? 1 : 0)) return parts.join(" · ");
  return item.flavor ? plainEffect(item.flavor) : made ? (item.notes?.[0] ?? null) : null;
}
