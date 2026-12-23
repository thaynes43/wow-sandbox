import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { sql } from "drizzle-orm";
import { startTestPostgres, type TestPostgres } from "@wow/db/testing";
import { defaultPersonas, startFakeOidc, type FakeOidc } from "@wow/fake-oidc";
import { createAuthRuntime, readAuthConfig, type AuthRuntime } from "./index.js";

// The site started while Authentik is down, in the two ways it can be down: it
// refuses connections, or it takes them and never answers. The routes are tested
// in apps/web/app/signin/outage.test.ts.

const BASE = "http://localhost:3000";
const GROUP = "wowforever-test";
const CLIENT = { clientId: "c", clientSecret: "s" };
const TIMEOUT_MS = 300;

let pg: TestPostgres;
let idp: FakeOidc | undefined;
let port: number;
let asked: number;

const startIdp = async (at?: number) => {
  idp = await startFakeOidc({ port: at, client: { ...CLIENT, redirectUris: [`${BASE}/api/auth/callback/authentik`] }, personas: defaultPersonas(GROUP) });
  port = Number(new URL(idp.issuer).port);
};
const stopIdp = async () => {
  await idp?.stop();
  idp = undefined;
};

function startSite(): AuthRuntime {
  const result = readAuthConfig({
    SITE_URL: BASE,
    AUTH_SECRET: "test-secret-that-is-at-least-thirty-two-characters",
    AUTH_ALLOWED_GROUP: GROUP,
    OIDC_ISSUER: `http://127.0.0.1:${port}/application/o/wowforever/`,
    OIDC_CLIENT_ID: CLIENT.clientId,
    OIDC_CLIENT_SECRET: CLIENT.clientSecret,
    NODE_ENV: "test",
  });
  if (!result.ok) throw new Error(result.problems.join("; "));
  const counted: typeof fetch = (...args) => {
    asked++;
    return fetch(...args);
  };
  return createAuthRuntime(result.config, pg.db, { fetch: counted, timeoutMs: TIMEOUT_MS });
}

const startRequest = () =>
  new Request(`${BASE}/api/auth/sign-in/social`, {
    method: "POST",
    headers: { "content-type": "application/json", origin: BASE },
    body: JSON.stringify({ provider: "authentik", callbackURL: "/" }),
  });
const cookies = (...responses: Response[]) => responses.flatMap((r) => r.headers.getSetCookie()).map((c) => c.split(";")[0]).join("; ");

/** All of a sign-in. Gives the headers of the browser that is signed in then. */
async function signIn(site: AuthRuntime): Promise<Headers> {
  const auth = (await site.signInAuth())!;
  const started = await auth.handler(startRequest());
  const authorize = new URL(((await started.json()) as { url: string }).url);
  authorize.searchParams.set("persona", "member");
  const back = (await fetch(authorize, { redirect: "manual" })).headers.get("location")!;
  return new Headers({ cookie: cookies(await auth.handler(new Request(back, { headers: { cookie: cookies(started) } }))) });
}
const count = async (table: string) => Number((await pg.db.execute(sql`SELECT count(*) AS n FROM ${sql.raw(table)}`)).rows[0]!.n);

beforeAll(async () => {
  pg = await startTestPostgres();
});
afterAll(() => pg?.stop());
beforeEach(async () => {
  await pg.db.execute(sql`TRUNCATE users, rate_limit CASCADE`);
  await startIdp();
  asked = 0;
});
afterEach(stopIdp);

const ways = [
  { way: "refuses connections", down: stopIdp, up: () => startIdp(port) },
  { way: "takes connections and never answers", down: async () => idp!.setOutage(true, "discovery"), up: async () => idp!.setOutage(false, "discovery") },
];

describe.each(ways)("a site started while Authentik $way", ({ down, up }) => {
  it("signs nobody in, and does so again once Authentik is back, without a restart", async () => {
    await down();
    const site = startSite();
    expect(await site.signInAuth()).toBeNull();
    // Nor does the part that needs no Authentik.
    expect((await site.auth.handler(startRequest())).ok).toBe(false);
    expect((await site.auth.handler(new Request(`${BASE}/api/auth/callback/authentik?code=x&state=y`))).headers.getSetCookie().filter((c) => c.includes("session_token"))).toEqual([]);
    expect([await count("users"), await count("session")]).toEqual([0, 0]);

    await up();
    expect(await site.getViewer(await signIn(site))).toMatchObject({ status: "signed_in", viewer: { email: "member@example.test" } });
  });

  it("knows the people who are signed in, and lets them sign out", async () => {
    const browser = await signIn(startSite());
    await down();
    const site = startSite();
    const started = Date.now();
    expect((await site.getViewer(browser)).status).toBe("signed_in");
    await site.auth.api.signOut({ headers: browser });
    expect((await site.getViewer(browser)).status).toBe("signed_out");
    expect(Date.now() - started).toBeLessThan(TIMEOUT_MS);
    expect(asked).toBe(1); // by the first site, before the outage
  });
});

describe("a slow Authentik", () => {
  it("is asked once for everyone who waits, and not for longer than the limit", async () => {
    idp!.setOutage(true, "discovery");
    const site = startSite();
    const started = Date.now();
    expect(await Promise.all(Array.from({ length: 20 }, () => site.signInAuth()))).toEqual(Array(20).fill(null));
    expect(asked).toBe(1);
    expect(Date.now() - started).toBeLessThan(TIMEOUT_MS * 3);

    idp!.setOutage(false, "discovery");
    const [first, second] = await Promise.all([site.signInAuth(), site.signInAuth()]);
    expect(first).not.toBeNull();
    expect(second).toBe(first);
    expect(await site.signInAuth()).toBe(first);
    expect(asked).toBe(2);
  });

  it("holds up one check per person, however many of their requests wait for it", async () => {
    const site = startSite();
    const browser = await signIn(site);
    await pg.db.execute(sql`UPDATE users SET membership_checked_at = now() - interval '1 hour'`);
    idp!.setOutage(true);
    asked = 0;
    const seen = await Promise.all(Array.from({ length: 20 }, () => site.getViewer(browser)));
    expect(new Set(seen.map((v) => v.status))).toEqual(new Set(["unavailable"]));
    expect(asked).toBe(2); // the addresses, then the token
    idp!.setOutage(false);
    expect((await site.getViewer(browser)).status).toBe("signed_in");
  });
});
