import { users } from "@wow/db";
import { startTestPostgres, type TestPostgres } from "@wow/db/testing";
import { defaultPersonas, startFakeOidc, type FakeOidc } from "@wow/fake-oidc";

// For tests only: what the web app's route handlers need to run, a real
// Postgres and a stand-in Authentik, and a way to sign in through them. Import
// the routes after startTestSite(), which sets the environment.

export const BASE = "http://localhost:3000";
export const GROUP = "wowforever-test";
const CLIENT = { clientId: "wowforever-test", clientSecret: "test-only-client-secret" };

export type Jar = Map<string, string>;
export const cookie = (jar: Jar): string => [...jar].map(([k, v]) => `${k}=${v}`).join("; ");
function absorb(res: Response, jar: Jar): void {
  for (const line of res.headers.getSetCookie()) {
    const pair = line.split(";")[0]!;
    const at = pair.indexOf("=");
    const value = pair.slice(at + 1).trim();
    if (!value || /max-age=0/i.test(line)) jar.delete(pair.slice(0, at).trim());
    else jar.set(pair.slice(0, at).trim(), value);
  }
}

export interface TestSite {
  pg: TestPostgres;
  idp: FakeOidc;
  /** Signs the made-up member in, the way a browser does. */
  signIn(): Promise<{ jar: Jar; userId: string }>;
  stop(): Promise<void>;
}

export async function startTestSite(): Promise<TestSite> {
  const pg = await startTestPostgres();
  const idp = await startFakeOidc({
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
  const auth = await import("../app/api/auth/[...all]/route");
  const start = await import("../app/signin/start/route");
  return {
    pg,
    idp,
    async signIn() {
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
    },
    async stop() {
      await idp.stop();
      await pg.stop();
    },
  };
}
