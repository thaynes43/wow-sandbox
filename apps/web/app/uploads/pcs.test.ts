import { existsSync, readFileSync } from "node:fs";
import { gzipSync } from "node:zlib";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { eq, sql } from "drizzle-orm";
import { fakeExport } from "@wow/auctions/testing";
import { users } from "@wow/db";
import type { TestPostgres } from "@wow/db/testing";
import type { FakeOidc } from "@wow/fake-oidc";
import { exampleLedger, fakeLedger } from "@wow/gear/testing";
import { findPowerShell, makePc } from "@wow/pc-uploads-tests";
import { send, serve, startStrictProxy, zeros } from "../../test/http";
import { BASE, GROUP, startTestSite, type TestSite } from "../../test/site";

// PCs that send by themselves (ADR-016), through the web app's own route
// handlers with a stand-in Authentik and a real Postgres: what a key is good
// for, when it ends, and that nobody can read it back. The last test runs the
// real script against these endpoints.

const NOW = Math.floor(Date.now() / 1000);
const MARKET = "us-normal-alliance";
let web: TestSite;
let pg: TestPostgres;
let idp: FakeOidc;
let uploads: typeof import("@wow/uploads");
let routes: {
  setUp: typeof import("./pc/route");
  gear: typeof import("../gear/upload/pc/route");
  auctions: typeof import("../auctions/upload/pc/route");
  gearPage: typeof import("../gear/upload/send/route");
  gearLink: typeof import("../gear/upload/[token]/route");
};

const ledger = (at = NOW - 3600) => fakeLedger(exampleLedger(at));
const scan = (key = "_Alliance", at = NOW - 3600) =>
  [...fakeExport([{ key, lastFullScan: at, listings: Array.from({ length: 150 }, (_, i) => ({ itemId: 900_001 + (i % 5), name: `Thing ${"ABCDE"[i % 5]}x`, buyout: 100 + i, seen: at - 5 })) }])].join("");

const bearer = (secret?: string): Record<string, string> => (secret === undefined ? {} : { authorization: `Bearer ${secret}` });
const setUp = (code: string, headers: Record<string, string> = {}) => routes.setUp.POST(new Request(`${BASE}/uploads/pc`, { method: "POST", headers: { ...bearer(code), ...headers } }));
const ask = (which: "gear" | "auctions", key?: string) => routes[which].GET(new Request(`${BASE}/${which}/upload/pc`, { headers: bearer(key) }));
const put = (which: "gear" | "auctions", key: string | undefined, body: BodyInit, headers: Record<string, string> = {}) =>
  routes[which].PUT(new Request(`${BASE}/${which}/upload/pc?market=eu-pvp-horde`, { method: "PUT", headers: { ...bearer(key), ...headers }, body }));
const count = async (table: string) => Number((await pg.db.execute(sql`SELECT count(*) AS n FROM ${sql.raw(table)}`)).rows[0]!.n);
/** The last check at Authentik was a while ago, so the next request asks again. */
const stale = () => pg.db.update(users).set({ membershipCheckedAt: sql`now() - interval '10 minutes'` });

async function newPc(userId: string, name = "Gaming PC"): Promise<{ id: string; code: string; key: string }> {
  const added = await uploads.addPc(pg.db, { userId, name, marketSlug: MARKET });
  if (added.status !== "added") throw new Error(added.status);
  const res = await setUp(added.code);
  expect(res.status).toBe(200);
  return { id: added.id, code: added.code, key: ((await res.json()) as { key: string }).key };
}

beforeAll(async () => {
  web = await startTestSite();
  ({ pg, idp } = web);
  uploads = await import("@wow/uploads");
  routes = {
    setUp: await import("./pc/route"),
    gear: await import("../gear/upload/pc/route"),
    auctions: await import("../auctions/upload/pc/route"),
    gearPage: await import("../gear/upload/send/route"),
    gearLink: await import("../gear/upload/[token]/route"),
  };
});
afterAll(() => web?.stop());
beforeEach(async () => {
  await pg.db.execute(sql`TRUNCATE users, rate_limit, auctions.scans, auctions.markets, auctions.items, auctions.item_variants CASCADE`);
  idp.setOutage(false);
  idp.personas.get("member")!.groups = [GROUP];
});

