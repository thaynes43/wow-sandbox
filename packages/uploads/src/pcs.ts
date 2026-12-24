import { createHash, randomBytes } from "node:crypto";
import { sql } from "drizzle-orm";
import type { Database } from "@wow/db";

// A person's PCs that send the game's files by themselves (ADR-016). Adding one
// gives a setup code that works once and for a few minutes; the script on the PC
// trades it for a key. The key can send that person's files and do nothing else.
// Both are handed out once and kept only as SHA-256.
//
// Whoever looks up a code or a key here must then ask whether its owner still has
// access (membership.ts). A definite no there removes the person's PCs.

export const PC_LIMITS = {
  /** PCs a person can have. */
  perUser: 5,
  /** How long a setup code works. */
  codeMinutes: 15,
  /** Characters of a PC's name. */
  name: 40,
} as const;

/** `$Version` of the script this release serves, apps/web/public/uploads/pc.ps1. A test holds the two together. */
export const PC_SCRIPT_VERSION = 1;

/** A key's owner and what it may be used for. */
export interface PcKey {
  id: string;
  userId: string;
  name: string;
  marketSlug: string;
}

export interface Pc {
  id: string;
  name: string;
  marketSlug: string;
  setUpAt: Date;
  /** When it last sent a file, whatever came of it. */
  lastSentAt: Date | null;
  /** The script on it is older than the one the site serves. */
  outdated: boolean;
}

const LOCK = 7325;
const UUID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
/** No I, L, O and U, so that a code read aloud or typed stays right. 32 letters, so a byte maps without bias. */
const LETTERS = "0123456789ABCDEFGHJKMNPQRSTVWXYZ";
const CODE = /^[0-9A-HJKMNP-TV-Z]{5}(-[0-9A-HJKMNP-TV-Z]{5}){4}$/;
const KEY = /^wowpc_[\w-]{43}$/;

const hash = (secret: string) => createHash("sha256").update(secret).digest("hex");
const newCode = () => Array.from(randomBytes(25), (byte, i) => (i > 0 && i % 5 === 0 ? "-" : "") + LETTERS[byte & 31]).join("");
const newKey = () => `wowpc_${randomBytes(32).toString("base64url")}`;

/** The name as it is kept, or null when nothing readable is left of it. */
export function cleanPcName(raw: unknown): string | null {
  if (typeof raw !== "string") return null;
  const name = raw.replace(/[\p{C}\s]+/gu, " ").trim();
  return name && [...name].length <= PC_LIMITS.name ? name : null;
}

// --- by the person, on the page -----------------------------------------------

export type AddPcResult = { status: "added"; id: string; name: string; code: string; expiresAt: Date } | { status: "bad_name" } | { status: "full" };

/** Starts the setup of a PC. A setup the person began earlier and did not finish ends. */
export async function addPc(db: Database, input: { userId: string; name: unknown; marketSlug: string }): Promise<AddPcResult> {
  const name = cleanPcName(input.name);
  if (!name) return { status: "bad_name" };
  return db.transaction(async (tx): Promise<AddPcResult> => {
    // One change per person at a time, so two at once cannot pass the limit together.
    await tx.execute(sql`SELECT pg_advisory_xact_lock(${LOCK}, hashtext(${input.userId}))`);
    await tx.execute(sql`DELETE FROM upload_pcs WHERE user_id = ${input.userId} AND key_hash IS NULL`);
    const count = await tx.execute(sql`SELECT count(*)::int AS n FROM upload_pcs WHERE user_id = ${input.userId}`);
    if (Number(count.rows[0]!.n) >= PC_LIMITS.perUser) return { status: "full" };
    const code = newCode();
    const added = await tx.execute(sql`
      INSERT INTO upload_pcs (user_id, name, market_slug, code_hash, code_expires_at)
      VALUES (${input.userId}, ${name}, ${input.marketSlug}, ${hash(code)}, now() + make_interval(mins => ${PC_LIMITS.codeMinutes}))
      RETURNING id, code_expires_at`);
    const row = added.rows[0]!;
    return { status: "added", id: String(row.id), name, code, expiresAt: new Date(row.code_expires_at as string) };
  });
}

