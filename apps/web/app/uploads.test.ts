import { gzipSync } from "node:zlib";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { eq, sql } from "drizzle-orm";
import { users } from "@wow/db";
import { startTestPostgres, type TestPostgres } from "@wow/db/testing";
import { fakeExport, fakeMarket, type FakeHouse } from "@wow/auctions/testing";
import { defaultPersonas, startFakeOidc, type FakeOidc } from "@wow/fake-oidc";
import { send, serve, startStrictProxy, zeros, type Running } from "../test/http";

// The two upload endpoints through the web app's own route handlers, with a
// stand-in Authentik and a real Postgres: who may upload, that a link works
// once and only while its owner has access, and what a sender is told.

const BASE = "http://localhost:3000";
const GROUP = "wowforever-test";
const CLIENT = { clientId: "wowforever-test", clientSecret: "test-only-client-secret" };
const MARKET = "us-normal-alliance";
const NOW = Math.floor(Date.now() / 1000);

let pg: TestPostgres;
let idp: FakeOidc;
let auth: typeof import("./api/auth/[...all]/route");
let start: typeof import("./signin/start/route");
let site: typeof import("./auctions/upload/send/route");
let link: typeof import("./auctions/upload/[token]/route");
let auctions: typeof import("@wow/auctions");

type Jar = Map<string, string>;
const cookie = (jar: Jar): string => [...jar].map(([k, v]) => `${k}=${v}`).join("; ");
function absorb(res: Response, jar: Jar): void {
  for (const line of res.headers.getSetCookie()) {
    const pair = line.split(";")[0]!;
    const at = pair.indexOf("=");
    const value = pair.slice(at + 1).trim();
    if (!value || /max-age=0/i.test(line)) jar.delete(pair.slice(0, at).trim());
    else jar.set(pair.slice(0, at).trim(), value);
  }
}

async function signIn(): Promise<{ jar: Jar; userId: string }> {
  const jar: Jar = new Map();
  const started = await start.POST(
    new Request(`${BASE}/signin/start`, {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded", origin: BASE },
      body: new URLSearchParams({ next: "/auctions" }),
    }),
  );
  absorb(started, jar);
  const authorize = new URL(started.headers.get("location")!);
  authorize.searchParams.set("persona", "member");
  const atIdp = await fetch(authorize, { redirect: "manual" });
  absorb(await auth.GET(new Request(atIdp.headers.get("location")!, { headers: { cookie: cookie(jar) } })), jar);
  const [user] = await pg.db.select({ id: users.id }).from(users);
  return { jar, userId: user!.id };
}

const file = (at = NOW - 3600, over: Partial<FakeHouse> = {}): string =>
  [
    ...fakeExport([
      {
        key: "_Alliance",
        lastFullScan: at,
        listings: Array.from({ length: 150 }, (_, i) => ({ itemId: 900_001 + (i % 5), name: `Thing ${"ABCDE"[i % 5]}x`, buyout: 100 + i, seen: at - 5 })),
        ...over,
      },
    ]),
  ].join("");

const post = (body: BodyInit, headers: Record<string, string>, market = MARKET) =>
  site.POST(new Request(`${BASE}/auctions/upload/send?market=${market}`, { method: "POST", headers, body }));
const put = (token: string, body: BodyInit) =>
  link.PUT(new Request(`${BASE}/auctions/upload/x`, { method: "PUT", body }), { params: Promise.resolve({ token }) });
const makeLink = (userId: string) => auctions.createUploadLink(pg.db, { userId, market: MARKET });
const scans = async () => Number((await pg.db.execute(sql`SELECT count(*) AS n FROM auctions.scans`)).rows[0]!.n);

