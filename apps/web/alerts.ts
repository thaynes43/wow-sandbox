import { errorText, getPushKeys, runAlerts, sendTest, standInRequest, type AlertContent, type AlertRun, type AlertRunResult, type TestResult } from "@wow/alerts";
import { watchlistAlerts } from "@wow/auctions";
import { getAuthRuntime, getAuthRuntimeOnceReachable, type AuthRuntime } from "@wow/auth";
import { db } from "@wow/db";

// Alerts run in the web process (ADR-012). It is the only one that can ask
// Authentik whether someone still has access, it needs the push key anyway for
// a test message, and it runs all the time, so nothing is added to the hourly
// feed. This file is where the site-wide sender and the watchlist meet, as
// apps/jobs is for the feed.

const EVERY_MS = 60_000;
const FIRST_AFTER_MS = 20_000;

const log = (event: string, fields: Record<string, unknown> = {}) => console.log("[alerts]", JSON.stringify({ event, ...fields }));

const settings = (runtime: AuthRuntime): Pick<AlertRun, "db" | "secret" | "contact" | "request" | "log"> => ({
  db,
  secret: runtime.config.secret,
  contact: runtime.config.siteUrl,
  request: standInRequest(),
  log,
});

/** Everyone with something new to hear gets their message. Null while Authentik does not answer or sign-in is not configured: nobody can be checked then. */
export async function alertRound(): Promise<AlertRunResult | null> {
  const runtime = await getAuthRuntimeOnceReachable();
  if (!runtime) {
    log("waiting", { for: "sign-in" });
    return null;
  }
  return runAlerts({ ...settings(runtime), source: watchlistAlerts, checkAccess: (userId, options) => runtime.membership.ensureMembership(userId, options) });
}

/** Looks once a minute for someone with something to hear. One round at a time; a failed one is logged and the next one comes. */
export function startAlerts(): void {
  // `next dev` loads this file again after an edit: one loop is enough.
  const holder = globalThis as typeof globalThis & { __alertsTimer?: ReturnType<typeof setTimeout> };
  clearTimeout(holder.__alertsTimer);
  const next = (ms: number) => {
    holder.__alertsTimer = setTimeout(() => void round(), ms);
    // Never the reason the process stays alive.
    holder.__alertsTimer.unref();
  };
  const round = async () => {
    try {
      await alertRound();
    } catch (error) {
      log("round_failed", { error: errorText(error) });
    }
    next(EVERY_MS);
  };
  next(FIRST_AFTER_MS);
  log("started", { everySeconds: EVERY_MS / 1000 });
}

/** What browsers subscribe with, or null while sign-in is not configured. */
export async function publicPushKey(): Promise<string | null> {
  const runtime = getAuthRuntime();
  return runtime && (await getPushKeys(db, runtime.config.secret)).publicKey;
}

export async function sendTestAlert(input: { userId: string; id: string; content: AlertContent }): Promise<TestResult> {
  const runtime = getAuthRuntime();
  return runtime ? sendTest(settings(runtime), input) : "failed";
}
