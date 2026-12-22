import type { Faction, Profession, SourceId } from "./types.js";

// Where crates are handed in and favor is spent, and the rules around it.

export interface Npc {
  name: string;
  npcId: number;
  /** Map coordinates in the camp's zone. */
  at: [number, number];
}

export interface Camp {
  company: string;
  zone: string;
  place: string;
  /** Takes the filled crates. */
  handIn: Npc;
  recipes: Record<Profession, Npc>;
  /** Tabard, toy and pet. */
  goods: Npc;
  mount: Npc;
  tools: Npc;
}

export const CAMPS: Record<Faction, Camp> = {
  alliance: {
    company: "Azeroth Commerce Authority",
    zone: "Redridge Mountains",
    place: "Three Corners",
    handIn: { name: "Marcy Baker", npcId: 256390, at: [9.5, 71.0] },
    recipes: {
      Alchemy: { name: "Nina Surefire", npcId: 256729, at: [10.8, 72.4] },
      Blacksmithing: { name: "Stondry Darkhammer", npcId: 256730, at: [10.4, 74.5] },
      Cooking: { name: "Kalsey Sanden", npcId: 256731, at: [10.8, 72.4] },
      Enchanting: { name: "Alynsia", npcId: 256732, at: [11.2, 71.4] },
      Engineering: { name: "Fritz Fizzle", npcId: 256733, at: [10.4, 74.2] },
      Leatherworking: { name: "Daniel Stitchsong", npcId: 256734, at: [10.0, 72.4] },
      Tailoring: { name: "Mivin Shadowweave", npcId: 256735, at: [10.0, 72.4] },
    },
    goods: { name: "Tamelyn Aldridge", npcId: 256389, at: [10.5, 71.5] },
    mount: { name: "Huey Sunnydale", npcId: 256736, at: [8.5, 71.9] },
    tools: { name: "Dianne Softstep", npcId: 256742, at: [9.1, 76.5] },
  },
  horde: {
    company: "Durotar Supply and Logistics",
    zone: "The Barrens",
    place: "West of the Crossroads",
    handIn: { name: "Dokimi", npcId: 256386, at: [50.0, 29.2] },
    recipes: {
      Alchemy: { name: "Apothecary Durelle", npcId: 248196, at: [49.8, 29.4] },
      Blacksmithing: { name: "Gor'mak", npcId: 248197, at: [49.8, 29.6] },
      Cooking: { name: "Aza'bek", npcId: 248198, at: [49.6, 29.4] },
      Enchanting: { name: "Beneris", npcId: 248199, at: [49.6, 29.8] },
      Engineering: { name: "Fizzlefuse", npcId: 248200, at: [49.8, 29.6] },
      Leatherworking: { name: "Pawani", npcId: 248201, at: [49.6, 29.6] },
      Tailoring: { name: "Jim'bek", npcId: 248202, at: [49.6, 29.4] },
    },
    goods: { name: "Gishah", npcId: 256384, at: [49.4, 29.4] },
    mount: { name: "Okamache", npcId: 256400, at: [49.6, 28.8] },
    tools: { name: "Kurvelk Shadowhoof", npcId: 256672, at: [49.8, 30.0] },
  },
};
export const CAMP_SOURCES: SourceId[] = ["wow-gg", "method-rewards"];

/**
 * Limits on earning favor. No source names one, and none says there is none.
 * If a daily limit turns up, put the number here and plans say how many days
 * they take.
 */
export const LIMITS: { cratesPerDay: number | null; checked: string } = {
  cratesPerDay: null,
  checked: "2026-12-22",
};

/**
 * What a character's first crates give once, on top of the crates themselves:
 * the Shipping Label quest after the first, "You're Hired!" after three more.
 */
export const FIRST_CRATES: { crates: number; favor: number; quest: string }[] = [
  { crates: 1, favor: 50, quest: "Shipping Label" },
  { crates: 4, favor: 25, quest: "You're Hired!" },
];
export const FIRST_CRATES_SOURCES: SourceId[] = ["blizzard-hotfixes", "wiki-shipping-label", "wow-professions"];