describe("a setup code", () => {
  it("is traded for a key once, and tells the PC whose it is", async () => {
    const { userId } = await web.signIn();
    const added = await uploads.addPc(pg.db, { userId, name: "  Gaming \n PC​ ", marketSlug: MARKET });
    if (added.status !== "added") throw new Error(added.status);
    expect(added.code).toMatch(/^([0-9A-HJKMNP-TV-Z]{5}-){4}[0-9A-HJKMNP-TV-Z]{5}$/);
    expect(await uploads.listPcs(pg.db, userId)).toEqual([]);
    const res = await setUp(added.code, { "x-script-version": "1" });
    expect(res.headers.get("cache-control")).toBe("no-store");
    expect(await res.json()).toEqual({ key: expect.stringMatching(/^wowpc_[\w-]{43}$/), name: "Gaming PC", person: "Test Member", market: "US Normal Alliance" });
    expect(await uploads.listPcs(pg.db, userId)).toEqual([{ id: added.id, name: "Gaming PC", marketSlug: MARKET, setUpAt: expect.any(Date), lastSentAt: null, outdated: false }]);
    const again = await setUp(added.code);
    expect(again.status).toBe(404);
    expect(await again.json()).toEqual({ error: "bad_code", message: expect.stringMatching(/wrong, was used or ran out/) });
  });

  it("goes to one of two that ask at the same time", async () => {
    const { userId } = await web.signIn();
    const added = await uploads.addPc(pg.db, { userId, name: "PC", marketSlug: MARKET });
    if (added.status !== "added") throw new Error(added.status);
    const answers = await Promise.all([1, 2, 3].map(() => setUp(added.code)));
    expect(answers.map((r) => r.status).sort()).toEqual([200, 404, 404]);
  });

  it("does nothing when it is wrong, ran out, or was replaced by a newer one", async () => {
    const { userId } = await web.signIn();
    const codes: string[] = [];
    for (let i = 0; i < 2; i++) {
      const added = await uploads.addPc(pg.db, { userId, name: "PC", marketSlug: MARKET });
      if (added.status === "added") codes.push(added.code);
    }
    expect((await setUp(codes[0]!)).status).toBe(404);
    for (const wrong of ["", "x", codes[1]!.toLowerCase(), codes[1]!.replace(/^./, (c) => (c === "A" ? "B" : "A"))]) expect((await setUp(wrong)).status, wrong).toBe(404);
    await pg.db.execute(sql`UPDATE upload_pcs SET code_expires_at = now() - interval '1 second'`);
    expect((await setUp(codes[1]!)).status).toBe(404);
  });

  it("asks for its owner's access, and waits out an outage", async () => {
    const { userId } = await web.signIn();
    const added = await uploads.addPc(pg.db, { userId, name: "PC", marketSlug: MARKET });
    if (added.status !== "added") throw new Error(added.status);
    await stale();
    idp.setOutage(true);
    expect((await setUp(added.code)).status).toBe(503);
    idp.setOutage(false);
    idp.personas.get("member")!.groups = [];
    expect((await setUp(added.code)).status).toBe(404);
    expect(await count("upload_pcs")).toBe(0);
  });
});

