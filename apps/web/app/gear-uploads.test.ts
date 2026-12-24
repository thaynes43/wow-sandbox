import { gzipSync } from "node:zlib";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { eq, sql } from "drizzle-orm";
import { users } from "@wow/db";
import type { TestPostgres } from "@wow/db/testing";
import { exampleLedger, fakeLedger } from "@wow/gear/testing";
import type { FakeOidc } from "@wow/fake-oidc";
import { send, serve, startStrictProxy, zeros, type Running } from "../test/http";
import { BASE, cookie, GROUP, startTestSite, type TestSite } from "../test/site";

// The gear section's two upload endpoints through the web app's own route
// handlers. What they share with the auction ones is tested in uploads.test.ts;
// here it is that this section is wired to it, and what a sender is told.

const NOW = Math.floor(Date.now() / 1000);
let web: TestSite;
let pg: TestPostgres;
let idp: FakeOidc;
let page: typeof import("./gear/upload/send/route");
let link: typeof import("./gear/upload/[token]/route");
let auctionLink: typeof import("./auctions/upload/[token]/route");
let gear: typeof import("@wow/gear");

const file = (at = NOW - 3600): string => fakeLedger(exampleLedger(at));
const post = (body: BodyInit, headers: Record<string, string>) => page.POST(new Request(`${BASE}/gear/upload/send`, { method: "POST", headers, body }));
const at = (token: string) => ({ params: Promise.resolve({ token }) });
const put = (token: string, body: BodyInit, method: "PUT" | "POST" = "PUT") => link[method](new Request(`${BASE}/gear/upload/x`, { method, body }), at(token));
const get = async (token: string) => {
  const res = await link.GET(new Request(`${BASE}/gear/upload/x`), at(token));
  return { status: res.status, body: (await res.json()) as Record<string, unknown> };
};
const characters = async () => (await pg.db.execute(sql`SELECT user_id FROM gear.characters`)).rows;
const accessEnds = (userId: string) => pg.db.update(users).set({ membershipCheckedAt: sql`now() - interval '10 minutes'` }).where(eq(users.id, userId));

beforeAll(async () => {
  web = await startTestSite();
  ({ pg, idp } = web);
  page = await import("./gear/upload/send/route");
  link = await import("./gear/upload/[token]/route");
  auctionLink = await import("./auctions/upload/[token]/route");
  gear = await import("@wow/gear");
});
afterAll(() => web?.stop());
beforeEach(async () => {
  await pg.db.execute(sql`TRUNCATE users, rate_limit CASCADE`);
  idp.setOutage(false);
  idp.personas.get("member")!.groups = [GROUP];
});

describe("the page's upload", () => {
  it("stores a signed-in person's gear as theirs and answers with counts, not names", async () => {
    const { jar, userId } = await web.signIn();
    const res = await post(gzipSync(file()), { cookie: cookie(jar), origin: BASE });
    expect(res.status).toBe(200);
    const text = await res.text();
    expect(JSON.parse(text)).toMatchObject({ status: "stored", via: "site", characters: 1, parts: 8, items: 32, skipped: 0 });
    expect(text).not.toMatch(/Madeup|Player-/);
    expect(await characters()).toEqual([{ user_id: userId }]);
    const again = await post(file(), { cookie: cookie(jar), origin: BASE });
    expect([again.status, ((await again.json()) as { status: string }).status]).toEqual([200, "unchanged"]);
  });

  it("refuses someone who is not signed in, another site's page and another addon's file", async () => {
    expect((await post(file(), { origin: BASE })).status).toBe(401);
    const { jar } = await web.signIn();
    expect((await post(file(), { cookie: cookie(jar), origin: "https://elsewhere.example.test" })).status).toBe(403);
    expect((await post(file(), { cookie: cookie(jar) })).status).toBe(403);
    const wrong = await post(`AucScanData = {}`, { cookie: cookie(jar), origin: BASE });
    expect(wrong.status).toBe(422);
    expect(await wrong.json()).toMatchObject({ status: "refused", reason: "wrong_file", message: expect.stringMatching(/Auctioneer scan/) });
    expect(await characters()).toEqual([]);
  });
});

