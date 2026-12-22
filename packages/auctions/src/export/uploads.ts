import { createHash, randomBytes } from "node:crypto";
import { sql } from "drizzle-orm";
import type { Database } from "@wow/db";
import { chooseHouse } from "./choose-house.js";
import { compareWithBlizzard } from "./compare.js";
import { ExportHeld, ExportRefused } from "./errors.js";
import { EXPORT_LIMITS } from "./limits.js";
import { findUploadMarket, UPLOAD_MARKETS, type UploadMarket } from "./market-key.js";
import { Pacer } from "./pacer.js";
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
  via: "site" | "link";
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

/** Why an upload could not start. Nothing was read and a link is not spent. */
export class UploadNotStarted extends Error {
  constructor(
    readonly code: "busy" | "too_many" | "unknown_market" | "bad_link",
    message: string,
    /** False for a link this site never made: its sender is a stranger. */
    readonly known = true,
  ) {
    super(message);
    this.name = "UploadNotStarted";
  }
}

type Log = (event: string, fields: Record<string, unknown>) => void;

const hash = (token: string) => createHash("sha256").update(token).digest("hex");
const date = (v: unknown): Date | null => (v ? new Date(v as string) : null);
const int = (v: unknown): number | null => (v === null || v === undefined ? null : Number(v));

// A row still 'reading' this long after it started belonged to a process that died.
const STATUS = sql.raw(`CASE
  WHEN status = 'waiting' AND link_expires_at <= now() THEN 'expired'
  WHEN status = 'reading' AND started_at < now() - interval '20 minutes' THEN 'failed'
  ELSE status END`);

