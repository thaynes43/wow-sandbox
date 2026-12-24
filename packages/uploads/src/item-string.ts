// The game's item link, without its color and name:
//
//   item:<id>:<enchant>:<4 gems>:<suffix>:<unique>:<level>:<spec>:<modifiers mask>:<context>:<n>:<n bonus ids>:…
//
// A field that says nothing is empty. Only these fields are read: what follows
// can name the player who made the item.

export interface ItemString {
  itemId: number;
  enchantId: number | null;
  gemIds: number[];
  /** A random suffix is one of these (ADR-008). */
  bonusIds: number[];
}

const MAX_ID = 2_147_483_647;
const MAX_BONUSES = 32;
const ENCHANT = 2;
const GEMS = [3, 4, 5, 6];
const BONUSES = 13;

/** What an item link says, or null when it is not one. */
export function readItemString(text: string): ItemString | null {
  const fields = text.split(":");
  if (fields[0] !== "item") return null;
  /** A field's number, 0 when it says nothing, NaN when it is no number. */
  const read = (at: number): number => {
    const field = fields[at] ?? "";
    if (field === "") return 0;
    return /^\d{1,10}$/.test(field) && Number(field) <= MAX_ID ? Number(field) : Number.NaN;
  };
  const itemId = read(1);
  const enchantId = read(ENCHANT);
  const gemIds = GEMS.map(read);
  const count = read(BONUSES);
  if (!(itemId > 0) || !(count <= MAX_BONUSES) || [enchantId, ...gemIds].some(Number.isNaN)) return null;
  const bonusIds = Array.from({ length: count }, (_, i) => read(BONUSES + 1 + i));
  if (!bonusIds.every((id) => id > 0)) return null;
  return { itemId, enchantId: enchantId || null, gemIds: gemIds.filter((id) => id > 0), bonusIds };
}
