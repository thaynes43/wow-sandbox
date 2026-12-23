import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { eq, sql } from "drizzle-orm";
import { account, session, users } from "@wow/db";
import { startTestPostgres, type TestPostgres } from "@wow/db/testing";
import { defaultPersonas, startFakeOidc, type FakeOidc } from "@wow/fake-oidc";
import { createAuthRuntime, readAuthConfig, type AuthConfig, type AuthRuntime } from "./index.js";

// Sign-in against a stand-in Authentik (tools/fake-oidc) and a real Postgres.
// What is pinned here:
//   * only a verified `groups` claim containing the configured group gets in;
//     outsiders and missing or malformed claims are refused and leave no user;
//   * a member's first sign-in creates the user;
//   * removal from the group ends existing sessions once the confirmation is
//     older than the window, and an Authentik outage refuses without revoking.

const BASE = "http://localhost:3000";
const GROUP = "wowforever-test";
const CLIENT = { clientId: "wowforever-test-client", clientSecret: "test-client-secret-not-real" };

let pg: TestPostgres;
let idp: FakeOidc;
let runtime: AuthRuntime;

function cookiesFrom(res: Response, jar: Map<string, string>): void {
  for (const line of res.headers.getSetCookie()) {
    const [pair] = line.split(";");
    const index = pair!.indexOf("=");
    const name = pair!.slice(0, index).trim();
    const value = pair!.slice(index + 1).trim();
    if (value === "" || /max-age=0/i.test(line)) jar.delete(name);
    else jar.set(name, value);
  }
}

function cookieHeader(jar: Map<string, string>): string {
  return [...jar].map(([k, v]) => `${k}=${v}`).join("; ");
}

/** Run the browser's side of the redirect flow. Returns where the site sent it last. */
async function signIn(personaId: string): Promise<{ location: string; jar: Map<string, string> }> {
  const jar = new Map<string, string>();
  const start = await (await runtime.signInAuth())!.handler(
    new Request(`${BASE}/api/auth/sign-in/social`, {
      method: "POST",
      headers: { "content-type": "application/json", origin: BASE },
      body: JSON.stringify({ provider: "authentik", callbackURL: "/", errorCallbackURL: "/signin" }),
    }),
  );
  expect(start.status).toBe(200);
  cookiesFrom(start, jar);
  const { url } = (await start.json()) as { url: string };
  const authorize = new URL(url);
  authorize.searchParams.set("persona", personaId);
  const idpRes = await fetch(authorize, { redirect: "manual" });
  expect(idpRes.status).toBe(302);
  const callback = idpRes.headers.get("location")!;
  const done = await (await runtime.signInAuth())!.handler(new Request(callback, { headers: { cookie: cookieHeader(jar) } }));
  cookiesFrom(done, jar);
  return { location: done.headers.get("location") ?? "", jar };
}

async function userCount(): Promise<number> {
  const rows = await pg.db.select({ n: sql<number>`count(*)::int` }).from(users);
  return rows[0]!.n;
}

async function ageMembership(email: string, minutes: number): Promise<void> {
  await pg.db
    .update(users)
    .set({ membershipCheckedAt: sql`now() - make_interval(mins => ${minutes})` })
    .where(eq(users.email, email));
}

beforeAll(async () => {
  pg = await startTestPostgres();
  idp = await startFakeOidc({
    client: { ...CLIENT, redirectUris: [`${BASE}/api/auth/callback/authentik`] },
    personas: defaultPersonas(GROUP),
  });
  const result = readAuthConfig({
    SITE_URL: BASE,
    AUTH_SECRET: "test-secret-that-is-at-least-thirty-two-characters",
    AUTH_ALLOWED_GROUP: GROUP,
    OIDC_ISSUER: idp.issuer,
    OIDC_CLIENT_ID: CLIENT.clientId,
    OIDC_CLIENT_SECRET: CLIENT.clientSecret,
    NODE_ENV: "test",
  });
  if (!result.ok) throw new Error(result.problems.join("; "));
  runtime = createAuthRuntime(result.config, pg.db);
});

afterAll(async () => {
  await idp?.stop();
  await pg?.stop();
});