describe("a PC's key", () => {
  it("sends its owner's gear and scans, for the market chosen at setup, and says no more than what came of it", async () => {
    const { userId } = await web.signIn();
    const { id, key } = await newPc(userId);
    expect([(await ask("gear", key)).status, await (await ask("auctions", key)).json()]).toEqual([200, { status: "ready" }]);
    const gear = await put("gear", key, gzipSync(ledger()), { "x-script-version": "1" });
    expect(gear.status).toBe(200);
    expect(await gear.json()).toEqual({ status: "stored", reason: null, message: null });
    // Neither a market in the address nor one in the file moves a scan elsewhere.
    expect(await (await put("auctions", key, gzipSync(scan()))).json()).toEqual({ status: "stored", reason: null, message: null });
    const horde = await put("auctions", key, scan("_Horde", NOW - 1800));
    expect(horde.status).toBe(422);
    expect(await horde.json()).toEqual({ status: "refused", reason: "wrong_market", message: expect.stringMatching(/Horde, not US Normal Alliance/) });

    expect((await pg.db.execute(sql`SELECT DISTINCT user_id FROM gear.characters`)).rows).toEqual([{ user_id: userId }]);
    expect((await pg.db.execute(sql`SELECT uploaded_by FROM auctions.scans`)).rows).toEqual([{ uploaded_by: userId }]);
    const { listGearUploads, listLastPcGearUploads } = await import("@wow/gear");
    const { listLastPcUploads } = await import("@wow/auctions");
    expect(await listGearUploads(pg.db, userId)).toEqual([expect.objectContaining({ via: "pc", pcId: id, pcName: "Gaming PC" })]);
    expect(await listLastPcGearUploads(pg.db, userId)).toHaveLength(1);
    expect(await listLastPcUploads(pg.db, userId)).toEqual([expect.objectContaining({ via: "pc", pcId: id, marketSlug: MARKET, status: "refused" })]);
    expect((await uploads.listPcs(pg.db, userId))[0]!.lastSentAt).toBeInstanceOf(Date);
  });

  it("opens nothing else", async () => {
    const { userId } = await web.signIn();
    const { key } = await newPc(userId);
    const headers = { ...bearer(key), origin: BASE, cookie: `better-auth.session_token=${key}` };
    const { getAuthRuntime } = await import("@wow/auth");
    expect(await getAuthRuntime()!.getViewer(new Headers(headers))).toEqual({ status: "signed_out" });
    expect((await routes.gearPage.POST(new Request(`${BASE}/gear/upload/send`, { method: "POST", headers, body: ledger() }))).status).toBe(401);
    for (const token of [key, key.slice("wowpc_".length)]) {
      expect((await routes.gearLink.PUT(new Request(`${BASE}/gear/upload/x`, { method: "PUT", headers, body: ledger() }), { params: Promise.resolve({ token }) })).status).toBe(404);
    }
    const { validateAccessToken } = await import("@wow/oauth");
    expect(await validateAccessToken(pg.db, key)).toMatchObject({ ok: false });
    // Nor does it make another key.
    expect((await setUp(key)).status).toBe(404);
    expect(await count("gear.characters")).toBe(0);
  });

  it("gets one and the same answer when it is wrong, removed, or its owner lost access", async () => {
    const { userId } = await web.signIn();
    const removed = await newPc(userId, "Old PC");
    const lost = await newPc(userId, "Gaming PC");
    const waiting = await uploads.addPc(pg.db, { userId, name: "PC", marketSlug: MARKET });
    // Only its owner can remove it.
    const [other] = await pg.db.insert(users).values({ email: "someone-else@example.test" }).returning({ id: users.id });
    expect(await uploads.removePc(pg.db, { userId: other!.id, id: removed.id })).toBe(false);
    expect((await ask("gear", removed.key)).status).toBe(200);
    expect(await uploads.removePc(pg.db, { userId, id: removed.id })).toBe(true);

    await stale();
    idp.personas.get("member")!.groups = [];
    const seen = new Set<string>();
    const secrets = [lost.key, removed.key, `wowpc_${"A".repeat(43)}`, "x", undefined, waiting.status === "added" ? waiting.code : ""];
    for (const secret of secrets) {
      for (const res of [await ask("gear", secret), await put("gear", secret, ledger()), await ask("auctions", secret), await put("auctions", secret, scan())]) {
        seen.add(JSON.stringify([res.status, [...res.headers], await res.text()]));
      }
    }
    expect([...seen]).toHaveLength(1);
    expect(JSON.parse([...seen][0]!)[0]).toBe(401);
    expect(await count("gear.uploads")).toBe(0);
    expect(await count("upload_pcs")).toBe(0);

    // Coming back does not bring the old key back.
    idp.personas.get("member")!.groups = [GROUP];
    await web.signIn();
    expect((await ask("gear", lost.key)).status).toBe(401);
  });

  it("survives an outage at Authentik, a busy site and a used-up day", async () => {
    const { userId } = await web.signIn();
    const { key } = await newPc(userId);
    await stale();
    idp.setOutage(true);
    expect((await put("gear", key, ledger())).status).toBe(503);
    idp.setOutage(false);
    const gear = await import("@wow/gear");
    const slots = Array.from({ length: gear.GEAR_LIMITS.concurrent }, () => gear.takeGearUploadSlot());
    const busy = await put("gear", key, ledger());
    expect([busy.status, busy.headers.get("retry-after")]).toEqual([503, "60"]);
    for (const release of slots) release();
    // The day's uploads are the person's, whichever way they came.
    await pg.db.execute(sql`INSERT INTO gear.uploads (user_id, via, status) SELECT ${userId}, 'site', 'refused' FROM generate_series(2, ${gear.GEAR_LIMITS.perUserPerDay})`);
    expect((await put("gear", key, ledger())).status).toBe(200);
    expect([(await ask("gear", key)).status, (await put("gear", key, ledger())).status, (await ask("auctions", key)).status]).toEqual([429, 429, 200]);
  });

  it("and the setup code are nowhere in the database or the log", async () => {
    const lines: unknown[] = [];
    const spies = (["log", "warn", "error"] as const).map((level) => vi.spyOn(console, level).mockImplementation((...args) => void lines.push(args)));
    try {
      const { userId } = await web.signIn();
      const { key, code } = await newPc(userId);
      await put("gear", key, ledger());
      await put("gear", `${key}x`, ledger());
      await setUp(code);
      const tables = await pg.db.execute(sql`SELECT (SELECT jsonb_agg(p) FROM upload_pcs p)::text AS pcs, (SELECT jsonb_agg(u) FROM gear.uploads u)::text AS uploads`);
      const kept = JSON.stringify([tables.rows, lines]);
      expect(kept).toMatch(/"event\\*":\\*"pc\.set_up/);
      for (const secret of [key, key.slice(6), code]) expect(kept).not.toContain(secret);
      expect(kept).not.toMatch(/Madeup/);
    } finally {
      for (const spy of spies) spy.mockRestore();
    }
  });

  it("is answered after the whole file, even when it is wrong", { timeout: 60_000 }, async () => {
    const server = await serve((req) => routes.auctions.PUT(req));
    const proxy = await startStrictProxy(server.url);
    try {
      const reply = await send(`${proxy.url}/auctions/upload/pc`, { headers: bearer("wowpc_nobody"), body: zeros(20_000_000), length: 20_000_000 });
      expect(reply).toMatchObject({ status: 401, sent: 20_000_000 });
      expect(JSON.parse(reply.text)).toMatchObject({ error: "bad_key" });
    } finally {
      await proxy.close();
      await server.close();
    }
  });
});

describe("a person's PCs", () => {
  it("are at most five, each with a readable name", async () => {
    const { userId } = await web.signIn();
    for (const name of ["", " ​ ", "x".repeat(41), null, 5]) expect(await uploads.addPc(pg.db, { userId, name, marketSlug: MARKET })).toEqual({ status: "bad_name" });
    for (let i = 1; i <= uploads.PC_LIMITS.perUser; i++) await newPc(userId, `PC ${i}`);
    expect(await uploads.addPc(pg.db, { userId, name: "One more", marketSlug: MARKET })).toEqual({ status: "full" });
  });

  it("show when their script is older than the site's", async () => {
    const { userId } = await web.signIn();
    const { key } = await newPc(userId);
    await pg.db.execute(sql`UPDATE upload_pcs SET script_version = 9999`);
    await put("gear", key, ledger(), { "x-script-version": "not a number" });
    expect((await uploads.listPcs(pg.db, userId))[0]!.outdated).toBe(false);
    expect((await pg.db.execute(sql`SELECT script_version FROM upload_pcs`)).rows).toEqual([{ script_version: 9999 }]);
    // Asking is enough: the script does it right after an update.
    await routes.gear.GET(new Request(`${BASE}/gear/upload/pc`, { headers: { ...bearer(key), "x-script-version": String(uploads.PC_SCRIPT_VERSION) } }));
    expect((await pg.db.execute(sql`SELECT script_version FROM upload_pcs`)).rows).toEqual([{ script_version: uploads.PC_SCRIPT_VERSION }]);
  });

  it("are asked about once a day: who was shut out loses them without sending anything", async () => {
    const { userId } = await web.signIn();
    await newPc(userId);
    const { checkPcOwners } = await import("../../pcs");
    const age = (hours: number) => pg.db.update(users).set({ membershipCheckedAt: sql`now() - make_interval(hours => ${hours})` }).where(eq(users.id, userId));
    idp.personas.get("member")!.groups = [];
    await age(23);
    await checkPcOwners();
    expect(await count("upload_pcs")).toBe(1);
    await age(25);
    idp.setOutage(true);
    await checkPcOwners();
    expect(await count("upload_pcs")).toBe(1);
    idp.setOutage(false);
    await checkPcOwners();
    expect(await count("upload_pcs")).toBe(0);
  });
});

describe("the setup command", () => {
  it("gets the script as text, which PowerShell runs and a browser shows", async () => {
    const { default: config } = await import("../../next.config");
    expect(await config.headers!()).toContainEqual({ source: uploads.SCRIPT_PATH, headers: [{ key: "Content-Type", value: "text/plain; charset=utf-8" }] });
  });

  it("fetches the script from this site, which it need not name when it is the script's own", () => {
    expect(uploads.setupCommand(uploads.SCRIPT_DEFAULT_SITE, "CODE")).toBe(
      "[Net.ServicePointManager]::SecurityProtocol = 'Tls12'; & ([scriptblock]::Create((irm https://wowforever.haynesnetwork.com/uploads/pc.ps1))) setup CODE",
    );
    expect(uploads.setupCommand(BASE, "CODE")).toMatch(/irm http:\/\/localhost:3000\/uploads\/pc\.ps1\)\)\) setup CODE -Site http:\/\/localhost:3000$/);
    const script = readFileSync(new URL("../../public/uploads/pc.ps1", import.meta.url), "utf8");
    expect(script).toContain(`[string]$Site = '${uploads.SCRIPT_DEFAULT_SITE}'`);
    expect(uploads.INSTALLED_SCRIPT).toBe("$env:LOCALAPPDATA\\WowForeverUploads\\uploads.ps1");
  });
});

