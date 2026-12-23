import { afterAll, beforeAll, expect, it } from "vitest";
import { sql } from "drizzle-orm";
import { startTestPostgres, type TestPostgres } from "@wow/db/testing";
import { defaultPersonas, startFakeOidc, type FakeOidc } from "@wow/fake-oidc";

// The site's own routes, loaded while Authentik is down: a sign-in says so, the
// health check does not notice, and once Authentik is back sign-in works
// without loading anything again.

const BASE = "http://localhost:3000";
const GROUP = "wowforever-test";
const redirectUris = [`${BASE}/api/auth/callback/authentik`];
const startIdp = (port?: number) => startFakeOidc({ port, client: { clientId: "c", clientSecret: "s", redirectUris }, personas: defaultPersonas(GROUP) });

let pg: TestPostgres;
let idp: FakeOidc;

const cookies = (res: Response) => res.headers.getSetCookie().map((c) => c.split(";")[0]).join("; ");

beforeAll(async () => {
  pg = await startTestPostgres();
  idp = await startIdp();
  Object.assign(process.env, {
    SITE_URL: BASE,
    DATABASE_URL: pg.url,
    AUTH_SECRET: "test-secret-that-is-at-least-thirty-two-characters",
    AUTH_ALLOWED_GROUP: GROUP,
    OIDC_ISSUER: idp.issuer,
    OIDC_CLIENT_ID: "c",
    OIDC_CLIENT_SECRET: "s",
  });
  await idp.stop();
});
afterAll(async () => {
  await idp?.stop();
  await pg?.stop();
});

it("refuses to sign anyone in while Authentik is down, and recovers without a restart", async () => {
  const [start, auth, health] = await Promise.all([import("./start/route"), import("../api/auth/[...all]/route"), import("../api/health/route")]);
  const begin = () =>
    start.POST(new Request(`${BASE}/signin/start`, { method: "POST", headers: { origin: BASE }, body: new URLSearchParams({ next: "/auctions?q=a" }) }));

  const refused = await begin();
  expect([refused.status, refused.headers.get("location")]).toEqual([303, `${BASE}/signin?error=no_answer&next=${encodeURIComponent("/auctions?q=a")}`]);
  const callback = await auth.GET(new Request(`${redirectUris[0]}?code=made-up&state=made-up`));
  expect([callback.status, callback.headers.get("location"), callback.headers.getSetCookie()]).toEqual([303, `${BASE}/signin?error=no_answer`, []]);
  expect(await (await auth.GET(new Request(`${BASE}/api/auth/get-session`))).json()).toBeNull();
  expect(await health.GET().json()).toEqual({ status: "ok" });
  expect((await pg.db.execute(sql`SELECT count(*)::int AS n FROM session`)).rows).toEqual([{ n: 0 }]);

  idp = await startIdp(Number(new URL(idp.issuer).port));
  const started = await begin();
  const authorize = new URL(started.headers.get("location")!);
  expect(authorize.origin).toBe(new URL(idp.issuer).origin);
  authorize.searchParams.set("persona", "member");
  const back = (await fetch(authorize, { redirect: "manual" })).headers.get("location")!;
  const done = await auth.GET(new Request(back, { headers: { cookie: cookies(started) } }));
  expect(done.headers.get("location")).toBe("/auctions?q=a");
  const session = await auth.GET(new Request(`${BASE}/api/auth/get-session`, { headers: { cookie: cookies(done) } }));
  expect(await session.json()).toMatchObject({ user: { email: "member@example.test" } });
});
