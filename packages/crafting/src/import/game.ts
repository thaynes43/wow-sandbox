import { PROFESSIONS, type ItemRow, type Profession } from "../data/types.js";

// The recipes in the game's own tables (one CSV per table, see fetch.ts).

export const GAME_TABLES = [
  "SkillLine",
  "SkillLineAbility",
  "TradeSkillCategory",
  "SpellName",
  "SpellReagents",
  "SpellEffect",
  "SpellTotems",
  "TotemCategory",
  "SpellCastingRequirements",
  "SpellFocusObject",
  "SpellCooldowns",
  "SpellCategories",
  "ItemSparse",
  "ItemEffect",
  "ItemXItemEffect",
] as const;
export type GameTable = (typeof GAME_TABLES)[number];
export type GameTables = Record<GameTable, Record<string, string>[]>;

const EFFECT_CREATE_ITEM = "24";
const EFFECT_ENCHANT_ITEM = "53";
const TRIGGER_LEARN = "6";
/** Known from the start of the profession. */
const ACQUIRED_WITH_SKILL = "1";
const BINDS_ON_PICKUP = "1";
/** Shorter cooldowns do not limit anyone. */
const COOLDOWN_MIN_SECONDS = 600;
/** Recipes of another game mode that the tables still carry. */
const LEFTOVER_CATEGORY = "SEASON OF DISCOVERY";

export interface GameRecipe {
  id: number;
  name: string;
  profession: Profession;
  makes: number | null;
  enchant: boolean;
  count: number;
  range?: [number, number];
  materials: [number, number][];
  /** The lowest skill one of its recipe items asks for. */
  itemSkill: number | null;
  startsWith: boolean;
  /** The skill at which it turns yellow. */
  yellow: number;
  tools: string[];
  place: string | null;
  cooldown: number | null;
  cooldownGroup: number | null;
  /** Items that teach it, also ones the tables have no record of. */
  taughtBy: number[];
}

export interface GameData {
  recipes: GameRecipe[];
  leftovers: number;
  items: Map<number, ItemRow>;
  spellNames: Map<number, string>;
  /** What a vendor asks for one, in copper, if a vendor sells it at all. */
  basePrices: Map<number, number>;
}

const group = (rows: Record<string, string>[], key: string) => {
  const out = new Map<string, Record<string, string>[]>();
  for (const row of rows) {
    const list = out.get(row[key]!);
    if (list) list.push(row);
    else out.set(row[key]!, [row]);
  }
  return out;
};
const names = (rows: Record<string, string>[], column = "Name_lang") => new Map(rows.map((r) => [r.ID!, r[column]!]));

function column(row: Record<string, string>, name: string): string {
  const value = row[name];
  if (value === undefined) throw new Error(`The game's tables no longer have the column ${name}`);
  return value;
}

/** How many a craft makes. No variance: the base, where 0 means 1. Otherwise the base is the middle of a range. */
export function countOf(base: number, variance: number): { count: number; range?: [number, number] } {
  if (variance === 0) return { count: Math.max(1, base) };
  const low = Math.max(1, Math.round(base * (1 - variance / 2)));
  const high = Math.round(base * (1 + variance / 2));
  return { count: (low + high) / 2, range: [low, high] };
}

