import { ExportRefused } from "./errors.js";
import { EARLIEST_SCAN } from "./limits.js";
import type { House } from "./scan-file.js";

// Which scan a picture shows, and whether it is complete (ADR-008).
//
// The addon keeps one merged picture per auction house. A complete, unfiltered
// scan sets LastFullScan and drops everything it did not see. After that every
// search the player makes updates some listings and removes all whose time has
// run out, without adding what was listed meanwhile. Hours later most of the
// scan can be gone while LastFullScan still says when it was. So a picture is
// complete only while nearly all of that scan's listings are still in it:
//
//   * nothing can have been removed yet: the last search ended within 30
//     minutes of the scan, the shortest time-left class the addon tracks; or
//   * the addon's records reach back to the scan (it keeps three) and show
//     that at most 2% of its listings were removed since.
//
// Anything else is partial.

const SHORTEST_CLASS = 30 * 60;
const MAX_REMOVED_SHARE = 0.02;
/** Clocks differ a little; the database allows the same. */
const CLOCK_SLACK = 5 * 60;

export interface PickedScan {
  /** Unix seconds: when the scan ended. */
  at: number;
  complete: boolean;
  /** Only listings seen since this moment belong to the scan. */
  from: number;
}

export function pickScan(house: House, now: number): PickedScan {
  const full = house.lastFullScan;
  const incomplete = house.records
    .filter((r) => r.full && r.incomplete && r.scanCount > 0 && r.start > 0 && r.end >= r.start && r.end > (full ?? 0))
    .sort((a, b) => b.end - a.end)[0];

  // A newer full scan that broke off, if it holds most of the picture.
  if (incomplete) {
    let since = 0;
    for (let i = 0; i < house.count; i++) if (house.seen[i]! >= incomplete.start) since++;
    if (since * 2 >= house.count) return checkTime({ at: incomplete.end, complete: false, from: incomplete.start }, now);
  }
  if (full === null) {
    throw new ExportRefused("no_full_scan", "The file has no full scan. Do a full scan with Auctioneer, type /reload and upload again.");
  }
  return checkTime({ at: full, complete: isIntact(house, full), from: 0 }, now);
}

function isIntact(house: House, full: number): boolean {
  if (house.updated - full <= SHORTEST_CLASS) return true;
  const own = house.records.find((r) => r.full && !r.incomplete && r.end === full);
  if (!own || own.currentCount <= 0) return false;
  const removed = house.records.filter((r) => r.end > full).reduce((sum, r) => sum + r.removed, 0);
  return removed / own.currentCount <= MAX_REMOVED_SHARE;
}

function checkTime(scan: PickedScan, now: number): PickedScan {
  if (scan.at > now + CLOCK_SLACK) {
    throw new ExportRefused("bad_time", "The scan is dated in the future. Check the clock on the PC that made it.");
  }
  if (scan.at < EARLIEST_SCAN) {
    throw new ExportRefused("bad_time", "The scan is dated before WoW Forever came out. Check the clock on the PC that made it.");
  }
  return scan;
}
