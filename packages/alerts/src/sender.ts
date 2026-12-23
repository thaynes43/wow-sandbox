import { sql } from "drizzle-orm";
import type { Database } from "@wow/db";
import { takeDeviceForTest, toSettings } from "./devices.js";
import type { PushTarget } from "./encrypt.js";
import { getPushKeys } from "./keys.js";
import { postMessage, type PushOutcome, type PushSender, type SendRequest } from "./post.js";
import { isQuiet, localTime, type AlertSettings } from "./times.js";

// Who gets a message now, and getting it to their browsers (ADR-012). What is
// worth a message comes from a section's AlertSource; this file knows nothing
// about auctions.
//
// The order is what makes "never twice" hold. The source writes down what a
// message tells, in the transaction that also counts it against the daily
// limit, and only then does the message go out. A crash in between loses one
// message and repeats none. When certainly no device was reached, the record is
// taken back and the next run tries again.

export interface AlertContent {
  title: string;
  body: string;
  /** A path on this site. */
  url: string;
}

type Tx = Pick<Database, "execute">;

export interface AlertSource {
  /** Once per run, before anything else. */
  prepare: (db: Database) => Promise<void>;
  /** Which of these people have something new to be told. */
  waiting: (db: Database, userIds: readonly string[], now: Date) => Promise<string[]>;
  /** All that is new for one person, recorded under `messageId`; null when nothing is left. */
  claim: (tx: Tx, input: { userId: string; messageId: string; timeZone: string; now: Date }) => Promise<AlertContent | null>;
}

export type Access = "ok" | "revoked" | "unavailable";

export interface AlertRun {
  db: Database;
  /** AUTH_SECRET: unlocks the private push key. */
  secret: string;
  /** The site's address. */
  contact: string;
  source: AlertSource;
  /** Whether someone may still use the site. A definite no ends their alerts. */
  checkAccess: (userId: string, options?: { maxAgeMs?: number }) => Promise<Access>;
  log: (event: string, fields?: Record<string, unknown>) => void;
  request?: SendRequest;
  timeoutMs?: number;
  retryAfterMs?: number;
  now?: () => Date;
}

/** An alert older than this is about a listing that may be gone. */
const KEEP_SECONDS = 2 * 60 * 60;
/** A device that takes nothing for this long is removed. */
const DEAD_AFTER = sql.raw("interval '7 days'");
/** Everyone with alerts is checked at least this often, which also keeps their sign-in at Authentik from lapsing while they wait. */
export const ACCESS_MAX_AGE_MS = 24 * 60 * 60 * 1000;
const PERSON_LOCK = 7324;

interface Device extends PushTarget {
  id: string;
}
interface Person {
  userId: string;
  settings: AlertSettings;
  sentToday: number;
}

export interface AlertRunResult {
  sent: number;
  /** Messages that no device is known to have got. */
  failed: number;
}

/** For the log. A failed query's own message lists its parameters, so the database's is taken instead. */
export function errorText(error: unknown): string {
  const inner = error instanceof Error && error.cause instanceof Error ? error.cause : error;
  return inner instanceof Error ? inner.message || inner.name : String(inner);
}

/** A device that keeps failing is tried less and less often, at last once an hour. */
const canBeTried = (now: Date) => sql`(d.failing_since IS NULL
    OR d.last_failed_at + least(greatest(d.last_failed_at - d.failing_since, interval '1 minute'), interval '1 hour') <= ${now})`;

/** Everyone with a device that can be tried now. */
async function people(db: Database, now: Date): Promise<Person[]> {
  const result = await db.execute(sql`
    SELECT p.user_id, s.time_zone, s.quiet_from, s.quiet_to, s.daily_limit
      FROM (SELECT DISTINCT d.user_id FROM alert_devices d WHERE ${canBeTried(now)}) p
      LEFT JOIN alert_settings s ON s.user_id = p.user_id
     ORDER BY p.user_id`);
  const found = result.rows.map((row): Person => ({ userId: String(row.user_id), settings: toSettings(row), sentToday: 0 }));
  for (const person of found) person.sentToday = await sentOn(db, person.userId, localTime(now, person.settings.timeZone).day);
  return found;
}

