import { REWARDS } from "./rewards.js";
import type { Profession, Reward } from "./types.js";

export interface RewardFilter {
  profession?: Profession | "none";
  query?: string;
  /** What each reward does, by item id, so "agility" finds the recipes that give it. */
  lines?: Readonly<Record<number, string | null>>;
}

/** Rewards by profession ("none" for the rest) and by words in the name or in what they do, in the file's order. */
export function searchRewards({ profession, query = "", lines = {} }: RewardFilter): Reward[] {
  const words = query.toLowerCase().split(/\s+/).filter(Boolean);
  return REWARDS.filter((r) => {
    if (profession === "none" ? r.profession !== null : profession && r.profession !== profession) return false;
    const text = `${r.name} ${r.hordeName ?? ""} ${r.kind} ${lines[r.itemId] ?? ""}`.toLowerCase();
    return words.every((w) => text.includes(w));
  });
}
