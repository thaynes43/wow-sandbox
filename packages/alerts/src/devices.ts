import { createECDH, createHash } from "node:crypto";
import { sql } from "drizzle-orm";
import type { Database } from "@wow/db";
import type { PushTarget } from "./encrypt.js";
import { checkEndpoint } from "./endpoint.js";
import { DAILY_LIMIT_MAX, DEFAULT_SETTINGS, isTimeZone, type AlertSettings } from "./times.js";

// The browsers a person gets alerts on, and when they want none. Every function
// takes the user's id, which callers get from the session, and touches only
// that user's rows.

export const DEVICES_MAX = 10;
const LOCK = 7323;
const UUID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;

export interface AlertDevice {
  id: string;
  /** "Safari on iPhone". */
  label: string;
  createdAt: Date;
  lastSentAt: Date | null;
  /** SHA-256 of the endpoint, base64url: how a page finds out which one it is itself. */
  fingerprint: string;
}

export const fingerprint = (endpoint: string): string => createHash("sha256").update(endpoint).digest("base64url");

/** What the browser's PushSubscription gives, checked, or null. */
export function readSubscription(raw: { endpoint?: unknown; p256dh?: unknown; auth?: unknown }): PushTarget | null {
  const endpoint = checkEndpoint(raw.endpoint);
  const { p256dh, auth } = raw;
  if (!endpoint || typeof p256dh !== "string" || typeof auth !== "string") return null;
  if (!/^[\w-]{87}$/.test(p256dh) || !/^[\w-]{22}$/.test(auth)) return null;
  try {
    // Refuses anything that is not a point on the curve.
    const probe = createECDH("prime256v1");
    probe.generateKeys();
    probe.computeSecret(Buffer.from(p256dh, "base64url"));
  } catch {
    return null;
  }
  return { endpoint, p256dh, auth };
}

/** "Safari on iPhone", from what the browser says about itself. Never the raw text. */
export function deviceLabel(userAgent: string | null): string {
  const ua = userAgent ?? "";
  const system = /iPhone/.test(ua)
    ? "iPhone"
    : /iPad/.test(ua)
      ? "iPad"
      : /Android/.test(ua)
        ? "Android"
        : /Windows/.test(ua)
          ? "Windows"
          : /Macintosh|Mac OS X/.test(ua)
            ? "Mac"
            : /CrOS/.test(ua)
              ? "Chromebook"
              : /Linux/.test(ua)
                ? "Linux"
                : null;
  const browser = /Edg(?:e|A|iOS)?\//.test(ua)
    ? "Edge"
    : /SamsungBrowser\//.test(ua)
      ? "Samsung Internet"
      : /OPR\//.test(ua)
        ? "Opera"
        : /Firefox\/|FxiOS\//.test(ua)
          ? "Firefox"
          : /Chrome\/|CriOS\//.test(ua)
            ? "Chrome"
            : /Safari\/|AppleWebKit\//.test(ua)
              ? "Safari"
              : null;
  if (browser && system) return `${browser} on ${system}`;
  return browser ?? system ?? "A browser";
}

export type SaveDeviceResult = { status: "saved"; id: string } | { status: "bad_subscription" | "full" };

/** Turns alerts on for a browser. One that belonged to someone else changes hands: it shows the person using it now. */
export async function saveDevice(
  db: Database,
  input: { userId: string; subscription: { endpoint?: unknown; p256dh?: unknown; auth?: unknown }; label: string; timeZone?: unknown },
): Promise<SaveDeviceResult> {
  const target = readSubscription(input.subscription);
  if (!target) return { status: "bad_subscription" };
  return db.transaction(async (tx) => {
    // One change per person at a time, so two at once cannot pass the limit together.
    await tx.execute(sql`SELECT pg_advisory_xact_lock(${LOCK}, hashtext(${input.userId}))`);
    await tx.execute(sql`DELETE FROM alert_devices WHERE endpoint = ${target.endpoint}`);
    const count = await tx.execute(sql`SELECT count(*)::int AS n FROM alert_devices WHERE user_id = ${input.userId}`);
    if (Number(count.rows[0]!.n) >= DEVICES_MAX) return { status: "full" };
    const added = await tx.execute(sql`
      INSERT INTO alert_devices (user_id, endpoint, p256dh, auth, label)
      VALUES (${input.userId}, ${target.endpoint}, ${target.p256dh}, ${target.auth}, ${input.label.slice(0, 60)}) RETURNING id`);
    const { quietFrom, quietTo, dailyLimit } = DEFAULT_SETTINGS;
    const timeZone = isTimeZone(input.timeZone) ? input.timeZone : DEFAULT_SETTINGS.timeZone;
    await tx.execute(sql`
      INSERT INTO alert_settings (user_id, time_zone, quiet_from, quiet_to, daily_limit)
      VALUES (${input.userId}, ${timeZone}, ${quietFrom}, ${quietTo}, ${dailyLimit}) ON CONFLICT (user_id) DO NOTHING`);
    return { status: "saved", id: String(added.rows[0]!.id) };
  });
}

