import { getAuthRuntime } from "@wow/auth";
import { db } from "@wow/db";
import { pcOwners } from "@wow/uploads";

// Everyone with a PC that sends files is asked about once a day (ADR-016), as
// everyone with alerts is. It keeps their grant at Authentik from running out
// while they play and never visit, and it ends the PCs of someone who was shut
// out even when those send nothing.

const EVERY_MS = 60 * 60_000;
const FIRST_AFTER_MS = 60_000;
const MAX_AGE_MS = 24 * 60 * 60_000;

/** A definite no removes the person's PCs (revokeUserAccess); no answer changes nothing. */
export async function checkPcOwners(): Promise<void> {
  const runtime = getAuthRuntime();
  if (!runtime) return;
  for (const userId of await pcOwners(db)) await runtime.membership.ensureMembership(userId, { maxAgeMs: MAX_AGE_MS });
}

export function startPcChecks(): void {
  // `next dev` loads this file again after an edit: one timer is enough.
  const holder = globalThis as typeof globalThis & { __pcChecksTimer?: ReturnType<typeof setTimeout> };
  clearTimeout(holder.__pcChecksTimer);
  const next = (ms: number) => {
    holder.__pcChecksTimer = setTimeout(() => {
      checkPcOwners()
        .catch((error: unknown) => console.error("[uploads]", JSON.stringify({ event: "pc.checks_failed", error: error instanceof Error ? error.name : "unknown" })))
        .finally(() => next(EVERY_MS));
    }, ms);
    // Never the reason the process stays alive.
    holder.__pcChecksTimer.unref();
  };
  next(FIRST_AFTER_MS);
}
