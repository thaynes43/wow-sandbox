import { setTimeout as sleep } from "node:timers/promises";
import type { BlizzardClient } from "./blizzard.js";
import { staticNamespace } from "./blizzard.js";
import type { Region } from "./config.js";
import type { NameResult } from "./store.js";

// Item names from Blizzard's item endpoint (ADR-003), a few hundred per run
// and paced, far below Blizzard's limits (36,000 calls an hour). About a third
// of the items on Forever's auction houses have no entry there (404); those
// are recorded as not found and the site shows "Item <id>".

const QUALITY: Record<string, number> = {
  POOR: 0,
  COMMON: 1,
  UNCOMMON: 2,
  RARE: 3,
  EPIC: 4,
  LEGENDARY: 5,
  ARTIFACT: 6,
  HEIRLOOM: 7,
};

export function parseItem(itemId: number, body: unknown): NameResult {
  const item = body as { id?: unknown; name?: unknown; quality?: { type?: unknown } } | null;
  // Control characters (U+0000 included, which Postgres text refuses) are dropped.
  // eslint-disable-next-line no-control-regex
  const name = typeof item?.name === "string" ? item.name.replace(/[\u0000-\u001f\u007f]/g, "").trim().slice(0, 200) : "";
  if (item?.id !== itemId || !name) return { itemId, found: false, name: null, quality: null };
  const quality = typeof item.quality?.type === "string" ? (QUALITY[item.quality.type] ?? null) : null;
  return { itemId, found: true, name, quality };
}

export interface NameLookup {
  names: NameResult[];
  /** Set when a lookup failed for a reason other than 404; the rest wait for the next run. */
  stoppedBy: string | null;
}

export async function lookUpNames(
  client: BlizzardClient,
  region: Region,
  ids: readonly number[],
  pauseMs: number,
): Promise<NameLookup> {
  const names: NameResult[] = [];
  for (const [i, itemId] of ids.entries()) {
    if (i > 0 && pauseMs > 0) await sleep(pauseMs);
    try {
      const result = await client.get(region, `/data/wow/item/${itemId}`, staticNamespace(region), { allow404: true });
      names.push(result.status === 200 ? parseItem(itemId, result.body) : { itemId, found: false, name: null, quality: null });
    } catch (error) {
      return { names, stoppedBy: error instanceof Error ? error.message : String(error) };
    }
  }
  return { names, stoppedBy: null };
}
