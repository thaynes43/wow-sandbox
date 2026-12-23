import type { ClientRequest, IncomingMessage } from "node:http";
import { request as httpsRequest, type RequestOptions } from "node:https";
import { authorization, encryptMessage, type PushKeys, type PushTarget } from "./encrypt.js";
import { checkEndpoint, publicLookup } from "./endpoint.js";

// One message to one browser's push service (RFC 8030). node:https follows no
// redirects, which is wanted: an answer that points elsewhere is a failure.

/**
 * What became of it. "gone": the browser no longer takes messages at this
 * address. "unclear": all of it went out and no answer came, so it may arrive.
 */
export type PushOutcome = "sent" | "gone" | "failed" | "unclear";

export interface PushMessage {
  /** The service keeps the message this long for a device that is off. */
  ttlSeconds: number;
  /** Replaces an undelivered message with the same topic; at most 32 base64url characters. */
  topic: string;
  body: unknown;
}

/** node:https.request, or a stand-in for it in tests and `pnpm dev`. */
export type SendRequest = (url: URL, options: RequestOptions, onResponse: (res: IncomingMessage) => void) => ClientRequest;

export interface PushSender {
  keys: PushKeys;
  /** The site's address, which tells a push service who sends. */
  contact: string;
  request?: SendRequest;
  timeoutMs?: number;
}

export const PUSH_TIMEOUT_MS = 8_000;
/** Services allow a day at most. Apple asks senders not to sign anew more than once an hour. */
const SIGNED_FOR_MS = 12 * 60 * 60 * 1000;
const signed = new Map<string, { header: string; until: number }>();

function authorizationFor(sender: PushSender, origin: string): string {
  const key = `${sender.keys.publicKey} ${origin} ${sender.contact}`;
  const now = Date.now();
  const known = signed.get(key);
  if (known && known.until > now) return known.header;
  const header = authorization(sender.keys, origin, sender.contact, new Date(now + SIGNED_FOR_MS));
  signed.set(key, { header, until: now + SIGNED_FOR_MS / 2 });
  return header;
}

/** Never throws. `detail` is for the log: a status or an error code, never the endpoint. */
export async function postMessage(sender: PushSender, target: PushTarget, message: PushMessage): Promise<{ outcome: PushOutcome; detail: string }> {
  // Checked again here: whatever the table holds, nothing else is ever sent to.
  const endpoint = checkEndpoint(target.endpoint);
  if (!endpoint) return { outcome: "gone", detail: "not a push service" };
  const url = new URL(endpoint);
  const progress = { wentOut: false };
  try {
    const body = encryptMessage(target, Buffer.from(JSON.stringify(message.body)));
    const status = await exchange(sender, url, body, progress, {
      authorization: authorizationFor(sender, url.origin),
      "content-encoding": "aes128gcm",
      "content-type": "application/octet-stream",
      "content-length": String(body.length),
      ttl: String(message.ttlSeconds),
      topic: message.topic,
      urgency: "high",
    });
    if (status >= 200 && status < 300) return { outcome: "sent", detail: String(status) };
    return { outcome: status === 404 || status === 410 ? "gone" : "failed", detail: String(status) };
  } catch (error) {
    const { code, name } = error as { code?: unknown; name?: unknown };
    return { outcome: progress.wentOut ? "unclear" : "failed", detail: typeof code === "string" ? code : String(name) };
  }
}

function exchange(sender: PushSender, url: URL, body: Buffer, progress: { wentOut: boolean }, headers: Record<string, string>): Promise<number> {
  return new Promise((resolve, reject) => {
    // One limit for all of it: looking up the name, connecting and answering.
    const signal = AbortSignal.timeout(sender.timeoutMs ?? PUSH_TIMEOUT_MS);
    const send = sender.request ?? httpsRequest;
    const req = send(url, { method: "POST", headers, signal, lookup: publicLookup as RequestOptions["lookup"], agent: false }, (res) => {
      // The status says it all. The rest of the answer is not read.
      resolve(res.statusCode ?? 0);
      res.destroy();
    });
    req.on("error", reject);
    req.on("finish", () => (progress.wentOut = true));
    req.end(body);
  });
}