describe("a one-time link", () => {
  it("says whether it works, takes the file once, and logs neither itself nor a name", async () => {
    const log = vi.spyOn(console, "log").mockImplementation(() => {});
    try {
      const { userId } = await web.signIn();
      const { token } = await gear.createGearUploadLink(pg.db, userId);
      for (let i = 0; i < 2; i++) expect(await get(token)).toEqual({ status: 200, body: { status: "waiting", expiresAt: expect.any(String), message: expect.stringMatching(/PUT/) } });
      const res = await put(token, file(), "POST");
      expect(res.status).toBe(200);
      expect(await res.json()).toMatchObject({ status: "stored", via: "link" });
      expect(await get(token)).toMatchObject({ status: 404, body: { error: "bad_link" } });
      expect((await put(token, file(NOW - 60))).status).toBe(404);
      expect(await characters()).toEqual([{ user_id: userId }]);
      const lines = JSON.stringify(log.mock.calls);
      expect(lines).toMatch(/upload\.done/);
      expect(lines).not.toMatch(new RegExp(`${token}|Madeup|Player-`));
    } finally {
      log.mockRestore();
    }
  });

  it("is worth nothing at the auction upload", async () => {
    const { userId } = await web.signIn();
    const { token } = await gear.createGearUploadLink(pg.db, userId);
    expect((await auctionLink.PUT(new Request(`${BASE}/auctions/upload/x`, { method: "PUT", body: file() }), at(token))).status).toBe(404);
    expect(await get(token)).toMatchObject({ status: 200 });
  });

  it("stops working when its owner loses access, and waits out an outage and a busy site", async () => {
    const { userId } = await web.signIn();
    const { token } = await gear.createGearUploadLink(pg.db, userId);
    const slots = Array.from({ length: gear.GEAR_LIMITS.concurrent }, () => gear.takeGearUploadSlot());
    const busy = await put(token, file());
    expect([busy.status, busy.headers.get("retry-after")]).toEqual([503, "60"]);
    for (const release of slots) release();
    await accessEnds(userId);
    idp.setOutage(true);
    expect((await put(token, file())).status).toBe(503);
    idp.setOutage(false);
    idp.personas.get("member")!.groups = [];
    expect((await put(token, file())).status).toBe(403);
    expect(await characters()).toEqual([]);
  });
});

describe("behind a proxy that loses early answers", { timeout: 120_000 }, () => {
  let server: Running;
  let proxy: Running;
  beforeAll(async () => {
    server = await serve((req) => link.PUT(req, at(new URL(req.url).pathname.split("/").at(-1)!)));
    proxy = await startStrictProxy(server.url);
  });
  afterAll(async () => {
    await proxy?.close();
    await server?.close();
  });

  it("a sender learns why the wrong file was refused, however large it is", async () => {
    const { userId } = await web.signIn();
    const SIZE = 30_000_000;
    const files: [reason: string, body: Uint8Array[]][] = [
      ["wrong_file", [Buffer.from("AucScanData = {"), ...zeros(SIZE)]],
      ["too_large", [Buffer.from("GearLedgerDB = { "), ...Array.from({ length: SIZE / 1e6 }, () => Buffer.alloc(1e6, 32))]],
    ];
    for (const [reason, body] of files) {
      const length = body.reduce((sum, b) => sum + b.length, 0);
      for (const known of [length, undefined]) {
        const { token } = await gear.createGearUploadLink(pg.db, userId);
        const reply = await send(`${proxy.url}/gear/upload/${token}`, { body, length: known });
        expect(reply, reason).toMatchObject({ status: 422, sent: length });
        expect(JSON.parse(reply.text)).toMatchObject({ status: "refused", reason });
      }
    }
  });
});
