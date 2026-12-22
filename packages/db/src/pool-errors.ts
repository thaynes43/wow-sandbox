import type { Pool } from "pg";

// A pg connection whose server goes away raises an 'error' event; with no
// listener node throws it and the process dies. These are the codes for "the
// server went away" (ported from Cigar Journal, where a test teardown race made
// green runs exit 1).
const SHUTDOWN_CODES = new Set(["57P01", "ECONNRESET", "EPIPE"]);
const SHUTDOWN_MESSAGE = "Connection terminated unexpectedly";

export function isShutdownError(error: unknown): boolean {
  if (error === null || typeof error !== "object") return false;
  const { code, message } = error as { code?: unknown; message?: unknown };
  if (typeof code === "string" && SHUTDOWN_CODES.has(code)) return true;
  return message === SHUTDOWN_MESSAGE;
}

export interface SwallowShutdownOptions {
  label: string;
  isTearingDown?: () => boolean;
}

// Swallow the shutdown class on a pool and on every client it opens. A query in
// flight still rejects; only the process-killing event is absorbed.
export function swallowShutdownErrors(pool: Pool, options: SwallowShutdownOptions): void {
  const handle = (error: unknown): void => {
    if (options.isTearingDown?.() === true) return;
    if (isShutdownError(error)) return;
    console.error(`[${options.label}] unexpected pool error`, error);
  };
  pool.on("error", handle);
  pool.on("connect", (client) => client.on("error", handle));
}