beforeAll(async () => {
  pg = await startTestPostgres();
  idp = await startFakeOidc({
    client: { ...CLIENT, redirectUris: [`${BASE}/api/auth/callback/authentik`] },
    personas: defaultPersonas(GROUP),
  });
  Object.assign(process.env, {
    SITE_URL: BASE,
    DATABASE_URL: pg.url,
    AUTH_SECRET: "test-secret-that-is-at-least-thirty-two-characters",
    AUTH_ALLOWED_GROUP: GROUP,
    OIDC_ISSUER: idp.issuer,
    OIDC_CLIENT_ID: CLIENT.clientId,
    OIDC_CLIENT_SECRET: CLIENT.clientSecret,
  });
  auth = await import("./api/auth/[...all]/route");
  start = await import("./signin/start/route");
  site = await import("./auctions/upload/send/route");
  link = await import("./auctions/upload/[token]/route");
  auctions = await import("@wow/auctions");
});
afterAll(async () => {
  await idp?.stop();
  await pg?.stop();
});
beforeEach(async () => {
  await pg.db.execute(sql`TRUNCATE users, rate_limit, auctions.scans, auctions.markets, auctions.items, auctions.item_variants CASCADE`);
  idp.setOutage(false);
  idp.personas.get("member")!.groups = [GROUP];
});

describe("the site's upload", () => {
  it("stores a signed-in user's scan and answers with the result", async () => {
    const { jar, userId } = await signIn();
    const res = await post(gzipSync(file()), { cookie: cookie(jar), origin: BASE });
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ status: "stored", marketLabel: "US Normal Alliance", listings: 150, items: 5, complete: true });
    expect((await pg.db.execute(sql`SELECT uploaded_by FROM auctions.scans`)).rows).toEqual([{ uploaded_by: userId }]);
  });

  it("refuses someone who is not signed in, and another site's page", async () => {
    expect((await post(file(), { origin: BASE })).status).toBe(401);
    const { jar } = await signIn();
    expect((await post(file(), { cookie: cookie(jar), origin: "https://elsewhere.example.test" })).status).toBe(403);
    expect((await post(file(), { cookie: cookie(jar) })).status).toBe(403);
    expect(await scans()).toBe(0);
  });

  it("says why a file is refused, after reading it to the end", async () => {
    const { jar } = await signIn();
    const headers = { cookie: cookie(jar), origin: BASE };
    const wrong = await post(`AuctionatorDB = {}\n${" ".repeat(3_000_000)}`, headers);
    expect(wrong.status).toBe(422);
    expect(await wrong.json()).toMatchObject({ status: "refused", reason: "wrong_file" });
    const horde = await post(file(NOW - 3600, { key: "_Horde" }), headers);
    expect(await horde.json()).toMatchObject({ status: "refused", reason: "wrong_market" });
    const market = await post(file(), headers, "nowhere");
    expect(market.status).toBe(400);
    expect(((await market.json()) as { message: string }).message).toContain(MARKET);
  });
});

describe("a one-time upload link", () => {
  it("uploads as its owner without a session, once", async () => {
    const { userId } = await signIn();
    const { token } = await makeLink(userId);
    const res = await put(token, file());
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ status: "stored", via: "link" });
    const again = await put(token, file(NOW - 7200));
    expect(again.status).toBe(404);
    expect(await again.json()).toMatchObject({ error: "bad_link" });
    expect(await scans()).toBe(1);
  });

  it("does nothing when wrong or expired", async () => {
    const { userId } = await signIn();
    const { token } = await makeLink(userId);
    await pg.db.execute(sql`UPDATE auctions.uploads SET link_expires_at = now() - interval '1 second'`);
    for (const t of [token, "x", "A".repeat(43)]) expect((await put(t, file())).status).toBe(404);
    expect(await scans()).toBe(0);
  });

  it("stops working when its owner loses access, and survives an outage", async () => {
    const { userId } = await signIn();
    const { token } = await makeLink(userId);
    await pg.db.update(users).set({ membershipCheckedAt: sql`now() - interval '10 minutes'` }).where(eq(users.id, userId));
    idp.setOutage(true);
    expect((await put(token, file())).status).toBe(503);
    idp.setOutage(false);
    idp.personas.get("member")!.groups = [];
    expect((await put(token, file())).status).toBe(403);
    expect(await scans()).toBe(0);
  });

  it("is not spent while the site is busy", async () => {
    const { userId } = await signIn();
    const { token } = await makeLink(userId);
    const slots = Array.from({ length: auctions.EXPORT_LIMITS.concurrent }, () => auctions.takeUploadSlot());
    const busy = await put(token, file());
    expect(busy.status).toBe(503);
    expect(busy.headers.get("retry-after")).toBe("60");
    for (const release of slots) release();
    expect((await put(token, file())).status).toBe(200);
  });
});

