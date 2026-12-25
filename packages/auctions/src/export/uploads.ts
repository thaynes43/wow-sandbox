import { sql } from "drizzle-orm";
import type { Database } from "@wow/db";
import { Pacer, UploadDesk, UploadNotStarted, uploadStatus, withDeadline, type Log, type UploadVia } from "@wow/uploads";
import { chooseHouse } from "./choose-house.js";
import { compareWithBlizzard } from "./compare.js";
import { ExportHeld } from "./errors.js";
import { EXPORT_LIMITS } from "./limits.js";
import { findUploadMarket, UPLOAD_MARKETS, type UploadMarket } from "./market-key.js";
import { readExport } from "./read-export.js";
import type { Skipped } from "./scan-file.js";
import { deleteScan, storeScan, withdrawNames } from "./store.js";
import { summarizeHouse } from "./summarize-house.js";

// An upload from start to finish (ADR-008): who may start one, the one-time
// links agents use, reading the file, and what is kept about it.

export type UploadStatus =
  | "waiting"
  | "expired"
  | "reading"
  | "stored"
  | "duplicate"
  | "held"
  | "refused"
  | "failed"
  | "removed";

export interface Upload {
  id: string;
  status: UploadStatus;
  /** One line for people when there is something to say. */
  message: string | null;
  reason: string | null;
  marketSlug: string;
  marketLabel: string;
  via: UploadVia;
  /** The PC that sent it by itself. Null for the other ways, and once that PC was removed. */
  pcId: string | null;
  pcName: string | null;
  scannedAt: Date | null;
  complete: boolean | null;
  listings: number | null;
  items: number | null;
  namesAdded: number | null;
  skipped: Skipped;
  createdAt: Date;
  finishedAt: Date | null;
  linkExpiresAt: Date | null;
}

export const UPLOAD_LIST_MAX = 20;
export const FULL_SCAN_TIP = "Upload right after a full scan for the best result.";

export { UploadNotStarted };

const desk = new UploadDesk("auctions", EXPORT_LIMITS);

const date = (v: unknown): Date | null => (v ? new Date(v as string) : null);
const int = (v: unknown): number | null => (v === null || v === undefined ? null : Number(v));

const SELECT_UPLOAD = sql`
  SELECT id, ${uploadStatus} AS status, reason, message, market_slug, via, pc_id,
         (SELECT p.name FROM public.upload_pcs p WHERE p.id = pc_id) AS pc_name, scanned_at, complete, listings, items,
         names_added, skipped, created_at, finished_at, link_expires_at
    FROM auctions.uploads`;

function toUpload(row: Record<string, unknown>): Upload {
  const slug = String(row.market_slug);
  const skipped = (row.skipped ?? {}) as Partial<Skipped>;
  return {
    id: String(row.id),
    status: row.status as UploadStatus,
    message: (row.message as string | null) ?? null,
    reason: (row.reason as string | null) ?? null,
    marketSlug: slug,
    marketLabel: findUploadMarket(slug)?.label ?? slug,
    via: row.via as UploadVia,
    pcId: (row.pc_id as string | null) ?? null,
    pcName: (row.pc_name as string | null) ?? null,
    scannedAt: date(row.scanned_at),
    complete: (row.complete as boolean | null) ?? null,
    listings: int(row.listings),
    items: int(row.items),
    namesAdded: int(row.names_added),
    skipped: { bad: skipped.bad ?? 0, multiBonus: skipped.multiBonus ?? 0, gone: skipped.gone ?? 0 },
    createdAt: new Date(row.created_at as string),
    finishedAt: date(row.finished_at),
    linkExpiresAt: date(row.link_expires_at),
  };
}

// --- starting ---------------------------------------------------------------

function requireMarket(slug: string): UploadMarket {
  const market = findUploadMarket(slug);
  if (!market) throw new UploadNotStarted("unknown_market", `Choose one of: ${UPLOAD_MARKETS.map((m) => m.slug).join(", ")}.`);
  return market;
}

export interface StartedUpload {
  id: string;
  userId: string;
  market: UploadMarket;
}

