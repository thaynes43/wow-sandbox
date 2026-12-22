import { createHash, randomBytes } from "node:crypto";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { eq, sql } from "drizzle-orm";
import { saveWatch } from "@wow/auctions";
import { parseItem, storeItems } from "@wow/auctions/feed";
import { itemRecord } from "@wow/auctions/testing";
import { writeListings } from "@wow/auctions/testing/market";
import { users } from "@wow/db";
import { startTestPostgres, type TestPostgres } from "@wow/db/testing";
import { defaultPersonas, startFakeOidc, type FakeOidc } from "@wow/fake-oidc";

// The access rule end to end through the web app's own route handlers, with a
// stand-in Authentik and a real Postgres:
//   * someone outside the group is refused on the web path (sign-in) and on the
//     MCP path (/oauth/authorize sends them to that same sign-in);
//   * a member can connect an agent;
//   * removal from the group ends the web session and the agent's access at the
//     next check, and an Authentik outage refuses without revoking.

const BASE = "http://localhost:3000";
const GROUP = "wowforever-test";
const CLIENT = { clientId: "wowforever-test", clientSecret: "test-only-client-secret" };
const AGENT_REDIRECT = "http://127.0.0.1:53682/callback";

let pg: TestPostgres;
let idp: FakeOidc;
let routes: {
  auth: typeof import("./api/auth/[...all]/route");
  start: typeof import("./signin/start/route");
  register: typeof import("./oauth/register/route");
  authorize: typeof import("./oauth/authorize/route");
  token: typeof import("./oauth/token/route");
  details: typeof import("./auctions/items/[id]/details/route");
  watchCount: typeof import("./auctions/watchlist/count/route");
};
let oauth: typeof import("@wow/oauth");

type Jar = Map<string, string>;

function absorb(res: Response, jar: Jar): void {
  for (const line of res.headers.getSetCookie()) {
    const [pair] = line.split(";");
    const index = pair!.indexOf("=");
    const name = pair!.slice(0, index).trim();
    const value = pair!.slice(index + 1).trim();
    if (!value || /max-age=0/i.test(line)) jar.delete(name);
    else jar.set(name, value);
  }
}

const cookie = (jar: Jar): string => [...jar].map(([k, v]) => `${k}=${v}`).join("; ");

/** Press "Sign in with Authentik", pick a persona at the IdP, follow the callback. */
async function signIn(persona: string, next = "/auctions"): Promise<{ jar: Jar; location: string }> {
  const jar: Jar = new Map();
  const form = new URLSearchParams({ next });
  const start = await routes.start.POST(
    new Request(`${BASE}/signin/start`, {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded", origin: BASE },
      body: form,
    }),
  );
  expect(start.status).toBe(303);
  absorb(start, jar);
  const authorize = new URL(start.headers.get("location")!);
  authorize.searchParams.set("persona", persona);
  const atIdp = await fetch(authorize, { redirect: "manual" });
  const callback = await routes.auth.GET(new Request(atIdp.headers.get("location")!, { headers: { cookie: cookie(jar) } }));
  absorb(callback, jar);
  return { jar, location: callback.headers.get("location") ?? "" };
}

async function registerAgent(): Promise<string> {
  const res = await routes.register.POST(
    new Request(`${BASE}/oauth/register`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ redirect_uris: [AGENT_REDIRECT], client_name: "Test Agent", token_endpoint_auth_method: "none" }),
    }),
  );
  expect(res.status).toBe(201);
  return ((await res.json()) as { client_id: string }).client_id;
}

function pkce() {
  const verifier = randomBytes(32).toString("base64url");
  return { verifier, challenge: createHash("sha256").update(verifier).digest("base64url") };
}

function authorizeUrl(clientId: string, challenge: string): string {
  const q = new URLSearchParams({
    response_type: "code",
    client_id: clientId,
    redirect_uri: AGENT_REDIRECT,
    scope: "read offline_access",
    code_challenge: challenge,
    code_challenge_method: "S256",
    state: "s",
    resource: `${BASE}/mcp`,
  });
  return `${BASE}/oauth/authorize?${q}`;
}

async function tokenRequest(body: Record<string, string>): Promise<Response> {
  return routes.token.POST(
    new Request(`${BASE}/oauth/token`, {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams(body),
    }),
  );
}