beforeEach(async () => {
  await pg.db.execute(sql`TRUNCATE users, rate_limit CASCADE`);
  idp.setOutage(false);
  idp.setOutage(false, "userinfo");
  idp.personas.get("member")!.groups = [GROUP, "other"];
});

describe("sign-in", () => {
  it("admits a group member and creates the user on first sign-in", async () => {
    expect(await userCount()).toBe(0);
    const { location, jar } = await signIn("member");
    expect(location).toBe("/");
    expect(await userCount()).toBe(1);

    const viewer = await runtime.getViewer(new Headers({ cookie: cookieHeader(jar) }));
    expect(viewer.status).toBe("signed_in");
    if (viewer.status === "signed_in") expect(viewer.viewer.email).toBe("member@example.test");

    // The Authentik refresh token is stored, and encrypted.
    const rows = await pg.db.select({ refreshToken: account.refreshToken }).from(account);
    expect(rows[0]?.refreshToken).toBeTruthy();
    expect(rows[0]?.refreshToken).not.toMatch(/^[A-Za-z0-9_-]{32}$/);
  });

  it("signs the same member in again without a second user", async () => {
    await signIn("member");
    const again = await signIn("member");
    expect(again.location).toBe("/");
    expect(await userCount()).toBe(1);
  });

  it.each([
    ["outsider", "not_in_group"],
    ["no-groups", "groups_missing"],
    ["bad-groups", "groups_malformed"],
  ])("refuses %s with %s and creates no user", async (persona, code) => {
    const { location, jar } = await signIn(persona);
    const target = new URL(location, BASE);
    expect(target.pathname).toBe("/signin");
    expect(target.searchParams.get("error")).toBe(code);
    expect(await userCount()).toBe(0);
    const viewer = await runtime.getViewer(new Headers({ cookie: cookieHeader(jar) }));
    expect(viewer.status).toBe("signed_out");
  });

  it("refuses an existing user who has left the group", async () => {
    await signIn("member");
    idp.personas.get("member")!.groups = ["other"];
    const { location } = await signIn("member");
    expect(new URL(location, BASE).searchParams.get("error")).toBe("not_in_group");
  });

  it("refuses an ID token posted straight to the sign-in endpoint", async () => {
    const res = await (await runtime.signInAuth())!.handler(
      new Request(`${BASE}/api/auth/sign-in/social`, {
        method: "POST",
        headers: { "content-type": "application/json", origin: BASE },
        body: JSON.stringify({ provider: "authentik", idToken: { token: "x.y.z" } }),
      }),
    );
    expect(res.status).toBe(403);
  });
});