/** An upload by its signed-in user, or by a PC of theirs. */
export async function startUpload(db: Database, input: { userId: string; market: string; pcId?: string }): Promise<StartedUpload> {
  const market = requireMarket(input.market);
  return { id: await desk.start(db, input.userId, { market_slug: market.slug }, input.pcId), userId: input.userId, market };
}

/** Throws UploadNotStarted when the person has used up their uploads for now. */
export const requireUploadAllowance = (db: Database, userId: string): Promise<void> => desk.requireAllowance(db, userId);

/** A one-time link for an agent. Only its hash is stored. */
export async function createUploadLink(
  db: Database,
  input: { userId: string; market: string },
): Promise<{ id: string; token: string; expiresAt: Date; market: UploadMarket }> {
  const market = requireMarket(input.market);
  return { ...(await desk.createLink(db, input.userId, { market_slug: market.slug })), market };
}

/** Whose link it is and for what, without spending it. */
export async function findUploadLink(db: Database, token: string): Promise<{ userId: string; marketSlug: string; expiresAt: Date }> {
  const { userId, expiresAt, row } = await desk.findLink(db, token);
  return { userId, expiresAt, marketSlug: String(row.market_slug) };
}

/** Spends the link. Of two requests with the same link, one gets it. */
export async function claimUploadLink(db: Database, token: string): Promise<StartedUpload> {
  const { id, userId, row } = await desk.claimLink(db, token);
  return { id, userId, market: requireMarket(String(row.market_slug)) };
}

// --- reading ----------------------------------------------------------------

/**
 * Takes one of the process's reading slots, or throws "busy". Take it before
 * spending a link, and always release it.
 */
export const takeUploadSlot = (): (() => void) => desk.takeSlot();

/** Reads the file, stores the scan and records what happened. Never throws for a bad file. */
export async function runUpload(
  db: Database,
  upload: StartedUpload,
  body: AsyncIterable<Uint8Array>,
  options: { log?: Log; now?: () => number } = {},
): Promise<Upload> {
  const log = options.log ?? (() => {});
  const now = Math.floor((options.now?.() ?? Date.now()) / 1000);
  const began = performance.now();
  const pacer = new Pacer();
  try {
    const houses = await readExport(withDeadline(body, EXPORT_LIMITS.uploadMs), pacer);
    const { house, scan } = chooseHouse(houses, upload.market, now);
    const summary = await summarizeHouse(house, scan, now, pacer);
    const scannedAt = new Date(scan.at * 1000);
    const verdict = await compareWithBlizzard(db, { marketSlug: upload.market.slug, scannedAt, rows: summary.rows });
    if (verdict === "different") {
      throw new ExportHeld(
        `The prices don't look like ${upload.market.label} at that time, so the scan is on hold and was not stored. Check the market and upload again.`,
      );
    }
    const stored = await storeScan(db, { userId: upload.userId, market: upload.market, scan, summary });
    const message =
      stored.status === "duplicate"
        ? "This scan was already uploaded."
        : !scan.complete
          ? "Used as newest prices only, not for history or records."
          : stored.newest
            ? null
            : "Older than the newest scan, so it was added to the history only.";
    await db.execute(sql`
      UPDATE auctions.uploads
         SET status = ${stored.status}, reason = ${stored.status === "stored" && !scan.complete ? "partial" : null}, message = ${message},
             scan_id = ${stored.scanId}, scanned_at = ${scannedAt}, complete = ${scan.complete},
             listings = ${summary.listings}, items = ${summary.items},
             names_added = ${stored.status === "stored" ? stored.namesAdded : 0},
             skipped = ${JSON.stringify(summary.skipped)}::jsonb, finished_at = now()
       WHERE id = ${upload.id}`);
    log("upload.done", {
      upload: upload.id,
      market: upload.market.slug,
      status: stored.status,
      complete: scan.complete,
      listings: summary.listings,
      variants: summary.rows.length,
      ms: Math.round(performance.now() - began),
      longestSliceMs: Math.round(pacer.longest),
    });
  } catch (error) {
    await desk.fail(db, upload.id, error, log);
  }
  return (await getUpload(db, { userId: upload.userId, id: upload.id }))!;
}