/** Asked right before sending: a round can take a while, and a browser may have been turned off or changed hands since it began. */
async function devicesOf(db: Database, userId: string, now: Date): Promise<Device[]> {
  const result = await db.execute(sql`
    SELECT d.id, d.endpoint, d.p256dh, d.auth FROM alert_devices d WHERE d.user_id = ${userId} AND ${canBeTried(now)} ORDER BY d.created_at`);
  return result.rows.map((row) => ({ id: String(row.id), endpoint: String(row.endpoint), p256dh: String(row.p256dh), auth: String(row.auth) }));
}

async function sentOn(db: Tx, userId: string, day: string): Promise<number> {
  return Number((await db.execute(sql`SELECT count(*)::int AS n FROM alert_messages WHERE user_id = ${userId} AND day = ${day}`)).rows[0]!.n);
}

/** Sends to each device, once more after a moment where it failed, and writes down what the services said. */
async function deliver(run: AlertRun, sender: PushSender, devices: readonly Device[], id: string, content: AlertContent): Promise<PushOutcome[]> {
  const message = { ttlSeconds: KEEP_SECONDS, topic: id.replaceAll("-", ""), body: { ...content, tag: id } };
  return Promise.all(
    devices.map(async (device) => {
      let { outcome, detail } = await postMessage(sender, device, message);
      if (outcome === "failed" || outcome === "unclear") {
        await new Promise((resolve) => setTimeout(resolve, run.retryAfterMs ?? 2_000));
        // The same topic and tag: if the first one did arrive, this one replaces it.
        const again = await postMessage(sender, device, message);
        // A clear failure now does not undo that the first one may arrive.
        outcome = outcome === "unclear" && again.outcome === "failed" ? "unclear" : again.outcome;
        detail = again.detail;
      }
      if (outcome === "sent") await run.db.execute(sql`UPDATE alert_devices SET last_sent_at = now(), failing_since = NULL, last_failed_at = NULL WHERE id = ${device.id}`);
      else if (outcome === "gone") await run.db.execute(sql`DELETE FROM alert_devices WHERE id = ${device.id}`);
      else await run.db.execute(sql`UPDATE alert_devices SET failing_since = coalesce(failing_since, now()), last_failed_at = now() WHERE id = ${device.id}`);
      if (outcome !== "sent") run.log(outcome === "gone" ? "device_removed" : "device_failed", { device: device.id, service: hostOf(device.endpoint), detail });
      return outcome;
    }),
  );
}

const hostOf = (endpoint: string): string => {
  try {
    return new URL(endpoint).hostname;
  } catch {
    return "?";
  }
};

const nothingLeft = Symbol("nothing left to tell");

/** The person's message, recorded and counted, or null when there is nothing (any more) or the day's limit is reached. */
async function claim(run: AlertRun, person: Person, now: Date): Promise<{ id: string; content: AlertContent } | null> {
  const { timeZone, dailyLimit } = person.settings;
  try {
    return await run.db.transaction(async (tx) => {
      // Two processes run side by side during a release. The second one waits here and then finds nothing.
      await tx.execute(sql`SELECT pg_advisory_xact_lock(${PERSON_LOCK}, hashtext(${person.userId}))`);
      const { day } = localTime(now, timeZone);
      const sent = await sentOn(tx, person.userId, day);
      if (sent >= dailyLimit) return null;
      const added = await tx.execute(sql`INSERT INTO alert_messages (user_id, day) VALUES (${person.userId}, ${day}) RETURNING id`);
      const id = String(added.rows[0]!.id);
      const content = await run.source.claim(tx, { userId: person.userId, messageId: id, timeZone, now });
      if (!content) throw nothingLeft;
      return { id, content: sent + 1 === dailyLimit ? { ...content, body: `${content.body}\nThat was the last alert today.` } : content };
    });
  } catch (error) {
    if (error === nothingLeft) return null;
    throw error;
  }
}

