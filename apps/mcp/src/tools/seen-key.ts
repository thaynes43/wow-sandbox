import * as z from "zod";
import { namedHits, shownWatches, variantLabel, WATCH_LIMITS, type ShownWatch, type Watch } from "@wow/auctions";
import { money } from "./shared.js";

// How an agent says which matches it told its user about (ADR-010): each watch
// in an answer has a key that holds exactly what was named there, and the agent
// passes the keys back. The page does the same with the list it showed. A key
// is no permission: whose watch it is and what the data held is checked again.

/** "<watch>.<snapshot>.<suffix>:<price>,<suffix>:<price>" */
const KEY = /^([0-9a-f-]{36})\.(\d{1,15})\.(-?\d{1,10}:\d{1,16}(?:,-?\d{1,10}:\d{1,16})*)$/i;
const KEY_MAX = 400;

export function readSeenKey(key: string): ShownWatch | null {
  const [, watchId, snapshot, hits] = KEY.exec(key) ?? [];
  if (!watchId || !snapshot || !hits) return null;
  return {
    watchId,
    snapshotId: Number(snapshot),
    hits: hits.split(",").map((hit) => {
      const [suffixId, unitPrice] = hit.split(":").map(Number);
      return { suffixId: suffixId!, unitPrice: unitPrice! };
    }),
  };
}

/** What a watch's answer says of its matches: their key and, where several variants qualify, each by name. */
export function matchesView(w: Watch) {
  const [shown] = shownWatches([w]);
  if (!shown || shown.hits.length === 0) return {};
  const more = w.hits.length - shown.hits.length;
  return {
    ...(w.hits.length > 1
      ? { matches: namedHits(w).map((hit) => ({ suffixId: hit.suffixId, variant: variantLabel(hit.suffixId, hit.suffixName), unitPrice: money(hit.unitPrice), new: hit.isNew })) }
      : {}),
    ...(more > 0 ? { moreMatches: more } : {}),
    seenKey: `${shown.watchId}.${shown.snapshotId}.${shown.hits.map((hit) => `${hit.suffixId}:${hit.unitPrice}`).join(",")}`,
  };
}

const ASK_AGAIN = "Call auctions_get_watchlist, tell the user what is new there, and pass the seenKey of each watch you told them about as seenKeys.";

/** Agents connected before 2026-12-23 send `asOf` alone, which cannot say what was shown. They are told what to do instead. */
export const seenKeysArg = z
  .array(z.string().max(KEY_MAX), { error: (issue) => (issue.input === undefined ? `Nothing was marked as seen: this tool needs seenKeys, a time is not enough. ${ASK_AGAIN}` : undefined) })
  .min(1)
  .max(WATCH_LIMITS.perPerson)
  .describe("The seenKey of each watch the user was told about, copied unchanged.");

const WHY = "a key was changed on the way, its watch is gone, or its prices are more than a day old";
export const NOTHING_SEEN = `Nothing was marked as seen: ${WHY}. ${ASK_AGAIN}`;
export const NOT_SEEN = `These stay new: ${WHY}. ${ASK_AGAIN}`;
