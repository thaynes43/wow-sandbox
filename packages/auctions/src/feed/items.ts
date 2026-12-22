import { setTimeout as sleep } from "node:timers/promises";
import { parseCategory, parseDetails, type ItemCategory, type ItemDetails } from "../details.js";
import { BlizzardError, staticNamespace, type BlizzardClient } from "./blizzard.js";
import type { Region } from "./config.js";

// Item names and details from Blizzard's item endpoint (ADR-003, ADR-005), one
// call for both, paced far below Blizzard's limits (36,000 calls an hour).
// About a third of the items on Forever's auction houses have no entry there
// (404); those are recorded as not found and the site shows "Item <id>".

export interface ItemResult {
  itemId: number;
  found: boolean;
  name: string | null;
  quality: number | null;
  category: ItemCategory | null;
  details: ItemDetails | null;
}

const notFound = (itemId: number): ItemResult => ({ itemId, found: false, name: null, quality: null, category: null, details: null });

export function parseItem(itemId: number, body: unknown): ItemResult {
  const details = parseDetails(itemId, body);
  if (!details) return notFound(itemId);
  return { itemId, found: true, name: details.name, quality: details.quality ?? null, category: parseCategory(body), details };
}

export interface LookupResult {
  asked: number;
  found: number;
  /** Ids whose lookup failed. They wait for the next run. */
  failed: number[];
  /** Why it ended early: Blizzard's error, or "time". The rest wait for the next run. */
  stoppedBy: string | null;
}

/** Looked-up items are stored this many at a time, so a run that is cut off keeps what it has. */
const STORE_EVERY = 100;
/** One item that keeps failing must not hold up the rest; this many in a row is Blizzard failing. */
const MAX_FAILURES_IN_A_ROW = 5;
const REFUSED = [401, 403, 429];

export async function lookUpItems(
  client: BlizzardClient,
  region: Region,
  ids: readonly number[],
  options: { pauseMs: number; until: Date; now: () => Date; store: (items: ItemResult[]) => Promise<void> },
): Promise<LookupResult> {
  const result: LookupResult = { asked: 0, found: 0, failed: [], stoppedBy: null };
  let failuresInARow = 0;
  let batch: ItemResult[] = [];
  const flush = async () => {
    if (batch.length > 0) await options.store(batch);
    batch = [];
  };
  for (const [i, itemId] of ids.entries()) {
    if (options.now() >= options.until) {
      result.stoppedBy = "time";
      break;
    }
    if (i > 0 && options.pauseMs > 0) await sleep(options.pauseMs);
    try {
      const answer = await client.get(region, `/data/wow/item/${itemId}`, staticNamespace(region), { allow404: true });
      const item = answer.status === 200 ? parseItem(itemId, answer.body) : notFound(itemId);
      batch.push(item);
      result.asked++;
      if (item.found) result.found++;
      failuresInARow = 0;
    } catch (error) {
      result.failed.push(itemId);
      const refused = error instanceof BlizzardError && REFUSED.includes(error.status ?? 0);
      if (refused || ++failuresInARow >= MAX_FAILURES_IN_A_ROW) {
        result.stoppedBy = error instanceof Error ? error.message : String(error);
        break;
      }
    }
    if (batch.length >= STORE_EVERY) await flush();
  }
  await flush();
  return result;
}
