import { PLAN_LIMITS } from "@wow/favor/data";

// What someone chose, kept in the URL so a plan can be shared or bookmarked:
//   r=251366,250381x2   rewards by item id, with a quantity when it is not 1
//   f=120               a favor amount, when no reward is chosen
//   have=40             favor the character has
//   new=1               the character never handed in a crate
//   lvl=35              character level, when not 60
//   own=248703x3,2840   crates and materials already owned
//   m=us-normal-horde   the market
// Anything malformed is dropped, never an error page.

export interface Entry {
  itemId: number;
  quantity: number;
}

export interface Choice {
  rewards: Entry[];
  favor: number | null;
  held: number;
  firstCrates: boolean;
  level: number;
  owned: Entry[];
}

type Params = Record<string, string | string[] | undefined>;

function entries(value: string | string[] | undefined, maxEntries: number, maxQuantity: number): Entry[] {
  // The form without script sends r=1&r=2; links use r=1,2.
  const text = Array.isArray(value) ? value.join(",") : (value ?? "");
  const found = new Map<number, number>();
  for (const part of text.split(",")) {
    const match = /^(\d{1,9})(?:x(\d{1,6}))?$/.exec(part.trim());
    if (!match) continue;
    const itemId = Number(match[1]);
    const quantity = Math.min(maxQuantity, Number(match[2] ?? 1));
    if (itemId > 0 && quantity > 0 && (found.has(itemId) || found.size < maxEntries)) found.set(itemId, quantity);
  }
  return [...found].map(([itemId, quantity]) => ({ itemId, quantity }));
}

function whole(value: string | string[] | undefined): number | null {
  return typeof value === "string" && /^\d{1,9}$/.test(value) ? Number(value) : null;
}

export function parseChoice(params: Params): Choice {
  return {
    rewards: entries(params.r, PLAN_LIMITS.rewards, PLAN_LIMITS.rewardQuantity),
    favor: Math.min(PLAN_LIMITS.amount, whole(params.f) ?? 0) || null,
    held: Math.min(PLAN_LIMITS.amount, whole(params.have) ?? 0),
    firstCrates: params.new === "1",
    level: Math.min(PLAN_LIMITS.levelMax, Math.max(PLAN_LIMITS.levelMin, whole(params.lvl) ?? PLAN_LIMITS.levelMax)),
    owned: entries(params.own, PLAN_LIMITS.owned, PLAN_LIMITS.ownedQuantity),
  };
}

const list = (items: Entry[]): string => items.map((e) => (e.quantity === 1 ? `${e.itemId}` : `${e.itemId}x${e.quantity}`)).join(",");

/** The query string for a choice, "" when it is all defaults. Commas stay readable. */
export function choiceQuery(choice: Choice, market: string | undefined): string {
  const parts: string[] = [];
  if (market) parts.push(`m=${encodeURIComponent(market)}`);
  if (choice.rewards.length > 0) parts.push(`r=${list(choice.rewards)}`);
  else if (choice.favor) parts.push(`f=${choice.favor}`);
  if (choice.held > 0) parts.push(`have=${choice.held}`);
  if (choice.firstCrates) parts.push("new=1");
  if (choice.level !== PLAN_LIMITS.levelMax) parts.push(`lvl=${choice.level}`);
  if (choice.owned.length > 0) parts.push(`own=${list(choice.owned)}`);
  return parts.length > 0 ? `?${parts.join("&")}` : "";
}
