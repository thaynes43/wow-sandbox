import { createHash, randomBytes } from "node:crypto";
import { sql, type SQL } from "drizzle-orm";
import type { Database } from "@wow/db";
import { FileRefused, UploadInterrupted, UploadNotStarted } from "./errors.js";

// The bookkeeping of uploads (ADR-008): who may start one, the one-time links
// agents use, how many files are read at once, and what is noted when one
// fails. Each section has its own table of uploads. It needs the columns id,
// user_id, via, pc_id, status, reason, message, link_hash, link_expires_at,
// created_at, started_at and finished_at, as in auctions.uploads.

export type Log = (event: string, fields: Record<string, unknown>) => void;

export interface UploadRules {
  /** Uploads one person may start in 24 hours. */
  perUserPerDay: number;
  /** Files of this section read at the same time by one process. */
  concurrent: number;
  /** How long a one-time link works. */
  linkMs: number;
}

/** Which way an upload came: the section's page, an agent's one-time link, or one of the person's PCs by itself (ADR-016). */
export type UploadVia = "site" | "link" | "pc";

const BAD_LINK = "This upload link is wrong, used or expired. Ask for a new one.";
const hash = (token: string) => createHash("sha256").update(token).digest("hex");
type Row = Record<string, unknown>;

/** An upload's status as people see it. A row still 'reading' this long after it started belonged to a process that died. */
export const uploadStatus = sql.raw(`CASE
  WHEN status = 'waiting' AND link_expires_at <= now() THEN 'expired'
  WHEN status = 'reading' AND started_at < now() - interval '20 minutes' THEN 'failed'
  ELSE status END`);

export class UploadDesk {
  private readonly table: SQL;

  constructor(
    private readonly section: string,
    private readonly rules: UploadRules,
  ) {
    this.table = sql`${sql.identifier(section)}.uploads`;
  }

  /** Throws "too_many" when the person has started all the uploads they may in 24 hours, whichever way they came. */
  async requireAllowance(db: Database, userId: string): Promise<void> {
    const result = await db.execute(sql`
      SELECT count(*)::int AS n FROM ${this.table}
       WHERE user_id = ${userId} AND created_at > now() - interval '24 hours'`);
    if (Number(result.rows[0]!.n) >= this.rules.perUserPerDay) {
      throw new UploadNotStarted("too_many", `That is ${this.rules.perUserPerDay} uploads in 24 hours. Try again later.`);
    }
  }

  private async insert(db: Database, row: Record<string, string>, times: SQL): Promise<Row> {
    const columns = Object.keys(row).map((name) => sql.identifier(name));
    const values = Object.values(row).map((value) => sql`${value}`);
    const result = await db.execute(sql`
      INSERT INTO ${this.table} (${sql.join(columns, sql`, `)}, started_at, link_expires_at)
      VALUES (${sql.join(values, sql`, `)}, ${times}) RETURNING id, link_expires_at`);
    return result.rows[0]!;
  }

  /** An upload by its signed-in user, or by the PC of theirs with this id. `extra` are columns of the section's own. */
  async start(db: Database, userId: string, extra: Record<string, string> = {}, pcId?: string): Promise<string> {
    await this.requireAllowance(db, userId);
    const via: Record<string, string> = pcId === undefined ? { via: "site" } : { via: "pc", pc_id: pcId };
    return String((await this.insert(db, { user_id: userId, ...via, status: "reading", ...extra }, sql`now(), NULL`)).id);
  }

  /** A one-time link for an agent. Only its hash is stored. */
  async createLink(db: Database, userId: string, extra: Record<string, string> = {}): Promise<{ id: string; token: string; expiresAt: Date }> {
    await this.requireAllowance(db, userId);
    const token = randomBytes(32).toString("base64url");
    const row = await this.insert(
      db,
      { user_id: userId, via: "link", status: "waiting", link_hash: hash(token), ...extra },
      sql`NULL, now() + make_interval(secs => ${this.rules.linkMs / 1000})`,
    );
    return { id: String(row.id), token, expiresAt: new Date(row.link_expires_at as string) };
  }

  /** Whose link it is, without spending it. */
  async findLink(db: Database, token: string): Promise<{ userId: string; expiresAt: Date; row: Row }> {
    const result = /^[\w-]{43}$/.test(token)
      ? await db.execute(sql`
          SELECT *, (status = 'waiting' AND link_expires_at > now()) AS usable FROM ${this.table} WHERE link_hash = ${hash(token)}`)
      : { rows: [] as Row[] };
    const row = result.rows[0];
    if (!row?.usable) throw new UploadNotStarted("bad_link", BAD_LINK, row !== undefined);
    return { userId: String(row.user_id), expiresAt: new Date(row.link_expires_at as string), row };
  }

  /** Spends the link. Of two requests with the same link, one gets it. */
  async claimLink(db: Database, token: string): Promise<{ id: string; userId: string; row: Row }> {
    const result = await db.execute(sql`
      UPDATE ${this.table} SET status = 'reading', started_at = now()
       WHERE link_hash = ${hash(token)} AND status = 'waiting' AND link_expires_at > now()
      RETURNING *`);
    const row = result.rows[0];
    if (!row) throw new UploadNotStarted("bad_link", BAD_LINK);
    return { id: String(row.id), userId: String(row.user_id), row };
  }

  /**
   * Takes one of the process's reading slots, or throws "busy". Take it before
   * spending a link, and always release it.
   */
  takeSlot(): () => void {
    // Shared by every route bundle of the process, so the cap is per process.
    const slots = ((globalThis as { [key: symbol]: unknown })[Symbol.for(`wow.uploads.${this.section}`)] ??= { active: 0 }) as { active: number };
    if (slots.active >= this.rules.concurrent) {
      throw new UploadNotStarted("busy", "Other uploads are being read. Try again in a minute.");
    }
    slots.active++;
    let released = false;
    return () => {
      if (!released) slots.active--;
      released = true;
    };
  }

  /** Notes why an upload came to nothing, in words for its owner. */
  async fail(db: Database, id: string, error: unknown, log: Log): Promise<void> {
    const known = error instanceof FileRefused;
    const status = known ? error.status : "failed";
    const reason = known ? error.code : error instanceof UploadInterrupted ? "interrupted" : "error";
    const message = known
      ? error.message
      : error instanceof UploadInterrupted
        ? "The upload stopped before the end of the file. Nothing was stored."
        : "Something went wrong on the site. Nothing was stored. Try again.";
    await db.execute(sql`
      UPDATE ${this.table} SET status = ${status}, reason = ${reason}, message = ${message}, finished_at = now() WHERE id = ${id}`);
    log("upload.failed", { upload: id, status, reason, ...(known ? {} : errorKind(error)) });
  }
}

/** Only the kind of error, with Postgres's code: a message could quote the query or the file. */
function errorKind(error: unknown): Record<string, unknown> {
  if (!(error instanceof Error)) return { error: "unknown" };
  const code = (error as { code?: unknown }).code ?? (error.cause as { code?: unknown } | undefined)?.code;
  return { error: error.name, ...(typeof code === "string" && /^[\w-]{1,40}$/.test(code) ? { code } : {}) };
}

/** The body, given up on when it takes too long. A broken connection reads as interrupted. */
export async function* withDeadline(body: AsyncIterable<Uint8Array>, ms: number): AsyncGenerator<Uint8Array> {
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