export function readGameTables(t: GameTables): GameData {
  const spellNames = names(t.SpellName);
  const categories = names(t.TradeSkillCategory);
  const toolNames = names(t.TotemCategory);
  const placeNames = names(t.SpellFocusObject);
  const lineNames = names(t.SkillLine, "DisplayName_lang");
  const reagents = new Map(t.SpellReagents.map((r) => [column(r, "SpellID"), r]));
  const effects = group(t.SpellEffect, "SpellID");
  const totems = group(t.SpellTotems, "SpellID");
  const places = new Map(t.SpellCastingRequirements.map((r) => [column(r, "SpellID"), column(r, "RequiresSpellFocus")]));
  const cooldowns = group(t.SpellCooldowns, "SpellID");
  const cooldownGroups = new Map(t.SpellCategories.map((r) => [column(r, "SpellID"), Number(column(r, "Category"))]));

  const items = new Map<number, ItemRow>();
  const basePrices = new Map<number, number>();
  const itemSkills = new Map<string, number>();
  for (const r of t.ItemSparse) {
    const id = Number(r.ID);
    items.set(id, {
      id,
      name: column(r, "Display_lang"),
      quality: Number(column(r, "OverallQualityID")),
      ...(column(r, "Bonding") === BINDS_ON_PICKUP ? { binds: true as const } : {}),
    });
    basePrices.set(id, Number(column(r, "BuyPrice")) / Math.max(1, Number(column(r, "VendorStackCount"))));
    itemSkills.set(r.ID!, Number(column(r, "RequiredSkillRank")));
  }

  const learnEffects = new Map(t.ItemEffect.filter((e) => column(e, "TriggerType") === TRIGGER_LEARN).map((e) => [e.ID!, column(e, "SpellID")]));
  const taughtBy = new Map<string, string[]>();
  for (const link of t.ItemXItemEffect) {
    const spell = learnEffects.get(column(link, "ItemEffectID"));
    if (spell) taughtBy.set(spell, [...(taughtBy.get(spell) ?? []), link.ItemID!]);
  }

  const recipes: GameRecipe[] = [];
  const seen = new Set<string>();
  let leftovers = 0;
  for (const ability of t.SkillLineAbility) {
    const profession = lineNames.get(column(ability, "SkillLine")) as Profession;
    const spell = column(ability, "Spell");
    const need = reagents.get(spell);
    if (!PROFESSIONS.includes(profession) || !need) continue;
    const materials: [number, number][] = [];
    for (let k = 0; k < 8; k++) {
      const item = Number(column(need, `Reagent_${k}`));
      const quantity = Number(column(need, `ReagentCount_${k}`));
      if (item > 0 && quantity > 0) materials.push([item, quantity]);
    }
    if (materials.length === 0) continue;
    if (categories.get(column(ability, "TradeSkillCategoryID")) === LEFTOVER_CATEGORY) {
      leftovers++;
      continue;
    }
    if (seen.has(spell)) throw new Error(`Recipe ${spell} belongs to two professions`);
    seen.add(spell);

    const own = effects.get(spell) ?? [];
    const made = own.filter((e) => column(e, "Effect") === EFFECT_CREATE_ITEM && column(e, "EffectItemType") !== "0");
    if (made.length > 1) throw new Error(`Recipe ${spell} makes several items`);
    const result = made[0];
    const skills = (taughtBy.get(spell) ?? []).map((id) => itemSkills.get(id) ?? 0).filter((s) => s > 0);
    const wait = Math.max(0, ...(cooldowns.get(spell) ?? []).map((c) => Math.max(Number(column(c, "RecoveryTime")), Number(column(c, "CategoryRecoveryTime"))))) / 1000;
    const shared = (cooldowns.get(spell) ?? []).some((c) => Number(column(c, "CategoryRecoveryTime")) > 0);
    const focus = places.get(spell) ?? "0";

    recipes.push({
      id: Number(spell),
      name: spellNames.get(spell) ?? `Recipe ${spell}`,
      profession,
      makes: result ? Number(result.EffectItemType) : null,
      enchant: own.some((e) => e.Effect === EFFECT_ENCHANT_ITEM),
      ...(result ? countOf(Number(column(result, "EffectBasePointsF")), Number(column(result, "Variance"))) : { count: 1 }),
      materials,
      itemSkill: skills.length > 0 ? Math.min(...skills) : null,
      startsWith: column(ability, "AcquireMethod") === ACQUIRED_WITH_SKILL,
      yellow: Number(column(ability, "TrivialSkillLineRankLow")),
      tools: (totems.get(spell) ?? []).flatMap((r) => [
        ...[column(r, "RequiredTotemCategoryID_0"), column(r, "RequiredTotemCategoryID_1")].filter((c) => c !== "0").map((c) => toolNames.get(c) ?? `Tool ${c}`),
        ...[column(r, "Totem_0"), column(r, "Totem_1")].filter((i) => i !== "0").map((i) => items.get(Number(i))?.name ?? `Item ${i}`),
      ]),
      place: focus === "0" ? null : (placeNames.get(focus) ?? null),
      cooldown: wait >= COOLDOWN_MIN_SECONDS ? wait : null,
      cooldownGroup: wait >= COOLDOWN_MIN_SECONDS && shared ? (cooldownGroups.get(spell) ?? null) : null,
      taughtBy: (taughtBy.get(spell) ?? []).map(Number).sort((a, b) => a - b),
    });
  }
  return { recipes, leftovers, items, basePrices, spellNames: new Map([...spellNames].map(([id, name]) => [Number(id), name])) };
}