/** A member connects an agent: authorize, consent, exchange. */
async function connectAgent(jar: Jar) {
  const clientId = await registerAgent();
  const { verifier, challenge } = pkce();
  const res = await routes.authorize.GET(new Request(authorizeUrl(clientId, challenge), { headers: { cookie: cookie(jar) } }));
  expect(res.status).toBe(302);
  const consent = new URL(res.headers.get("location")!);
  expect(consent.pathname).toBe("/oauth/consent");
  const txn = consent.searchParams.get("txn")!;
  const userId = (await oauth.getConsentView(pg.db, txn))!.userId;
  // What the consent page's Allow button does (a server action).
  const { redirectUrl } = await oauth.grantConsent(pg.db, txn, userId);
  const code = new URL(redirectUrl).searchParams.get("code")!;
  const exchanged = await tokenRequest({
    grant_type: "authorization_code",
    code,
    client_id: clientId,
    code_verifier: verifier,
    redirect_uri: AGENT_REDIRECT,
  });
  expect(exchanged.status).toBe(200);
  const tokens = (await exchanged.json()) as { access_token: string; refresh_token: string };
  return { clientId, tokens };
}

async function ageMembership(minutes: number): Promise<void> {
  await pg.db
    .update(users)
    .set({ membershipCheckedAt: sql`now() - make_interval(mins => ${minutes})` })
    .where(eq(users.email, "member@example.test"));
}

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
  routes = {
    auth: await import("./api/auth/[...all]/route"),
    start: await import("./signin/start/route"),
    register: await import("./oauth/register/route"),
    authorize: await import("./oauth/authorize/route"),
    token: await import("./oauth/token/route"),
    details: await import("./auctions/items/[id]/details/route"),
    watchCount: await import("./auctions/watchlist/count/route"),
  };
  oauth = await import("@wow/oauth");
});

afterAll(async () => {
  await idp?.stop();
  await pg?.stop();
});

beforeEach(async () => {
  await pg.db.execute(sql`TRUNCATE users, rate_limit, oauth_client CASCADE`);
  idp.setOutage(false);
  idp.personas.get("member")!.groups = [GROUP];
});

describe("someone outside the group", () => {
  it("is refused at sign-in and no user is created", async () => {
    const { location, jar } = await signIn("outsider");
    const target = new URL(location, BASE);
    expect(target.pathname).toBe("/signin");
    expect(target.searchParams.get("error")).toBe("not_in_group");
    expect(target.searchParams.get("next")).toBe("/auctions");
    expect([...jar.keys()].some((name) => name.includes("session_token"))).toBe(false);
    expect(await pg.db.select().from(users)).toHaveLength(0);
  });

  it("cannot connect an agent: /oauth/authorize sends them to the same sign-in", async () => {
    const clientId = await registerAgent();
    const { challenge } = pkce();
    const { jar } = await signIn("outsider");
    const res = await routes.authorize.GET(new Request(authorizeUrl(clientId, challenge), { headers: { cookie: cookie(jar) } }));
    expect(res.status).toBe(302);
    const target = new URL(res.headers.get("location")!);
    expect(target.pathname).toBe("/signin");
    expect(target.searchParams.get("next")).toMatch(/^\/oauth\/authorize\?/);
  });

  it("is refused when the groups claim is missing or malformed", async () => {
    for (const [persona, code] of [
      ["no-groups", "groups_missing"],
      ["bad-groups", "groups_malformed"],
    ]) {
      const { location } = await signIn(persona!);
      expect(new URL(location, BASE).searchParams.get("error")).toBe(code);
    }
    expect(await pg.db.select().from(users)).toHaveLength(0);
  });
});

describe("an item's details", () => {
  const ask = (id: string, jar: Jar = new Map()) =>
    routes.details.GET(new Request(`${BASE}/auctions/items/${id}/details`, { headers: { cookie: cookie(jar) } }), { params: Promise.resolve({ id }) });

  it("go to a signed-in member only", async () => {
    await storeItems(pg.db, [parseItem(900001, itemRecord({ id: 900001, name: "Made-up Boots", slot: ["FEET", "Feet"] })), parseItem(900002, null)]);
    const signedOut = await ask("900001");
    expect(signedOut.status).toBe(401);
    expect(await signedOut.text()).not.toContain("Made-up");
    expect((await ask("900001", (await signIn("outsider")).jar)).status).toBe(401);

    const { jar } = await signIn("member");
    const found = await ask("900001", jar);
    expect(found.status).toBe(200);
    expect(found.headers.get("cache-control")).toBe("private, no-store");
    expect(await found.json()).toEqual({ status: "found", details: { id: 900001, name: "Made-up Boots", quality: 1, slot: "Feet", type: "Junk" } });
    expect(await (await ask("900002", jar)).json()).toEqual({ status: "no_record", known: null });
    expect(await (await ask("900003", jar)).json()).toEqual({ status: "not_yet", known: null });
    for (const bad of ["0", "-1", "1e3", "x", "12345678901"]) expect((await ask(bad, jar)).status, bad).toBe(400);
  });
});

