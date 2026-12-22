// An answer that waits until the sender has finished sending (ADR-008).
//
// The site is behind Cloudflare, a tunnel and Traefik. An answer given while
// the file is still on its way is often lost there: a proxy drops the
// connection, and the sender sees "502" or half an answer instead of the
// reason. So the rest of the file is read and dropped first.
//
// Anyone can reach the upload endpoints, so that reading is bounded, more
// tightly for strangers than for people we know. Past a bound the answer goes
// out at once and the connection is closed, which stops the reading; such a
// sender may see a 502.

export interface Patience {
  /** Requests waited for at the same time, in this process. */
  atOnce: number;
  /** Bytes read and dropped per request. */
  bytes: number;
  /** Time waited per request. */
  ms: number;
}

/** "person": signed in, or holding a link the site made. "stranger": anyone else. */
export type Sender = "person" | "stranger";

export const PATIENCE: Record<Sender, Patience> = {
  // 100 MB is the most Cloudflare lets through, so no allowed file is cut
  // short. A minute is enough for a compressed export at 2 Mbit/s. Strangers and
  // people are counted apart, so strangers cannot take a person's place.
  stranger: { atOnce: 4, bytes: 100_000_000, ms: 60_000 },
  person: { atOnce: 8, bytes: 100_000_000, ms: 10 * 60_000 },
};

// Shared by every route bundle of the process.
const waiting = ((globalThis as { [key: symbol]: unknown })[Symbol.for("wow.web.answer-when-sent")] ??= {
  person: 0,
  stranger: 0,
}) as Record<Sender, number>;

/**
 * The one reader of a request's body. Whoever reads the file may stop at any
 * point, even in the middle of a read; the wait goes on from there with the
 * same reader, so it never has to get hold of the body first.
 */
const readers = new WeakMap<Request, ReadableStreamDefaultReader<Uint8Array>>();

export function bodyReader(req: Request): ReadableStreamDefaultReader<Uint8Array> | null {
  if (!req.body) return null;
  let reader = readers.get(req);
  if (!reader) readers.set(req, (reader = req.body.getReader()));
  return reader;
}

export async function answerWhenSent(
  req: Request,
  response: Response,
  sender: Sender,
  patience: Patience = PATIENCE[sender],
): Promise<Response> {
  if (await readToTheEnd(req, sender, patience)) return response;
  // Without this, Node keeps the connection and reads on for as long as the sender sends.
  response.headers.set("connection", "close");
  return response;
}

/** True when nothing is left to read. */
async function readToTheEnd(req: Request, sender: Sender, patience: Patience): Promise<boolean> {
  const reader = bodyReader(req);
  if (!reader) return true;
  if (Number(req.headers.get("content-length") ?? 0) > patience.bytes) return false;
  if (waiting[sender] >= patience.atOnce) return false;
  waiting[sender]++;
  let timer: NodeJS.Timeout | undefined;
  const late = new Promise<"late">((resolve) => {
    timer = setTimeout(() => resolve("late"), patience.ms);
    timer.unref();
  });
  try {
    for (let bytes = 0; ; ) {
      // Raced, because a sender that stops sending would be waited for forever.
      const next = await Promise.race([reader.read(), late]);
      if (next === "late") return false;
      if (next.done) return true;
      bytes += next.value.length;
      if (bytes > patience.bytes) return false;
    }
  } catch {
    // The sender is gone; there is nobody to answer.
    return true;
  } finally {
    clearTimeout(timer);
    waiting[sender]--;
  }
}