/** One round: everyone with something new to hear, outside their quiet hours, gets one message. */
export async function runAlerts(run: AlertRun): Promise<AlertRunResult> {
  const { db, log } = run;
  const now = run.now?.() ?? new Date();
  const total: AlertRunResult = { sent: 0, failed: 0 };

  await db.execute(sql`DELETE FROM alert_devices WHERE failing_since < now() - ${DEAD_AFTER}`);
  await db.execute(sql`DELETE FROM alert_messages WHERE sent_at < now() - interval '31 days'`);
  await run.source.prepare(db);

  const everyone = (await db.execute(sql`SELECT DISTINCT user_id FROM alert_devices`)).rows.map((row) => String(row.user_id));
  if (everyone.length === 0) return total;
  const lost = new Set<string>();
  /** A no ends the person's alerts. No answer means no message this time. */
  const mayHear = async (userId: string, maxAgeMs?: number): Promise<boolean> => {
    let access: Access;
    try {
      access = await run.checkAccess(userId, maxAgeMs === undefined ? undefined : { maxAgeMs });
    } catch (error) {
      // One person's trouble is not the next one's.
      log("access_unknown", { user: userId, error: errorText(error) });
      return false;
    }
    if (access === "revoked") {
      lost.add(userId);
      await db.execute(sql`DELETE FROM alert_devices WHERE user_id = ${userId}`);
      log("access_lost", { user: userId });
    }
    return access === "ok";
  };
  for (const userId of everyone) await mayHear(userId, ACCESS_MAX_AGE_MS);

  const ready = (await people(db, now)).filter((p) => !lost.has(p.userId) && !isQuiet(now, p.settings) && p.sentToday < p.settings.dailyLimit);
  if (ready.length === 0) return total;
  const waiting = new Set(await run.source.waiting(db, ready.map((p) => p.userId), now));
  if (waiting.size === 0) return total;
  const sender: PushSender = { keys: await getPushKeys(db, run.secret), contact: run.contact, request: run.request, timeoutMs: run.timeoutMs };

  for (const person of ready) {
    if (!waiting.has(person.userId)) continue;
    try {
      if (!(await mayHear(person.userId))) continue;
      const message = await claim(run, person, now);
      if (!message) continue;
      const outcomes = await deliver(run, sender, await devicesOf(db, person.userId, now), message.id, message.content);
      if (outcomes.includes("sent")) {
        total.sent++;
        log("sent", { user: person.userId, message: message.id, devices: outcomes.filter((o) => o === "sent").length });
      } else {
        total.failed++;
        // Nobody was told, so nothing was: the record of what it told goes with
        // it. Not when the message may still arrive: better lost than told twice.
        if (!outcomes.includes("unclear")) await db.execute(sql`DELETE FROM alert_messages WHERE id = ${message.id}`);
      }
    } catch (error) {
      total.failed++;
      log("person_failed", { user: person.userId, error: errorText(error) });
    }
  }
  return total;
}

export type TestResult = "sent" | "too_soon" | "not_yours" | "gone" | "failed";

/** A message to one of the person's own devices, right away, outside limits and quiet hours. */
export async function sendTest(
  run: Pick<AlertRun, "db" | "secret" | "contact" | "request" | "timeoutMs" | "log">,
  input: { userId: string; id: string; content: AlertContent },
): Promise<TestResult> {
  const device = await takeDeviceForTest(run.db, input);
  if (typeof device === "string") return device;
  const sender: PushSender = { keys: await getPushKeys(run.db, run.secret), contact: run.contact, request: run.request, timeoutMs: run.timeoutMs };
  const { outcome, detail } = await postMessage(sender, device, {
    ttlSeconds: 60,
    topic: "test",
    body: { ...input.content, tag: "test" },
  });
  if (outcome === "gone") await run.db.execute(sql`DELETE FROM alert_devices WHERE id = ${device.id}`);
  run.log("test", { device: device.id, service: hostOf(device.endpoint), outcome, detail });
  return outcome === "unclear" ? "failed" : outcome;
}
