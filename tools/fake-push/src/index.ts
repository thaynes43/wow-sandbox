import { randomBytes, webcrypto } from "node:crypto";
import { createServer, request as httpRequest, type ClientRequest, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import type { RequestOptions } from "node:https";
import { importJWK, jwtVerify } from "jose";

// A stand-in for a browser and its push service, for tests and local
// development only. It makes subscriptions like a browser's, takes the site's
// messages like Google's or Apple's service would, is as strict as they are
// about the headers, and opens each message with the browser's private key.
//
// It opens them with WebCrypto and checks signatures with jose, so nothing here
// is shared with the code it tests (packages/alerts/src/encrypt.ts).
//
// The site only ever sends to the real services' addresses. `request` takes
// the place of node:https.request and brings what is meant for them here
// instead. It listens on loopback only and refuses to run in production.

const { subtle } = webcrypto;

export interface FakeSubscription {
  endpoint: string;
  keys: { p256dh: string; auth: string };
}

export interface ReceivedMessage {
  endpoint: string;
  ttl: number;
  urgency: string | undefined;
  topic: string | undefined;
  /** The site's public key and the claims it signed. */
  sender: string;
  claims: Record<string, unknown>;
  /** The decrypted JSON. */
  body: unknown;
}

/** A status to answer with, or never answering at all. */
export type Answer = number | "hang";

export interface FakePush {
  subscribe: (host?: string) => Promise<FakeSubscription>;
  /** What arrived and could be opened, oldest first. */
  messages: ReceivedMessage[];
  /** Every request, including those answered with an error. */
  requests: string[];
  /** What to answer from now on: for one endpoint, or for all. 201 unless told otherwise. */
  answer: (answer: Answer, endpoint?: string) => void;
  request: (url: URL, options: RequestOptions, onResponse: (res: IncomingMessage) => void) => ClientRequest;
  origin: string;
  stop: () => Promise<void>;
}

const text = new TextEncoder();
const joined = (...parts: Uint8Array[]): Uint8Array => new Uint8Array(Buffer.concat(parts));

async function derive(secret: Uint8Array, salt: Uint8Array, info: Uint8Array, bytes: number): Promise<Uint8Array> {
  const key = await subtle.importKey("raw", secret, "HKDF", false, ["deriveBits"]);
  return new Uint8Array(await subtle.deriveBits({ name: "HKDF", hash: "SHA-256", salt, info }, key, bytes * 8));
}

/** Opens an aes128gcm body (RFC 8188, RFC 8291) as the browser does. Throws when it was not meant for this one. */
export async function openMessage(body: Uint8Array, browser: { privateKey: webcrypto.CryptoKey; publicKey: Uint8Array; auth: Uint8Array }): Promise<Uint8Array> {
  const salt = body.slice(0, 16);
  const recordSize = Buffer.from(body).readUInt32BE(16);
  const idLength = body[20]!;
  const senderKey = body.slice(21, 21 + idLength);
  const record = body.slice(21 + idLength);
  if (record.length > recordSize) throw new Error("more than one record");
  const peer = await subtle.importKey("raw", senderKey, { name: "ECDH", namedCurve: "P-256" }, false, []);
  const shared = new Uint8Array(await subtle.deriveBits({ name: "ECDH", public: peer }, browser.privateKey, 256));
  const ikm = await derive(shared, browser.auth, joined(text.encode("WebPush: info\0"), browser.publicKey, senderKey), 32);
  const key = await subtle.importKey("raw", await derive(ikm, salt, text.encode("Content-Encoding: aes128gcm\0"), 16), "AES-GCM", false, ["decrypt"]);
  const iv = await derive(ikm, salt, text.encode("Content-Encoding: nonce\0"), 12);
  const padded = new Uint8Array(await subtle.decrypt({ name: "AES-GCM", iv }, key, record));
  const end = padded.findLastIndex((byte) => byte !== 0);
  if (padded[end] !== 2) throw new Error("the last record is not marked as the last");
  return padded.slice(0, end);
}

async function read(req: IncomingMessage): Promise<Uint8Array> {
  const chunks: Buffer[] = [];
  for await (const chunk of req) chunks.push(chunk as Buffer);
  return new Uint8Array(Buffer.concat(chunks));
}

export async function startFakePush(options: { port?: number; onMessage?: (message: ReceivedMessage) => void } = {}): Promise<FakePush> {
  if (process.env.NODE_ENV === "production") throw new Error("the stand-in push service never runs in production");
  const browsers = new Map<string, { privateKey: webcrypto.CryptoKey; publicKey: Uint8Array; auth: Uint8Array }>();
  const messages: ReceivedMessage[] = [];
  const requests: string[] = [];
  const answers = new Map<string, Answer>();
  let everywhere: Answer = 201;

  async function subscribe(host = "fcm.googleapis.com"): Promise<FakeSubscription> {
    const pair = (await subtle.generateKey({ name: "ECDH", namedCurve: "P-256" }, false, ["deriveBits"])) as webcrypto.CryptoKeyPair;
    const publicKey = new Uint8Array(await subtle.exportKey("raw", pair.publicKey));
    const auth = new Uint8Array(randomBytes(16));
    const endpoint = `https://${host}/fcm/send/${randomBytes(24).toString("base64url")}`;
    browsers.set(endpoint, { privateKey: pair.privateKey, publicKey, auth });
    return { endpoint, keys: { p256dh: Buffer.from(publicKey).toString("base64url"), auth: Buffer.from(auth).toString("base64url") } };
  }

  /** What a real service would refuse, or null. */
  async function take(req: IncomingMessage, endpoint: string, body: Uint8Array): Promise<string | null> {
    const h = req.headers;
    const browser = browsers.get(endpoint)!;
    if (req.method !== "POST") return "method";
    if (!/^\d+$/.test(String(h.ttl))) return "ttl";
    if (h.urgency !== undefined && !["very-low", "low", "normal", "high"].includes(String(h.urgency))) return "urgency";
    if (h.topic !== undefined && !/^[\w-]{1,32}$/.test(String(h.topic))) return "topic";
    if (h["content-encoding"] !== "aes128gcm") return "content-encoding";
    if (body.length > 4096) return "too large";
    const vapid = /^vapid t=([\w-]+\.[\w-]+\.[\w-]+), k=([\w-]{87})$/.exec(String(h.authorization));
    if (!vapid) return "authorization";
    const point = Buffer.from(vapid[2]!, "base64url");
    const jwk = { kty: "EC", crv: "P-256", x: point.subarray(1, 33).toString("base64url"), y: point.subarray(33).toString("base64url") };
    const { payload } = await jwtVerify(vapid[1]!, await importJWK(jwk, "ES256"), { audience: new URL(endpoint).origin });
    if (!payload.exp || payload.exp > Date.now() / 1000 + 24 * 3600) return "exp";
    if (!/^(https:\/\/|http:\/\/localhost|mailto:)/.test(String(payload.sub))) return "sub";
    const message: ReceivedMessage = {
      endpoint,
      ttl: Number(h.ttl),
      urgency: h.urgency as string | undefined,
      topic: h.topic as string | undefined,
      sender: vapid[2]!,
      claims: payload,
      body: JSON.parse(Buffer.from(await openMessage(body, browser)).toString("utf8")) as unknown,
    };
    messages.push(message);
    options.onMessage?.(message);
    return null;
  }

  const server: Server = createServer((req: IncomingMessage, res: ServerResponse) => {
    void (async () => {
      // `pnpm dev`: a page asks for a subscription in place of the browser's own, and for what has arrived.
      if (req.method === "GET") {
        const body = req.url === "/subscribe" ? await subscribe() : messages;
        return void res.writeHead(200, { "content-type": "application/json", "access-control-allow-origin": "*" }).end(JSON.stringify(body));
      }
      const endpoint = `https://${req.headers.host}${req.url}`;
      requests.push(endpoint);
      const body = await read(req);
      const answer = answers.get(endpoint) ?? everywhere;
      if (answer === "hang") return;
      if (answer >= 300 && answer < 400) return void res.writeHead(answer, { location: "http://127.0.0.1:1/elsewhere" }).end();
      if (answer !== 201) return void res.writeHead(answer).end("no");
      if (!browsers.has(endpoint)) return void res.writeHead(410).end();
      const problem = await take(req, endpoint, body).catch((error: unknown) => String(error));
      res.writeHead(problem ? 400 : 201).end(problem ?? "");
    })();
  });
  await new Promise<void>((resolve) => server.listen(options.port ?? 0, "127.0.0.1", resolve));
  const address = server.address();
  const port = typeof address === "object" && address ? address.port : 0;

  return {
    messages,
    requests,
    origin: `http://127.0.0.1:${port}`,
    subscribe,
    answer(answer, endpoint) {
      if (endpoint) answers.set(endpoint, answer);
      else {
        everywhere = answer;
        answers.clear();
      }
    },
    request: (url, { method, headers, signal }, onResponse) =>
      httpRequest({ host: "127.0.0.1", port, path: `${url.pathname}${url.search}`, method, headers: { ...(headers as Record<string, string>), host: url.host }, signal, agent: false }, onResponse),
    stop: () =>
      new Promise((resolve) => {
        server.closeAllConnections();
        server.close(() => resolve());
      }),
  };
}
