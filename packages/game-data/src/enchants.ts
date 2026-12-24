// What enchants are called (ADR-015). An item link carries an enchant as a
// number; the game's own table has its words, some with a number to fill in:
// "Armor +$k1" is the first effect's points, "+$1220596M1%" the points of
// another spell's first effect.

export const ENCHANT_TABLES = ["SpellItemEnchantment", "SpellEffect"] as const;
export type EnchantTables = Record<(typeof ENCHANT_TABLES)[number], Record<string, string>[]>;

export interface GameEnchant {
  id: number;
  name: string;
}

export interface GameEnchants {
  enchants: GameEnchant[];
  /** Enchants whose words need a number the tables do not give. They are left out: half a name misleads. */
  unreadable: GameEnchant[];
}

function field(row: Record<string, string>, column: string): string {
  const value = row[column];
  if (value === undefined) throw new Error(`The game's tables no longer have the column ${column}`);
  return value;
}

const OWN_POINTS = /\$k([123])/g;
const SPELL_POINTS = /\$(\d+)[Mms]([1-9])/g;

export function buildEnchants(t: EnchantTables): GameEnchants {
  const points = new Map<string, number>();
  for (const e of t.SpellEffect) {
    // Another difficulty has numbers of its own, and a range is not one number.
    if (field(e, "DifficultyID") !== "0" || Number(field(e, "Variance")) !== 0) continue;
    points.set(`${field(e, "SpellID")}.${Number(field(e, "EffectIndex")) + 1}`, Number(field(e, "EffectBasePointsF")));
  }
  const out: GameEnchants = { enchants: [], unreadable: [] };
  for (const r of t.SpellItemEnchantment) {
    const id = Number(field(r, "ID"));
    const words = field(r, "Name_lang").replace(/\s+/g, " ").trim();
    if (!words) continue;
    // A number that is missing or 0 leaves its placeholder standing.
    const put = (placeholder: string, value: number | undefined) => (value && Number.isInteger(value) ? String(value) : placeholder);
    const name = words
      .replace(OWN_POINTS, (all, n: string) => put(all, Number(field(r, `EffectPointsMin_${Number(n) - 1}`))))
      .replace(SPELL_POINTS, (all, spell: string, n: string) => put(all, points.get(`${spell}.${n}`)));
    (name.includes("$") ? out.unreadable : out.enchants).push({ id, name });
  }
  if (out.enchants.length === 0) throw new Error("The game's tables name no enchant");
  const byId = (a: GameEnchant, b: GameEnchant) => a.id - b.id;
  return { enchants: out.enchants.sort(byId), unreadable: out.unreadable.sort(byId) };
}
