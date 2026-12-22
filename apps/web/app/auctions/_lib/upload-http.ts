import { db } from "@wow/db";
import { runUpload, takeUploadSlot, UploadNotStarted, type StartedUpload, type Upload } from "@wow/auctions";
import { answerWhenSent, bodyReader } from "./answer-when-sent";

// What the two upload endpoints share: the one the site's page posts to, and
// the one-time links agents use (ADR-008). The file is read while it arrives
// and never stored. Answers are JSON and never repeat anything from the file.
// Every answer to a request with a file goes through answerWhenSent.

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

/** Takes a reading slot, starts the upload and reads the request's body. For people whose access was checked. */
export async function receiveUpload(req: Request, start: () => Promise<StartedUpload>): Promise<Response> {
  let release: (() => void) | undefined;
  let response: Response;
  try {
    release = takeUploadSlot();
    const upload = await start();
    const result = await runUpload(db, upload, bodyOf(req), {
      log: (event, fields) => console.log("[uploads]", JSON.stringify({ event, ...fields })),
    });
    response = answer(resultStatus(result), result);
  } catch (error) {
    response = notStarted(error);
  } finally {
    // Before the wait below: dropping the rest of a refused file needs no slot.
    release?.();
  }
  return answerWhenSent(req, response, "person");
}

/** The file. It can be refused after its first bytes; answerWhenSent then reads on from there. */
async function* bodyOf(req: Request): AsyncGenerator<Uint8Array> {
  const reader = bodyReader(req);
  while (reader) {
    const { done, value } = await reader.read();
    if (done) return;
    yield value;
  }
}