// --- looking back -----------------------------------------------------------

const UUID = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;

/** One of the user's own uploads. */
export async function getUpload(db: Database, input: { userId: string; id: string }): Promise<Upload | null> {
  if (!UUID.test(input.id)) return null;
  const result = await db.execute(sql`${SELECT_UPLOAD} WHERE id = ${input.id} AND user_id = ${input.userId}`);
  return result.rows[0] ? toUpload(result.rows[0]) : null;
}

/** The user's own uploads, newest first. Links nobody used are left out. */
export async function listUploads(db: Database, userId: string, limit = 10): Promise<Upload[]> {
  const max = Math.min(UPLOAD_LIST_MAX, Math.max(1, Math.trunc(limit)));
  const result = await db.execute(sql`
    ${SELECT_UPLOAD} WHERE user_id = ${userId} AND NOT (status = 'waiting' AND link_expires_at <= now())
     ORDER BY created_at DESC LIMIT ${max}`);
  return result.rows.map(toUpload);
}

/** The last upload of each of the user's PCs. */
export async function listLastPcUploads(db: Database, userId: string): Promise<Upload[]> {
  const result = await db.execute(sql`
    ${SELECT_UPLOAD} WHERE id IN (
      SELECT DISTINCT ON (u.pc_id) u.id FROM auctions.uploads u
       WHERE u.user_id = ${userId} AND u.pc_id IS NOT NULL ORDER BY u.pc_id, u.created_at DESC)`);
  return result.rows.map(toUpload);
}

/** The market this person chose last, to offer it again. */
export async function lastUploadMarket(db: Database, userId: string): Promise<string | null> {
  const result = await db.execute(sql`
    SELECT market_slug FROM auctions.uploads WHERE user_id = ${userId} ORDER BY created_at DESC LIMIT 1`);
  return (result.rows[0]?.market_slug as string | undefined) ?? null;
}

/** Takes back one of the user's own uploads: its scan and prices go. Names stay. */
export async function removeUpload(db: Database, input: { userId: string; id: string }): Promise<boolean> {
  if (!UUID.test(input.id)) return false;
  return db.transaction(async (tx) => {
    const found = await tx.execute(sql`
      SELECT scan_id FROM auctions.uploads
       WHERE id = ${input.id} AND user_id = ${input.userId} AND status = 'stored' FOR UPDATE`);
    if (!found.rows[0]) return false;
    if (found.rows[0].scan_id !== null) await deleteScan(tx, Number(found.rows[0].scan_id));
    await tx.execute(sql`UPDATE auctions.uploads SET status = 'removed', reason = NULL, message = NULL WHERE id = ${input.id}`);
    return true;
  });
}

/** For the remove-uploads job, which is told an address. */
export async function findPersonByEmail(db: Database, email: string): Promise<string | null> {
  const result = await db.execute(sql`SELECT id FROM public.users WHERE lower(email) = lower(${email})`);
  return (result.rows[0]?.id as string | undefined) ?? null;
}

/** Everything one person uploaded, gone: scans, prices and the names only they gave. */
export async function removeUploadsOf(
  db: Database,
  input: { userId: string; dryRun: boolean },
): Promise<{ scans: number; names: number }> {
  return db.transaction(async (tx) => {
    const scans = await tx.execute(sql`SELECT id FROM auctions.scans WHERE uploaded_by = ${input.userId} AND source = 'upload'`);
    const names = await tx.execute(sql`
      SELECT count(*)::int AS n FROM auctions.name_reports WHERE user_id = ${input.userId} AND kind = 'item'`);
    if (!input.dryRun) {
      for (const row of scans.rows) await deleteScan(tx, Number(row.id));
      await withdrawNames(tx, input.userId);
      await tx.execute(sql`
        UPDATE auctions.uploads SET status = 'removed', reason = NULL, message = NULL WHERE user_id = ${input.userId} AND status = 'stored'`);
    }
    return { scans: scans.rows.length, names: Number(names.rows[0]!.n) };
  });
}