describe("removal from the group", () => {
  it("keeps a session while the last confirmation is fresh", async () => {
    const { jar } = await signIn("member");
    idp.personas.get("member")!.groups = ["other"];
    const viewer = await runtime.getViewer(new Headers({ cookie: cookieHeader(jar) }));
    expect(viewer.status).toBe("signed_in");
  });

  it("ends every session once the confirmation is older than the window", async () => {
    const first = await signIn("member");
    const second = await signIn("member");
    idp.personas.get("member")!.groups = ["other"];
    await ageMembership("member@example.test", 6);

    const viewer = await runtime.getViewer(new Headers({ cookie: cookieHeader(first.jar) }));
    expect(viewer.status).toBe("signed_out");
    expect(await pg.db.select().from(session)).toHaveLength(0);
    const other = await runtime.getViewer(new Headers({ cookie: cookieHeader(second.jar) }));
    expect(other.status).toBe("signed_out");
    const rows = await pg.db.select({ refreshToken: account.refreshToken }).from(account);
    expect(rows[0]?.refreshToken).toBeNull();
  });

  it("re-confirms a member who is still in the group and rotates the stored grant", async () => {
    const { jar } = await signIn("member");
    const before = (await pg.db.select({ t: account.refreshToken }).from(account))[0]!.t;
    await ageMembership("member@example.test", 6);
    const viewer = await runtime.getViewer(new Headers({ cookie: cookieHeader(jar) }));
    expect(viewer.status).toBe("signed_in");
    const after = (await pg.db.select({ t: account.refreshToken }).from(account))[0]!.t;
    expect(after).not.toBe(before);
    const checked = (await pg.db.select({ at: users.membershipCheckedAt }).from(users))[0]!.at!;
    expect(Date.now() - checked.getTime()).toBeLessThan(60_000);
  });

  it("signs out when Authentik refuses the refresh (user deactivated)", async () => {
    const { jar } = await signIn("member");
    idp.revokeGrants("member");
    await ageMembership("member@example.test", 6);
    const viewer = await runtime.getViewer(new Headers({ cookie: cookieHeader(jar) }));
    expect(viewer.status).toBe("signed_out");
    expect(await pg.db.select().from(session)).toHaveLength(0);
  });

  it("refuses without revoking while Authentik is down", async () => {
    const { jar } = await signIn("member");
    idp.setOutage(true);
    await ageMembership("member@example.test", 6);
    const viewer = await runtime.getViewer(new Headers({ cookie: cookieHeader(jar) }));
    expect(viewer.status).toBe("unavailable");
    expect(await pg.db.select().from(session)).toHaveLength(1);

    idp.setOutage(false);
    const recovered = await runtime.getViewer(new Headers({ cookie: cookieHeader(jar) }));
    expect(recovered.status).toBe("signed_in");
  });

  it("keeps the rotated grant when only userinfo is down, so the outage revokes nothing", async () => {
    // The token endpoint spends the old refresh token and returns a new one;
    // then userinfo fails. Losing the new token here would turn the next check
    // into invalid_grant and a revocation.
    const { jar } = await signIn("member");
    const before = (await pg.db.select({ t: account.refreshToken }).from(account))[0]!.t;
    idp.setOutage(true, "userinfo");
    await ageMembership("member@example.test", 6);
    const during = await runtime.getViewer(new Headers({ cookie: cookieHeader(jar) }));
    expect(during.status).toBe("unavailable");
    const saved = (await pg.db.select({ t: account.refreshToken }).from(account))[0]!.t;
    expect(saved).not.toBe(before);

    idp.setOutage(false, "userinfo");
    const recovered = await runtime.getViewer(new Headers({ cookie: cookieHeader(jar) }));
    expect(recovered.status).toBe("signed_in");
    expect(await pg.db.select().from(session)).toHaveLength(1);
  });
});

describe("configuration fails closed", () => {
  const good = {
    SITE_URL: "https://wowforever.example.test",
    AUTH_SECRET: "x".repeat(40),
    AUTH_ALLOWED_GROUP: "wowforever",
    OIDC_ISSUER: "https://idp.example.test/application/o/wowforever/",
    OIDC_CLIENT_ID: "wowforever",
    OIDC_CLIENT_SECRET: "not-a-real-secret",
    NODE_ENV: "production",
  };

  it("accepts a complete production configuration", () => {
    const result = readAuthConfig(good);
    expect(result.ok).toBe(true);
    if (result.ok) {
      const config: AuthConfig = result.config;
      expect(config.oidc.discoveryUrl).toBe(
        "https://idp.example.test/application/o/wowforever/.well-known/openid-configuration",
      );
    }
  });

  it("has no default group", () => {
    const { AUTH_ALLOWED_GROUP: _omit, ...rest } = good;
    const result = readAuthConfig(rest);
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.problems.join()).toMatch(/AUTH_ALLOWED_GROUP/);
    expect(readAuthConfig({ ...good, AUTH_ALLOWED_GROUP: "  " }).ok).toBe(false);
  });

  it("refuses the development issuer in production", () => {
    expect(readAuthConfig({ ...good, OIDC_ISSUER: idp.issuer }).ok).toBe(false);
    expect(readAuthConfig({ ...good, OIDC_ISSUER: "https://localhost:9400/application/o/x/" }).ok).toBe(false);
    expect(readAuthConfig({ ...good, OIDC_ISSUER: "https://127.0.0.1/application/o/x/" }).ok).toBe(false);
  });

  it("refuses a short secret", () => {
    expect(readAuthConfig({ ...good, AUTH_SECRET: "short" }).ok).toBe(false);
  });
});