describe("the watchlist's count", () => {
  it("is the signed-in member's own, and nobody else's", async () => {
    const ask = (jar: Jar = new Map()) => routes.watchCount.GET(new Request(`${BASE}/auctions/watchlist/count`, { headers: { cookie: cookie(jar) } }));
    expect((await ask()).status).toBe(401);
    expect((await ask((await signIn("outsider")).jar)).status).toBe(401);

    const { jar } = await signIn("member");
    const [member] = await pg.db.select({ id: users.id }).from(users);
    const [other] = await pg.db.insert(users).values({ email: "someone-else@example.test" }).returning({ id: users.id });
    const { marketId } = await writeListings(pg.db, { at: new Date(Date.now() - 60_000), listings: [[900001, [500]]] });
    await saveWatch(pg.db, { userId: other!.id, marketId, itemId: 900001, suffixId: null, target: 500 });
    const empty = await ask(jar);
    expect(empty.headers.get("cache-control")).toBe("private, no-store");
    expect(await empty.json()).toEqual({ inUse: false, count: 0, fresh: 0 });
    await saveWatch(pg.db, { userId: member!.id, marketId, itemId: 900001, suffixId: null, target: 500 });
    expect(await (await ask(jar)).json()).toEqual({ inUse: true, count: 1, fresh: 1 });
  });
});

describe("the OAuth endpoints", () => {
  it("never redirect a signed-out visitor to a registered client, even on a bad request", async () => {
    const clientId = await registerAgent();
    // No response_type: invalid, but the visitor is not signed in.
    const res = await routes.authorize.GET(
      new Request(`${BASE}/oauth/authorize?client_id=${clientId}&redirect_uri=${encodeURIComponent(AGENT_REDIRECT)}`),
    );
    expect(res.status).toBe(302);
    expect(new URL(res.headers.get("location")!).origin).toBe(BASE);
    expect(new URL(res.headers.get("location")!).pathname).toBe("/signin");
  });

  it("refuse an oversized registration body", async () => {
    const res = await routes.register.POST(
      new Request(`${BASE}/oauth/register`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ redirect_uris: [AGENT_REDIRECT], client_name: "x".repeat(20_000) }),
      }),
    );
    expect(res.status).toBe(413);
  });

  it("answer a malformed Basic header with 401, not 500", async () => {
    const res = await routes.token.POST(
      new Request(`${BASE}/oauth/token`, {
        method: "POST",
        headers: {
          "content-type": "application/x-www-form-urlencoded",
          authorization: `Basic ${Buffer.from("%E0%A4%A:secret").toString("base64")}`,
        },
        body: new URLSearchParams({ grant_type: "refresh_token", refresh_token: "x" }),
      }),
    );
    expect(res.status).toBe(401);
    expect(((await res.json()) as { error: string }).error).toBe("invalid_client");
  });
});

describe("a member", () => {
  it("signs in, connects an agent, and the agent's token is valid for /mcp", async () => {
    const { location, jar } = await signIn("member");
    expect(location).toBe("/auctions");
    const { tokens } = await connectAgent(jar);
    expect((await oauth.validateAccessToken(pg.db, tokens.access_token, ["read"])).ok).toBe(true);
  });

  it("loses the agent's access when removed from the group", async () => {
    const { jar } = await signIn("member");
    const { clientId, tokens } = await connectAgent(jar);

    idp.personas.get("member")!.groups = ["other"];
    await ageMembership(6);

    const refresh = await tokenRequest({ grant_type: "refresh_token", refresh_token: tokens.refresh_token, client_id: clientId });
    expect(refresh.status).toBe(400);
    expect(((await refresh.json()) as { error: string }).error).toBe("invalid_grant");
    // The live access token dies with it: the MCP server's check now fails.
    expect(await oauth.validateAccessToken(pg.db, tokens.access_token)).toEqual({ ok: false, error: "invalid_token" });
    // And the web session is gone: authorizing again means signing in again.
    const { challenge } = pkce();
    const again = await routes.authorize.GET(new Request(authorizeUrl(clientId, challenge), { headers: { cookie: cookie(jar) } }));
    expect(new URL(again.headers.get("location")!).pathname).toBe("/signin");
  });

  it("keeps the agent's refresh token through an Authentik outage", async () => {
    const { jar } = await signIn("member");
    const { clientId, tokens } = await connectAgent(jar);
    idp.setOutage(true);
    await ageMembership(6);

    const during = await tokenRequest({ grant_type: "refresh_token", refresh_token: tokens.refresh_token, client_id: clientId });
    expect(during.status).toBe(503);
    expect(((await during.json()) as { error: string }).error).toBe("temporarily_unavailable");

    idp.setOutage(false);
    const after = await tokenRequest({ grant_type: "refresh_token", refresh_token: tokens.refresh_token, client_id: clientId });
    expect(after.status).toBe(200);
  });
});
