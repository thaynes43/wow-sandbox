import { GATHER_KINDS, type GatherKind } from "@wow/crafting/types";

// What the recommendations page shows, kept in the URL so it can be shared or
// bookmarked. Whose professions they are for is never in it: that is the
// signed-in person.
//   way=farm-all    or farm-some, buy-all; left out, the way that brings most
//   n=20            crafts of each recipe: 1, 5 (the default) or 20
//   not=Loot        what the player does not gather, repeated for more
//   m=us-normal-horde
// Anything malformed is dropped, never an error page.

export const WAYS = ["farm-all", "farm-some", "buy-all"] as const;
export type Way = (typeof WAYS)[number];
export const AMOUNTS = [1, 5, 20] as const;
const DEFAULT_AMOUNT = 5;

export interface PlanChoice {
  way: Way | null;
  crafts: number;
  without: GatherKind[];
}

type Params = Record<string, string | string[] | undefined>;

export function parsePlanChoice(params: Params): PlanChoice {
  const without = [params.not ?? []].flat();
  return {
    way: WAYS.find((w) => w === params.way) ?? null,
    crafts: AMOUNTS.find((n) => String(n) === params.n) ?? DEFAULT_AMOUNT,
    without: GATHER_KINDS.filter((k) => without.includes(k)),
  };
}

/** The query string for a choice, "" when it is all defaults. */
export function planQuery(choice: PlanChoice, market: string | undefined): string {
  const params = new URLSearchParams();
  if (market) params.set("m", market);
  if (choice.way) params.set("way", choice.way);
  if (choice.crafts !== DEFAULT_AMOUNT) params.set("n", String(choice.crafts));
  for (const kind of choice.without) params.append("not", kind);
  return params.size > 0 ? `?${params.toString()}` : "";
}