describe("a link's own answer to GET", () => {
  const get = async (token: string) => {
    const res = await link.GET(new Request(`${BASE}/auctions/upload/x`), { params: Promise.resolve({ token }) });
    return { status: res.status, body: (await res.json()) as Record<string, unknown> };
  };

  it("says whether the link works and for which market, and does not use it up", async () => {
    const { userId } = await signIn();
    const { token } = await makeLink(userId);
    for (let i = 0; i < 2; i++) expect(await get(token)).toMatchObject({ status: 200, body: { status: "waiting", market: MARKET } });
    expect((await put(token, file())).status).toBe(200);
    expect(await get(token)).toMatchObject({ status: 404, body: { error: "bad_link" } });
    expect(await get("A".repeat(43))).toMatchObject({ status: 404, body: { error: "bad_link" } });
  });

  it("says so when the owner lost access", async () => {
    const { userId } = await signIn();
    const { token } = await makeLink(userId);
    await pg.db.update(users).set({ membershipCheckedAt: sql`now() - interval '10 minutes'` }).where(eq(users.id, userId));
    idp.personas.get("member")!.groups = [];
    expect(await get(token)).toMatchObject({ status: 403 });
  });
});

// Hundreds of MB go through here; the limit is against a hang, not a slow machine.
describe("large files through a proxy that loses early answers", { timeout: 180_000 }, () => {
  const SIZE = 60_000_000;
  let server: Running;
  let proxy: Running;

  beforeAll(async () => {
    server = await serve((req) => {
      const { pathname } = new URL(req.url);
      if (pathname === "/early") return Promise.resolve(new Response("too soon", { status: 404 }));
      if (pathname === "/auctions/upload/send") return site.POST(req);
      return link.PUT(req, { params: Promise.resolve({ token: pathname.split("/").at(-1)! }) });
    });
    proxy = await startStrictProxy(server.url);
  });
  afterAll(async () => {
    await proxy?.close();
    await server?.close();
  });

  /** The same request with a known length and chunked, as curl sends a file and a pipe. */
  async function bothWays(path: string, body: () => Iterable<Uint8Array>, length: number, options: { method?: string; headers?: Record<string, string> } = {}) {
    const replies = [];
    for (const known of [true, false]) {
      const reply = await send(`${proxy.url}${path}`, { ...options, body: body(), length: known ? length : undefined });
      expect(reply.sent, "the whole file was sent before the answer").toBe(length);
      replies.push({ status: reply.status, body: JSON.parse(reply.text) as Record<string, unknown> });
    }
    return replies;
  }
  const refused = (path: string, options?: { method?: string; headers?: Record<string, string> }) => bothWays(path, () => zeros(SIZE), SIZE, options);

  it("would lose an answer given too soon", async () => {
    expect(await send(`${proxy.url}/early`, { body: zeros(SIZE) })).toEqual({ status: 502, text: "error code: 502", sent: SIZE });
  });

  it("tell a stranger with a wrong link", async () => {
    for (const reply of await refused(`/auctions/upload/${"A".repeat(43)}`)) {
      expect(reply).toMatchObject({ status: 404, body: { error: "bad_link", message: expect.stringContaining("wrong, used or expired") } });
    }
  });

  it("tell the owner of a link that Authentik is away or that access ended", async () => {
    const { userId } = await signIn();
    const { token } = await makeLink(userId);
    const stale = () => pg.db.update(users).set({ membershipCheckedAt: sql`now() - interval '10 minutes'` }).where(eq(users.id, userId));
    await stale();
    idp.setOutage(true);
    for (const reply of await refused(`/auctions/upload/${token}`)) expect(reply).toMatchObject({ status: 503, body: { error: "unavailable" } });
    idp.setOutage(false);
    idp.personas.get("member")!.groups = [];
    expect((await refused(`/auctions/upload/${token}`))[0]).toMatchObject({ status: 403, body: { error: "forbidden" } });
  });

  it("tell the page's visitor: wrong origin, signed out, Authentik away", async () => {
    const path = `/auctions/upload/send?market=${MARKET}`;
    const elsewhere = { method: "POST", headers: { origin: "https://elsewhere.example.test" } };
    for (const reply of await refused(path, elsewhere)) expect(reply).toMatchObject({ status: 403, body: { error: "forbidden" } });
    for (const reply of await refused(path, { method: "POST", headers: { origin: BASE } })) expect(reply).toMatchObject({ status: 401, body: { error: "signed_out" } });
    const { jar } = await signIn();
    await pg.db.update(users).set({ membershipCheckedAt: sql`now() - interval '10 minutes'` });
    idp.setOutage(true);
    const signedIn = { method: "POST", headers: { origin: BASE, cookie: cookie(jar) } };
    for (const reply of await refused(path, signedIn)) expect(reply).toMatchObject({ status: 503, body: { error: "unavailable" } });
  });

  it("tell an uploader that the site is busy", async () => {
    const { userId } = await signIn();
    const { token } = await makeLink(userId);
    const slots = Array.from({ length: auctions.EXPORT_LIMITS.concurrent }, () => auctions.takeUploadSlot());
    for (const reply of await refused(`/auctions/upload/${token}`)) expect(reply).toMatchObject({ status: 503, body: { error: "busy" } });
    for (const release of slots) release();
    expect(await scans()).toBe(0);
  });

  it("tell an uploader what is wrong with a file refused at its start, its middle or its end", async () => {
    const { userId } = await signIn();
    const good = Buffer.from(file());
    const middle = good.indexOf('"return {') + 2000;
    const start = (text: string) => [Buffer.from(text), ...zeros(SIZE)];
    const packed = gzipSync(Buffer.concat([Buffer.from("AuctionatorDB = {"), Buffer.alloc(SIZE, 32)]), { level: 0 });
    const files: [reason: string, body: Uint8Array[]][] = [
      ["zip", start("PK\u0003\u0004")],
      ["wrong_file", start("AuctionatorDB = {")],
      ["wrong_file", [packed]],
      ["wrong_version", start("AucScanData = { [\"Version\"] = 9,")],
      ["broken", [good.subarray(0, middle), ...zeros(SIZE)]],
      ["wrong_market", [Buffer.from(file(NOW - 3600, { key: "_Horde" }))]],
    ];
    for (const [reason, body] of files) {
      const total = body.reduce((sum, b) => sum + b.length, 0);
      for (const length of [total, undefined]) {
        const { token } = await makeLink(userId);
        const reply = await send(`${proxy.url}/auctions/upload/${token}`, { body, length });
        expect(reply, reason).toMatchObject({ status: 422, sent: total });
        expect(JSON.parse(reply.text)).toMatchObject({ status: "refused", reason });
      }
    }
  });

  it("are stored and answered, with a known length and chunked, plain and compressed", async () => {
    const { userId } = await signIn();
    const large = (hoursAgo: number) => {
      const at = NOW - hoursAgo * 3600;
      return Buffer.from(file(at, { listings: fakeMarket({ listings: 60_000, items: 3000, at: at - 110, seed: 4, sellers: true }) }));
    };
    const inPieces = function* (bytes: Uint8Array) {
      for (let i = 0; i < bytes.length; i += 64 * 1024) yield bytes.subarray(i, i + 64 * 1024);
    };
    for (const [hoursAgo, packed, known] of [[5, false, true], [4, false, false], [3, true, true], [2, true, false]] as const) {
      const bytes = packed ? gzipSync(large(hoursAgo)) : large(hoursAgo);
      const { token } = await makeLink(userId);
      const reply = await send(`${proxy.url}/auctions/upload/${token}`, { body: inPieces(bytes), length: known ? bytes.length : undefined });
      expect(reply.status, `packed ${packed}, known length ${known}`).toBe(200);
      expect(JSON.parse(reply.text)).toMatchObject({ status: "stored", listings: 60_000, complete: true });
    }
    expect(await scans()).toBe(4);
  });
});
