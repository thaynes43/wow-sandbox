import { sql } from "drizzle-orm";
import type { Database } from "@wow/db";
import { Pacer, UploadDesk, uploadStatus, withDeadline, type Log, type UploadVia } from "@wow/uploads";
import { readLedger } from "./ledger/read-ledger.js";
import { GEAR_LIMITS } from "./limits.js";
import { storeLedger } from "./store.js";

// An upload of a gear file from start to finish (ADR-015). Links, limits and
// failures are the shared ones of @wow/uploads.

export type GearUploadStatus = "waiting" | "expired" | "reading" | "stored" | "unchanged" | "refused" | "failed";

export interface GearUpload {
  id: string;
  /** `unchanged`: nothing in the file was newer than what the site has. */
  status: GearUploadStatus;
  /** One line for people when there is something to say. */
  message: string | null;
  reason: string | null;
  via: UploadVia;
  /** The PC that sent it by itself. Null for the other ways, and once that PC was removed. */
  pcId: string | null;
  pcName: string | null;
  /** When the game wrote the file. */
  savedAt: Date | null;
  /** Characters in the file. */
  characters: number | null;
  /** Parts that were newer than the stored ones, and the items in them. */
  parts: number | null;
  items: number | null;
  /** Entries that could not be read and were left out. */
  skipped: number | null;
  createdAt: Date;
  finishedAt: Date | null;
  linkExpiresAt: Date | null;
}

export interface StartedGearUpload {
  id: string;
  userId: string;
}

export const GEAR_UPLOAD_LIST_MAX = 20;

const desk = new UploadDesk("gear", GEAR_LIMITS);

/** An upload by its signed-in user, or by a PC of theirs. */
export async function startGearUpload(db: Database, userId: string, pcId?: string): Promise<StartedGearUpload> {
  return { id: await desk.start(db, userId, {}, pcId), userId };
}

/** Throws UploadNotStarted when the person has used up their uploads for now. */
export const requireGearUploadAllowance = (db: Database, userId: string): Promise<void> => desk.requireAllowance(db, userId);

/** A one-time link for an agent. Only its hash is stored. */
export const createGearUploadLink = (db: Database, userId: string): Promise<{ id: string; token: string; expiresAt: Date }> => desk.createLink(db, userId);

/** Whose link it is, without spending it. */
export async function findGearUploadLink(db: Database, token: string): Promise<{ userId: string; expiresAt: Date }> {
  const { userId, expiresAt } = await desk.findLink(db, token);
  return { userId, expiresAt };
}

/** Spends the link. Of two requests with the same link, one gets it. */
export async function claimGearUploadLink(db: Database, token: string): Promise<StartedGearUpload> {
  const { id, userId } = await desk.claimLink(db, token);
  return { id, userId };
}

/** One of the process's reading slots, or "busy". Take it before spending a link, and always release it. */
export const takeGearUploadSlot = (): (() => void) => desk.takeSlot();

/** Reads the file, stores what is newer and records what happened. Never throws for a bad file. */
export async function runGearUpload(
  db: Database,
  upload: StartedGearUpload,
  body: AsyncIterable<Uint8Array>,
  options: { log?: Log; now?: () => number } = {},
): Promise<GearUpload> {
  // Auction scans log the same events.
  const log: Log = (event, fields) => options.log?.(event, { section: "gear", ...fields });
  const now = Math.floor((options.now?.() ?? Date.now()) / 1000);
  const began = performance.now();
  const pacer = new Pacer();
  try {
    const ledger = await readLedger(withDeadline(body, GEAR_LIMITS.uploadMs), now, pacer);
    const stored = await storeLedger(db, { userId: upload.userId, ledger });
    const status = stored.parts > 0 ? "stored" : "unchanged";
    const { skipped } = ledger;
    const message = [
      status === "unchanged" ? "Nothing in the file is newer than what the site has. The game writes the file at logout and at /reload." : null,
      skipped > 0 ? `${skipped} ${skipped === 1 ? "entry" : "entries"} could not be read and ${skipped === 1 ? "was" : "were"} left out.` : null,
    ];
    await db.execute(sql`
      UPDATE gear.uploads
         SET status = ${status}, message = ${message.filter(Boolean).join(" ") || null},
             saved_at = ${ledger.savedAt === null ? null : new Date(ledger.savedAt * 1000)},
             characters = ${stored.characters}, parts = ${stored.parts}, items = ${stored.items}, skipped = ${skipped}, finished_at = now()
       WHERE id = ${upload.id}`);
    log("upload.done", { upload: upload.id, status, ...stored, skipped, ms: Math.round(performance.now() - began), longestSliceMs: Math.round(pacer.longest) });
  } catch (error) {
    await desk.fail(db, upload.id, error, log);
  }
  return (await getGearUpload(db, { userId: upload.userId, id: upload.id }))!;
}