const SELECT_UPLOAD = sql`
  SELECT id, ${STATUS} AS status, reason, message, market_slug, via, scanned_at, complete, listings, items,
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
    via: row.via as "site" | "link",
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

async function requireAllowance(db: Database, userId: string): Promise<void> {
  const result = await db.execute(sql`
    SELECT count(*)::int AS n FROM auctions.uploads
     WHERE user_id = ${userId} AND created_at > now() - interval '24 hours'`);
  if (Number(result.rows[0]!.n) >= EXPORT_LIMITS.perUserPerDay) {
    throw new UploadNotStarted("too_many", `That is ${EXPORT_LIMITS.perUserPerDay} uploads in 24 hours. Try again later.`);
  }
}

export interface StartedUpload {
  id: string;
  userId: string;
  market: UploadMarket;
}

/** An upload from the site, by its signed-in user. */
export async function startUpload(db: Database, input: { userId: string; market: string }): Promise<StartedUpload> {
  const market = requireMarket(input.market);
  await requireAllowance(db, input.userId);
  const result = await db.execute(sql`
    INSERT INTO auctions.uploads (user_id, via, market_slug, status, started_at)
    VALUES (${input.userId}, 'site', ${market.slug}, 'reading', now()) RETURNING id`);
  return { id: String(result.rows[0]!.id), userId: input.userId, market };
}

/** A one-time link for an agent. Only its hash is stored. */
export async function createUploadLink(
  db: Database,
  input: { userId: string; market: string },
): Promise<{ id: string; token: string; expiresAt: Date; market: UploadMarket }> {
  const market = requireMarket(input.market);
  await requireAllowance(db, input.userId);
  const token = randomBytes(32).toString("base64url");
  const result = await db.execute(sql`
    INSERT INTO auctions.uploads (user_id, via, market_slug, status, link_hash, link_expires_at)
    VALUES (${input.userId}, 'link', ${market.slug}, 'waiting', ${hash(token)}, now() + make_interval(secs => ${EXPORT_LIMITS.linkMs / 1000}))
    RETURNING id, link_expires_at`);
  const row = result.rows[0]!;
  return { id: String(row.id), token, expiresAt: new Date(row.link_expires_at as string), market };
}

const BAD_LINK = "This upload link is wrong, used or expired. Ask for a new one.";

/** Whose link it is and for what, without spending it. */
export async function findUploadLink(db: Database, token: string): Promise<{ userId: string; marketSlug: string; expiresAt: Date }> {
  const result = /^[\w-]{43}$/.test(token)
    ? await db.execute(sql`
        SELECT user_id, market_slug, link_expires_at, (status = 'waiting' AND link_expires_at > now()) AS usable
          FROM auctions.uploads WHERE link_hash = ${hash(token)}`)
    : { rows: [] as Record<string, unknown>[] };
  const row = result.rows[0];
  if (!row?.usable) throw new UploadNotStarted("bad_link", BAD_LINK, row !== undefined);
  return { userId: String(row.user_id), marketSlug: String(row.market_slug), expiresAt: new Date(row.link_expires_at as string) };
}

/** Spends the link. Of two requests with the same link, one gets it. */
export async function claimUploadLink(db: Database, token: string): Promise<StartedUpload> {
  const result = await db.execute(sql`
    UPDATE auctions.uploads SET status = 'reading', started_at = now()
     WHERE link_hash = ${hash(token)} AND status = 'waiting' AND link_expires_at > now()
    RETURNING id, user_id, market_slug`);
  const row = result.rows[0];
  if (!row) throw new UploadNotStarted("bad_link", BAD_LINK);
  return { id: String(row.id), userId: String(row.user_id), market: requireMarket(String(row.market_slug)) };
}

// --- reading ----------------------------------------------------------------

// Shared by every route bundle of the process, so the cap is per process.
const slots = ((globalThis as { [key: symbol]: unknown })[Symbol.for("wow.auctions.uploads")] ??= { active: 0 }) as { active: number };

/**
 * Takes one of the process's reading slots, or throws "busy". Take it before
 * spending a link, and always release it.
 */
export function takeUploadSlot(): () => void {
  if (slots.active >= EXPORT_LIMITS.concurrent) {
    throw new UploadNotStarted("busy", "Other uploads are being read. Try again in a minute.");
  }
  slots.active++;
  let released = false;
  return () => {
    if (!released) slots.active--;
    released = true;
  };
}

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
    await recordFailure(db, upload, error, log);
  }
  return (await getUpload(db, { userId: upload.userId, id: upload.id }))!;
}

async function recordFailure(db: Database, upload: StartedUpload, error: unknown, log: Log): Promise<void> {
  const known = error instanceof ExportRefused || error instanceof ExportHeld;
  const status = error instanceof ExportHeld ? "held" : error instanceof ExportRefused ? "refused" : "failed";
  const reason = known ? error.code : error instanceof UploadInterrupted ? "interrupted" : "error";
  const message = known
    ? error.message
    : error instanceof UploadInterrupted
      ? "The upload stopped before the end of the file. Nothing was stored."
      : "Something went wrong on the site. Nothing was stored. Try again.";
  await db.execute(sql`
    UPDATE auctions.uploads SET status = ${status}, reason = ${reason}, message = ${message}, finished_at = now() WHERE id = ${upload.id}`);
  log("upload.failed", { upload: upload.id, status, reason, ...(known ? {} : errorKind(error)) });
}

/** Only the kind of error, with Postgres's code: a message could quote the query or the file. */
function errorKind(error: unknown): Record<string, unknown> {
  if (!(error instanceof Error)) return { error: "unknown" };
  const code = (error as { code?: unknown }).code ?? (error.cause as { code?: unknown } | undefined)?.code;
  return { error: error.name, ...(typeof code === "string" && /^[\w-]{1,40}$/.test(code) ? { code } : {}) };
}

class UploadInterrupted extends Error {}

/** The body, given up on when it takes too long. A broken connection reads as interrupted. */
async function* withDeadline(body: AsyncIterable<Uint8Array>, ms: number): AsyncGenerator<Uint8Array> {
  const source = body[Symbol.asyncIterator]();
  let timer: NodeJS.Timeout | undefined;
  const late = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new UploadInterrupted()), ms);
    timer.unref();
  });
  late.catch(() => {});
  try {
    for (;;) {
      let next: IteratorResult<Uint8Array>;
      try {
        next = await Promise.race([source.next(), late]);
      } catch {
        throw new UploadInterrupted();
      }
      if (next.done) return;
      yield next.value;
    }
  } finally {
    clearTimeout(timer);
    void Promise.resolve(source.return?.()).catch(() => {});
  }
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
