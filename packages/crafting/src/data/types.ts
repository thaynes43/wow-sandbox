export const PROFESSIONS = [
  "Alchemy",
  "Blacksmithing",
  "Cooking",
  "Enchanting",
  "Engineering",
  "First Aid",
  "Fishing",
  "Herbalism",
  "Leatherworking",
  "Mining",
  "Skinning",
  "Tailoring",
] as const;
export type Profession = (typeof PROFESSIONS)[number];

/** Everyone can have these besides two others (allthings.how and Warcraft Tavern on Forever, 2026-12-22). */
export const SECONDARY_PROFESSIONS = ["Cooking", "First Aid", "Fishing"] as const satisfies readonly Profession[];

/** The game's skill cap (character level cap 60). */
export const SKILL_MAX = 300;

/** How someone comes to know a recipe. A recipe can have several. */
export const LEARN_KINDS = ["start", "trainer", "vendor", "favor", "quest", "drop", "event", "crafted"] as const;
export type LearnKind = (typeof LEARN_KINDS)[number];

/** `game`: the client's tables. `att`: AllTheThings. `checked`: corrected by hand (checked.ts). */
export type SourceId = "game" | "att" | "checked";

export interface RecipeSource {
  name: string;
  url: string;
  /** The game build the data describes. */
  build: string;
  /** The day the data was published, YYYY-MM-DD. */
  dated: string;
  /** The version read, where the source has one. */
  version?: string;
  license: string;
}

/** One line of recipes.json. */
export interface RecipeRow {
  /** The spell id. */
  id: number;
  name: string;
  profession: Profession;
  /** The specialization that can learn it. */
  spec?: string;
  /** The item it makes, null for an enchant. */
  makes: number | null;
  /** How many; the average when it varies. */
  count: number;
  /** Fewest and most, when it varies. */
  range?: [number, number];
  /** Item id and quantity. */
  materials: [number, number][];
  /** Skill needed to learn it, null when unknown. */
  skill: number | null;
  /** No source settles the skill; it may be lower. */
  skillUnsure?: true;
  /** What must be in the bags, and where to stand. */
  tools?: string[];
  place?: string;
  /** Seconds before it can be made again. */
  cooldown?: number;
  /** Recipes with the same number share their cooldown. */
  cooldownGroup?: number;
  /** Items that teach it. */
  taughtBy: number[];
  /** Empty: nobody has found how to learn it yet. */
  learned: LearnKind[];
  sources: SourceId[];
}

export interface ItemRow {
  id: number;
  name: string;
  /** 0 grey to 5 orange; null when the game's tables have no record of the item. */
  quality: number | null;
  /** Binds when picked up, so it cannot be traded. */
  binds?: true;
}

/** Who gathers it: a gathering profession, an enchanter who breaks down gear, or anyone who loots it. */
export const GATHER_KINDS = ["Herbalism", "Mining", "Skinning", "Fishing", "Enchanting", "Loot"] as const;
export type GatherKind = (typeof GATHER_KINDS)[number];

/** One way to gather a material (ADR-009). Without a row, nobody knows where it comes from. */
export interface GatherRow {
  id: number;
  by: GatherKind;
  /** The lowest skill that gets it, where the source says. */
  skill?: number;
  /** Turns up now and then; nobody collects a stack of it. */
  rare?: true;
  /** Only in dungeons and raids, or only part of the year. */
  where?: "dungeon" | "season";
}

export interface RecipeFile {
  sources: Record<SourceId, RecipeSource>;
  items: ItemRow[];
  recipes: RecipeRow[];
  gathering: GatherRow[];
}
