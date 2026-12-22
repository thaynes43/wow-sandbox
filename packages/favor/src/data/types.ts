import type { SOURCES } from "./sources.js";

export type SourceId = keyof typeof SOURCES;

/**
 * Confirmed: two or more independent sites agree. Where one differs, the
 * record's `note` says so.
 */
export type Status = "confirmed" | "unconfirmed";

export type Faction = "alliance" | "horde";

export type Rank = "Apprentice" | "Journeyman" | "Expert" | "Artisan";
export type CrateContents = "Herbs" | "Ore" | "Textiles" | "Curiosities" | "Fabrics" | "Ingots" | "Parts";

export interface CrateFill {
  itemId: number;
  quantity: number;
}

export interface Crate {
  itemId: number;
  name: string;
  rank: Rank;
  kind: CrateContents;
  /** The game's item quality: 1 white, 2 green. */
  quality: number;
  /** Character level needed to open and fill it. */
  minLevel: number;
  favor: number;
  favorStatus: Status;
  sealedItemId: number;
  /** One of these fills the crate, never a mix. */
  fills: CrateFill[];
  contentsStatus: Status;
  favorSources: SourceId[];
  contentsSources: SourceId[];
  /** The day someone last compared this record with its sources, YYYY-MM-DD. */
  checked: string;
  note?: string;
}

export interface Material {
  itemId: number;
  name: string;
  quality: number;
}

export const PROFESSIONS = [
  "Alchemy",
  "Blacksmithing",
  "Cooking",
  "Enchanting",
  "Engineering",
  "Leatherworking",
  "Tailoring",
] as const;
export type Profession = (typeof PROFESSIONS)[number];

export type Standing = "Friendly" | "Honored" | "Revered" | "Exalted";
export type RewardKind = "recipe" | "title" | "tool" | "tabard" | "toy" | "pet" | "mount";

export interface Reward {
  itemId: number;
  /** The Horde camp's item, where it is a different one. */
  hordeItemId?: number;
  name: string;
  hordeName?: string;
  kind: RewardKind;
  quality: number;
  profession: Profession | null;
  skill: number | null;
  standing: Standing | null;
  favor: number;
  /** Money the vendor asks on top of the favor. */
  copper?: number;
  status: Status;
  sources: SourceId[];
  checked: string;
  /** Players can trade it, so it can also turn up on the auction house. */
  sellable?: true;
  note?: string;
}