describe.skipIf(!findPowerShell())("the script on a PC", { timeout: 120_000 }, () => {
  it("sets itself up, sends both files, and stops when the PC is removed", async () => {
    const { userId } = await web.signIn();
    const added = await uploads.addPc(pg.db, { userId, name: "Gaming PC", marketSlug: MARKET });
    if (added.status !== "added") throw new Error(added.status);
    const server = await serve((req) => {
      const { pathname } = new URL(req.url);
      const route = { "/uploads/pc": routes.setUp, "/gear/upload/pc": routes.gear, "/auctions/upload/pc": routes.auctions }[pathname] as Record<string, (req: Request) => Promise<Response>> | undefined;
      return route?.[req.method]?.(req) ?? Promise.resolve(new Response(null, { status: 404 }));
    });
    const pc = makePc();
    try {
      const site = { url: server.url, code: added.code };
      pc.write("GearLedger.lua", ledger());
      pc.write("Auc-ScanData.lua", scan());
      const out = await pc.setUp(site, "Look; Look; Look");
      expect(out).toMatch(/set up as "Gaming PC"\. Its files go to the account of Test Member, auction scans to US Normal Alliance\./);
      expect(out).toMatch(/gear, account 1: sent\. The site says: stored\./);
      expect(out).toMatch(/auctions, account 1: sent\. The site says: stored\./);
      expect((await pg.db.execute(sql`SELECT via, status FROM gear.uploads UNION ALL SELECT via, status FROM auctions.uploads`)).rows).toEqual([{ via: "pc", status: "stored" }, { via: "pc", status: "stored" }]);
      pc.write("Auc-ScanData.lua", scan("_Horde"));
      expect(await pc.run("Invoke-Send")).toMatch(/gear, account 1: sent\. The site says: unchanged\. Nothing in the file is newer.*\nauctions, account 1: sent\. The site says: refused\. The file is from Horde/);
      await uploads.removePc(pg.db, { userId, id: added.id });
      expect(await pc.run("try { Invoke-Send } catch { $_.Exception.Message }")).toMatch(/The site no longer takes files from this PC/);
      expect(existsSync(pc.base)).toBe(true);
      expect(await pc.run("Invoke-Remove")).toMatch(/Removed:/);
      expect(existsSync(pc.base)).toBe(false);
    } finally {
      pc.remove();
      await server.close();
    }
  });
});