/** Forgets uploads of long ago, whatever became of them. What they stored stays. For the hourly purge. */
export async function forgetOldGearUploads(db: Database): Promise<number> {
  const result = await db.execute(sql`DELETE FROM gear.uploads WHERE created_at < now() - make_interval(days => ${GEAR_LIMITS.uploadDays})`);
  return result.rowCount ?? 0;
}

// --- looking back -----------------------------------------------------------

const UUID = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
const date = (v: unknown): Date | null => (v ? new Date(v as string) : null);
const int = (v: unknown): number | null => (v === null || v === undefined ? null : Number(v));

const SELECT_UPLOAD = sql`
  SELECT id, ${uploadStatus} AS status, reason, message, via, pc_id, (SELECT p.name FROM public.upload_pcs p WHERE p.id = pc_id) AS pc_name,
         saved_at, characters, parts, items, skipped, created_at, finished_at, link_expires_at
    FROM gear.uploads`;

function toUpload(row: Record<string, unknown>): GearUpload {
  return {
    id: String(row.id),
    status: row.status as GearUploadStatus,
    message: (row.message as string | null) ?? null,
    reason: (row.reason as string | null) ?? null,
    via: row.via as UploadVia,
    pcId: (row.pc_id as string | null) ?? null,
    pcName: (row.pc_name as string | null) ?? null,
    savedAt: date(row.saved_at),
    characters: int(row.characters),
    parts: int(row.parts),
    items: int(row.items),
    skipped: int(row.skipped),
    createdAt: new Date(row.created_at as string),
    finishedAt: date(row.finished_at),
    linkExpiresAt: date(row.link_expires_at),
  };
}

/** One of the user's own uploads. */
export async function getGearUpload(db: Database, input: { userId: string; id: string }): Promise<GearUpload | null> {
  if (!UUID.test(input.id)) return null;
  const result = await db.execute(sql`${SELECT_UPLOAD} WHERE id = ${input.id} AND user_id = ${input.userId}`);
  return result.rows[0] ? toUpload(result.rows[0]) : null;
}

/** The last upload of each of the user's PCs, as far back as uploads are remembered. */
export async function listLastPcGearUploads(db: Database, userId: string): Promise<GearUpload[]> {
  const result = await db.execute(sql`
    ${SELECT_UPLOAD} WHERE id IN (
      SELECT DISTINCT ON (u.pc_id) u.id FROM gear.uploads u
       WHERE u.user_id = ${userId} AND u.pc_id IS NOT NULL ORDER BY u.pc_id, u.created_at DESC)`);
  return result.rows.map(toUpload);
}

/** The user's own uploads, newest first. Links nobody used are left out. */
export async function listGearUploads(db: Database, userId: string, limit = 10): Promise<GearUpload[]> {
  const max = Math.min(GEAR_UPLOAD_LIST_MAX, Math.max(1, Math.trunc(limit)));
  const result = await db.execute(sql`
    ${SELECT_UPLOAD} WHERE user_id = ${userId} AND NOT (status = 'waiting' AND link_expires_at <= now())
     ORDER BY created_at DESC LIMIT ${max}`);
  return result.rows.map(toUpload);
}
