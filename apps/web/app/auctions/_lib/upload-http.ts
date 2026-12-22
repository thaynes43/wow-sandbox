import { setImmediate as nextTurn } from "node:timers/promises";
import { db } from "@wow/db";
import { EXPORT_LIMITS, runUpload, takeUploadSlot, UploadNotStarted, type StartedUpload, type Upload } from "@wow/auctions";

// What the two upload endpoints share: the one the site's page posts to, and
// the one-time links agents use (ADR-008). The file is read while it arrives
// and never stored. Answers are JSON and never repeat anything from the file.

const JSON_HEADERS = { "content-type": "application/json", "cache-control": "no-store" };

export function answer(status: number, body: unknown, headers: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(body), { status, headers: { ...JSON_HEADERS, ...headers } });
}

const NOT_STARTED = { busy: 503, too_many: 429, unknown_market: 400, bad_link: 404 } as const;

export function notStarted(error: unknown): Response {
  if (error instanceof UploadNotStarted) {
    const headers: Record<string, string> = error.code === "busy" ? { "retry-after": "60" } : {};
    return answer(NOT_STARTED[error.code], { error: error.code, message: error.message }, headers);
  }
  console.error("[uploads] unexpected error", error instanceof Error ? error.name : "unknown");
  return answer(500, { error: "error", message: "Something went wrong on the site. Try again." });
}

function resultStatus(upload: Upload): number {
  switch (upload.status) {
    case "stored":
    case "duplicate":
      return 200;
    case "held":
      return 409;
    case "refused":
      return 422;
    default:
      return upload.reason === "interrupted" ? 400 : 500;
  }
}

/** Takes a reading slot, starts the upload and reads the request's body. */
export async function receiveUpload(req: Request, start: () => Promise<StartedUpload>): Promise<Response> {
  let release: (() => void) | undefined;
  try {
    release = takeUploadSlot();
    const upload = await start();
    const result = await runUpload(db, upload, bodyOf(req), {
      log: (event, fields) => console.log("[uploads]", JSON.stringify({ event, ...fields })),
    });
    // A file can be refused after its first bytes. The sender hears why only
    // once it has finished sending, so the rest is read and dropped.
    await drain(req);
    return answer(resultStatus(result), result);
  } catch (error) {
    await drain(req);
    return notStarted(error);
  } finally {
    release?.();
  }
}

async function* bodyOf(req: Request): AsyncGenerator<Uint8Array> {
  if (!req.body) return;
  const reader = req.body.getReader();
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) return;
      yield value;
    }
  } finally {
    // Not cancelled: what is left is drained later.
    reader.releaseLock();
  }
}

const DRAIN_MS = 60_000;

async function drain(req: Request): Promise<void> {
  if (!req.body) return;
  // The reader above lets go a turn or two after it stops.
  for (let turn = 0; turn < 20 && req.body.locked; turn++) await nextTurn();
  if (req.body.locked) return;
  const until = Date.now() + DRAIN_MS;
  let bytes = 0;
  try {
    for await (const chunk of bodyOf(req)) {
      bytes += chunk.length;
      if (bytes > EXPORT_LIMITS.bodyBytes || Date.now() > until) {
        break;
      }
    }
  } catch {
    // The sender is gone; there is nobody to answer.
  }
}
