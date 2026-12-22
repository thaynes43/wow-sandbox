import { gzipSync } from "node:zlib";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { eq, sql } from "drizzle-orm";
import { users } from "@wow/db";
import { startTestPostgres, type TestPostgres } from "@wow/db/testing";
import { fakeExport, type FakeHouse } from "@wow/auctions/testing";
import { defaultPersonas, startFakeOidc, type FakeOidc } from "@wow/fake-oidc";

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