/** The person's PCs that are set up, the oldest first. */
export async function listPcs(db: Database, userId: string): Promise<Pc[]> {
  const result = await db.execute(sql`
    SELECT id, name, market_slug, set_up_at, last_sent_at, script_version FROM upload_pcs
     WHERE user_id = ${userId} AND key_hash IS NOT NULL ORDER BY set_up_at, id LIMIT ${PC_LIMITS.perUser}`);
  return result.rows.map((row) => ({
    id: String(row.id),
    name: String(row.name),
    marketSlug: String(row.market_slug),
    setUpAt: new Date(row.set_up_at as string),
    lastSentAt: row.last_sent_at ? new Date(row.last_sent_at as string) : null,
    outdated: row.script_version !== null && Number(row.script_version) < PC_SCRIPT_VERSION,
  }));
}

/** Ends a PC's access at once. False when it is not the person's. */
export async function removePc(db: Database, input: { userId: string; id: string }): Promise<boolean> {
  if (!UUID.test(input.id)) return false;
  const result = await db.execute(sql`DELETE FROM upload_pcs WHERE id = ${input.id} AND user_id = ${input.userId}`);
  return (result.rowCount ?? 0) > 0;
}

// --- by the script on the PC --------------------------------------------------

/** The PC a setup code is for, without using the code up. Null when it is wrong, used or expired. */
export async function findPcCode(db: Database, code: unknown): Promise<PcKey | null> {
  if (typeof code !== "string" || !CODE.test(code)) return null;
  const result = await db.execute(sql`SELECT id, user_id, name, market_slug FROM upload_pcs WHERE code_hash = ${hash(code)} AND code_expires_at > now()`);
  return result.rows[0] ? toKey(result.rows[0]) : null;
}

/** Trades a setup code for the PC's key. Of two requests with the same code, one gets it. */
export async function claimPcCode(db: Database, code: string, scriptVersion: number | null): Promise<string | null> {
  const key = newKey();
  const result = await db.execute(sql`
    UPDATE upload_pcs SET code_hash = NULL, code_expires_at = NULL, key_hash = ${hash(key)}, set_up_at = now(), script_version = ${scriptVersion}
     WHERE code_hash = ${hash(code)} AND code_expires_at > now()`);
  return result.rowCount === 1 ? key : null;
}

/** The PC a key belongs to. Null for every key that is not in use, whatever the reason. */
export async function findPc(db: Database, key: unknown): Promise<PcKey | null> {
  if (typeof key !== "string" || !KEY.test(key)) return null;
  const result = await db.execute(sql`SELECT id, user_id, name, market_slug FROM upload_pcs WHERE key_hash = ${hash(key)}`);
  return result.rows[0] ? toKey(result.rows[0]) : null;
}

const toKey = (row: Record<string, unknown>): PcKey => ({
  id: String(row.id),
  userId: String(row.user_id),
  name: String(row.name),
  marketSlug: String(row.market_slug),
});

export async function notePcSent(db: Database, id: string): Promise<void> {
  await db.execute(sql`UPDATE upload_pcs SET last_sent_at = now() WHERE id = ${id}`);
}

export async function notePcVersion(db: Database, id: string, scriptVersion: number): Promise<void> {
  await db.execute(sql`UPDATE upload_pcs SET script_version = ${scriptVersion} WHERE id = ${id} AND script_version IS DISTINCT FROM ${scriptVersion}`);
}

/** Everyone with a PC that is set up. */
export async function pcOwners(db: Database): Promise<string[]> {
  return (await db.execute(sql`SELECT DISTINCT user_id FROM upload_pcs WHERE key_hash IS NOT NULL`)).rows.map((row) => String(row.user_id));
}
