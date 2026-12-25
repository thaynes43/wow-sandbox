import { UploadNotStarted, type Log } from "@wow/uploads";
import { answerWhenSent, bodyReader } from "./answer-when-sent";

// How the site takes in a file, whichever section it is for (ADR-008). The file
// is read while it arrives and never stored. Answers are JSON and never repeat
// anything from the file. Every answer to a request with a file goes through
// answerWhenSent.

const JSON_HEADERS = { "content-type": "application/json", "cache-control": "no-store" };

export function answer(status: number, body: unknown, headers: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(body), { status, headers: { ...JSON_HEADERS, ...headers } });
}

/** What a section does with a file. */
export interface Receiver<Started> {
  /** One of the section's reading slots, or UploadNotStarted. */
  takeSlot(): () => void;
  /** Reads and stores it, and says what came of it. Never throws for a bad file. */
  run(started: Started, body: AsyncIterable<Uint8Array>, options: { log: Log }): Promise<{ status: string; reason: string | null; message: string | null }>;
}

const NOT_STARTED: Record<string, number> = { busy: 503, too_many: 429, bad_link: 404 };

export function notStarted(error: unknown): Response {
  if (error instanceof UploadNotStarted) {
    const headers: Record<string, string> = error.code === "busy" ? { "retry-after": "60" } : {};
    return answer(NOT_STARTED[error.code] ?? 400, { error: error.code, message: error.message }, headers);
  }
  console.error("[uploads] unexpected error", error instanceof Error ? error.name : "unknown");
  return answer(500, { error: "error", message: "Something went wrong on the site. Try again." });
}

function resultStatus({ status, reason }: { status: string; reason: string | null }): number {
  switch (status) {
    case "stored":
    case "duplicate":
    case "unchanged":
      return 200;
    case "held":
      return 409;
    case "refused":
      return 422;
    default:
      return reason === "interrupted" ? 400 : 500;
  }
}

/** Takes a reading slot, starts the upload and reads the request's body. For people whose access was checked. */
export async function receiveUpload<Started>(req: Request, section: Receiver<Started>, start: () => Promise<Started>): Promise<Response> {
  let release: (() => void) | undefined;
  let response: Response;
  try {
    release = section.takeSlot();
    const result = await section.run(await start(), bodyOf(req), {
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