export async function listDevices(db: Database, userId: string): Promise<AlertDevice[]> {
  const result = await db.execute(sql`
    SELECT id, label, created_at, last_sent_at, endpoint FROM alert_devices WHERE user_id = ${userId} ORDER BY created_at, id LIMIT ${DEVICES_MAX}`);
  return result.rows.map((row) => ({
    id: String(row.id),
    label: String(row.label),
    createdAt: new Date(row.created_at as string),
    lastSentAt: row.last_sent_at ? new Date(row.last_sent_at as string) : null,
    fingerprint: fingerprint(String(row.endpoint)),
  }));
}

/** Turns alerts off for one of the person's browsers. False when it is not theirs. */
export async function removeDevice(db: Database, input: { userId: string; id: string }): Promise<boolean> {
  if (!UUID.test(input.id)) return false;
  const result = await db.execute(sql`DELETE FROM alert_devices WHERE id = ${input.id} AND user_id = ${input.userId}`);
  return (result.rowCount ?? 0) > 0;
}

/** One of the person's browsers, for a test message, at most once in ten seconds. */
export async function takeDeviceForTest(db: Database, input: { userId: string; id: string }): Promise<(PushTarget & { id: string }) | "not_yours" | "too_soon"> {
  if (!UUID.test(input.id)) return "not_yours";
  const taken = await db.execute(sql`
    UPDATE alert_devices SET last_test_at = now()
     WHERE id = ${input.id} AND user_id = ${input.userId} AND (last_test_at IS NULL OR last_test_at < now() - interval '10 seconds')
    RETURNING id, endpoint, p256dh, auth`);
  const row = taken.rows[0];
  if (row) return { id: String(row.id), endpoint: String(row.endpoint), p256dh: String(row.p256dh), auth: String(row.auth) };
  const theirs = await db.execute(sql`SELECT 1 FROM alert_devices WHERE id = ${input.id} AND user_id = ${input.userId}`);
  return theirs.rows.length > 0 ? "too_soon" : "not_yours";
}

export const toSettings = (row: Record<string, unknown> | undefined): AlertSettings =>
  row?.time_zone
    ? { timeZone: String(row.time_zone), quietFrom: Number(row.quiet_from), quietTo: Number(row.quiet_to), dailyLimit: Number(row.daily_limit) }
    : DEFAULT_SETTINGS;

export async function getSettings(db: Database, userId: string): Promise<AlertSettings> {
  return toSettings((await db.execute(sql`SELECT * FROM alert_settings WHERE user_id = ${userId}`)).rows[0]);
}

/** False, and nothing saved, when a value makes no sense. */
export async function saveSettings(db: Database, userId: string, settings: AlertSettings): Promise<boolean> {
  const { timeZone, quietFrom, quietTo, dailyLimit } = settings;
  const minute = (v: number) => Number.isInteger(v) && v >= 0 && v < 24 * 60;
  if (!isTimeZone(timeZone) || !minute(quietFrom) || !minute(quietTo) || !Number.isInteger(dailyLimit) || dailyLimit < 1 || dailyLimit > DAILY_LIMIT_MAX) return false;
  await db.execute(sql`
    INSERT INTO alert_settings (user_id, time_zone, quiet_from, quiet_to, daily_limit)
    VALUES (${userId}, ${timeZone}, ${quietFrom}, ${quietTo}, ${dailyLimit})
    ON CONFLICT (user_id) DO UPDATE SET time_zone = excluded.time_zone, quiet_from = excluded.quiet_from,
      quiet_to = excluded.quiet_to, daily_limit = excluded.daily_limit`);
  return true;
}
