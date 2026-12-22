import { REWARDS } from "./rewards.js";
import type { Profession, Reward } from "./types.js";

export interface RewardFilter {
  profession?: Profession | "none";
  query?: string;
}

/** Rewards by profession ("none" for the rest) and by words in the name, in the file's order. */
export function searchRewards({ profession, query = "" }: RewardFilter): Reward[] {
  const words = query.toLowerCase().split(/\s+/).filter(Boolean);
  return REWARDS.filter((r) => {
    if (profession === "none" ? r.profession !== null : profession && r.profession !== profession) return false;
    const name = `${r.name} ${r.hordeName ?? ""} ${r.kind}`.toLowerCase();
    return words.every((w) => name.includes(w));
  });
}
