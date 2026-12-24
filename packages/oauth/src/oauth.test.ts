import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { eq } from "drizzle-orm";
import { oauthAccessToken, oauthRefreshToken, users, type Database, type OAuthClientRow } from "@wow/db";
import { startTestPostgres, type TestPostgres } from "@wow/db/testing";
import {
  authorizationServerMetadata,
  createAuthorizationTransaction,
  DEFAULT_SCOPES,
  denyConsent,
  exchangeAuthorizationCode,
  exchangeRefreshToken,
  getConsentView,
  grantConsent,
  OAuthError,
  protectedResourceMetadata,
  redirectUriMatches,
  registerClient,
  resolveAuthorizationClient,
  revoke,
  SCOPE_DESCRIPTIONS,
  validateAccessToken,
  validateAuthorizationParams,
  type AccessCheck,
} from "./index.js";
import { randomToken, s256Challenge } from "./crypto.js";

// The authorization server end to end against a real Postgres, called the way
// the web app's routes and the MCP server call it.

const ORIGIN = "https://wowforever.example.test";
const REDIRECT = "https://client.example.test/callback";
const allow: AccessCheck = async () => "ok";

async function expectOAuthError(promise: Promise<unknown>, code: string): Promise<OAuthError> {
  const error = await promise.catch((e: unknown) => e);
  expect(error).toBeInstanceOf(OAuthError);
  expect((error as OAuthError).code).toBe(code);
  return error as OAuthError;
}

let pg: TestPostgres;
let db: Database;
let userId: string;

beforeAll(async () => {
  process.env.SITE_URL = ORIGIN;
  pg = await startTestPostgres();
  db = pg.db;
  const inserted = await db.insert(users).values({ email: "oauth-user@example.test" }).returning({ id: users.id });
  userId = inserted[0]!.id;
});

afterAll(async () => {
  await pg?.stop();
});

async function newClient(): Promise<OAuthClientRow> {
  const reg = await registerClient(db, { redirect_uris: [REDIRECT], client_name: "Test Agent" });
  return (await resolveAuthorizationClient(db, reg.client_id, REDIRECT))!;
}

async function authorize(client: OAuthClientRow, scope = "read offline_access") {
  const verifier = randomToken(32);
  const validated = validateAuthorizationParams({
    responseType: "code",
    scope,
    codeChallenge: s256Challenge(verifier),
    codeChallengeMethod: "S256",
  });
  const { txnId } = await createAuthorizationTransaction(db, { client, userId, redirectUri: REDIRECT, validated });
  const { redirectUrl } = await grantConsent(db, txnId, userId);
  const code = new URL(redirectUrl).searchParams.get("code")!;
  return { code, verifier };
}

describe("metadata", () => {
  it("derives issuer and audience from SITE_URL", () => {
    expect(authorizationServerMetadata().issuer).toBe(ORIGIN);
    expect(authorizationServerMetadata().code_challenge_methods_supported).toEqual(["S256"]);
    expect(protectedResourceMetadata().resource).toBe(`${ORIGIN}/mcp`);
  });
});

describe("authorization", () => {
  it("refuses plain PKCE, unknown scopes and another resource", () => {
    expect(() =>
      validateAuthorizationParams({ responseType: "code", codeChallenge: "x", codeChallengeMethod: "plain" }),
    ).toThrow(OAuthError);
    expect(() =>
      validateAuthorizationParams({ responseType: "code", scope: "write", codeChallenge: "x", codeChallengeMethod: "S256" }),
    ).toThrow(/Unknown scope/);
    expect(() =>
      validateAuthorizationParams({
        responseType: "code",
        codeChallenge: "x",
        codeChallengeMethod: "S256",
        resource: "https://elsewhere.example.test/mcp",
      }),
    ).toThrow(/resource/);
  });

  it("grants the read scope when a client asks for none", () => {
    const v = validateAuthorizationParams({ responseType: "code", codeChallenge: "x", codeChallengeMethod: "S256" });
    expect(v.scopes).toEqual(["read"]);
  });

  it("offers each kind of writing as a scope of its own, never as a default, and names it on the consent screen", async () => {
    expect(protectedResourceMetadata().scopes_supported).toEqual(["read", "upload", "personal", "offline_access"]);
    expect(SCOPE_DESCRIPTIONS.upload).toMatch(/upload files .* in your name/i);
    expect(SCOPE_DESCRIPTIONS.personal).toBe("Change your own watchlist, professions and gear choices on this site");
    // Reading them needs no more than `read`, so its line says so.
    expect(SCOPE_DESCRIPTIONS.read).toMatch(/your own watchlist, professions/);
    // `professions` was offered for a few hours on 2026-12-22 and is no scope any more.
    expect(() => validateAuthorizationParams({ responseType: "code", scope: "read professions", codeChallenge: "x", codeChallengeMethod: "S256" })).toThrow(/Unknown scope: professions/);
    expect(DEFAULT_SCOPES).toEqual(["read"]);
  });

  it("matches loopback redirect URIs by path, and others exactly", () => {
    expect(redirectUriMatches("http://127.0.0.1:1234/cb", "http://localhost:9999/cb")).toBe(true);
    expect(redirectUriMatches("http://127.0.0.1/cb", "http://evil.example.test/cb")).toBe(false);
    expect(redirectUriMatches(REDIRECT, `${REDIRECT}/x`)).toBe(false);
  });

  it("renders consent and denies back to the client", async () => {
    const client = await newClient();
    const validated = validateAuthorizationParams({ responseType: "code", codeChallenge: "c", codeChallengeMethod: "S256" });
    const { txnId } = await createAuthorizationTransaction(db, { client, userId, redirectUri: REDIRECT, state: "s1", validated });
    expect((await getConsentView(db, txnId))?.clientName).toBe("Test Agent");
    expect(await getConsentView(db, "not-a-uuid")).toBeUndefined();
    const { redirectUrl } = await denyConsent(db, txnId, userId);
    const url = new URL(redirectUrl);
    expect(url.searchParams.get("error")).toBe("access_denied");
    expect(url.searchParams.get("state")).toBe("s1");
  });
});

describe("registration", () => {
  it("accepts https and loopback http redirects", async () => {
    await expect(registerClient(db, { redirect_uris: ["https://agent.example.test/cb"] })).resolves.toBeTruthy();
    await expect(registerClient(db, { redirect_uris: ["http://127.0.0.1:43123/callback"] })).resolves.toBeTruthy();
    await expect(registerClient(db, { redirect_uris: ["http://localhost/callback"] })).resolves.toBeTruthy();
  });

  it("refuses plain http elsewhere, fragments, and oversized or odd metadata", async () => {
    const refused = [
      { redirect_uris: ["http://agent.example.test/cb"] },
      { redirect_uris: ["https://agent.example.test/cb#frag"] },
      { redirect_uris: ["javascript:alert(1)"] },
      { redirect_uris: Array.from({ length: 11 }, (_, i) => `https://agent.example.test/${i}`) },
      { redirect_uris: [`https://agent.example.test/${"a".repeat(2001)}`] },
      { redirect_uris: [REDIRECT], client_name: "x".repeat(101) },
      { redirect_uris: [REDIRECT], grant_types: ["client_credentials"] },
      { redirect_uris: [REDIRECT], response_types: ["token"] },
      { redirect_uris: [REDIRECT], scope: "x".repeat(201) },
    ];
    for (const req of refused) {
      await expect(registerClient(db, req)).rejects.toBeInstanceOf(OAuthError);
    }
  });

  it("shows the consent screen where the code will go", async () => {
    const client = await newClient();
    const validated = validateAuthorizationParams({ responseType: "code", codeChallenge: "c", codeChallengeMethod: "S256" });
    const { txnId } = await createAuthorizationTransaction(db, { client, userId, redirectUri: REDIRECT, validated });
    expect((await getConsentView(db, txnId))?.redirectHost).toBe("client.example.test");
  });
});

describe("tokens", () => {
  it("exchanges a code once, and the access token validates for /mcp", async () => {
    const client = await newClient();
    const { code, verifier } = await authorize(client);
    const tokens = await exchangeAuthorizationCode(db, { client, code, codeVerifier: verifier, checkAccess: allow });
    expect(tokens.expires_in).toBe(300);
    expect(tokens.refresh_token).toBeTruthy();
    const valid = await validateAccessToken(db, tokens.access_token, ["read"]);
    expect(valid).toMatchObject({ ok: true, userId });
    await expectOAuthError(
      exchangeAuthorizationCode(db, { client, code, codeVerifier: verifier, checkAccess: allow }),
      "invalid_grant",
    );
  });

  it("revokes what a code issued when the code is used again", async () => {
    const client = await newClient();
    const { code, verifier } = await authorize(client);
    const tokens = await exchangeAuthorizationCode(db, { client, code, codeVerifier: verifier, checkAccess: allow });
    await expectOAuthError(
      exchangeAuthorizationCode(db, { client, code, codeVerifier: verifier, checkAccess: allow }),
      "invalid_grant",
    );
    expect(await validateAccessToken(db, tokens.access_token)).toEqual({ ok: false, error: "invalid_token" });
    await expectOAuthError(
      exchangeRefreshToken(db, { client, refreshToken: tokens.refresh_token!, checkAccess: allow }),
      "invalid_grant",
    );
  });

  it("rejects a wrong PKCE verifier", async () => {
    const client = await newClient();
    const { code } = await authorize(client);
    await expectOAuthError(
      exchangeAuthorizationCode(db, { client, code, codeVerifier: randomToken(32), checkAccess: allow }),
      "invalid_grant",
    );
  });

  it("rotates refresh tokens and kills the family on reuse", async () => {
    const client = await newClient();
    const { code, verifier } = await authorize(client);
    const first = await exchangeAuthorizationCode(db, { client, code, codeVerifier: verifier, checkAccess: allow });
    const second = await exchangeRefreshToken(db, { client, refreshToken: first.refresh_token!, checkAccess: allow });
    expect(second.refresh_token).not.toBe(first.refresh_token);
    await expectOAuthError(
      exchangeRefreshToken(db, { client, refreshToken: first.refresh_token!, checkAccess: allow }),
      "invalid_grant",
    );
    expect((await validateAccessToken(db, second.access_token)).ok).toBe(false);
  });

  it("revokes the whole family when two refreshes race with the same token", async () => {
    const client = await newClient();
    const { code, verifier } = await authorize(client);
    const first = await exchangeAuthorizationCode(db, { client, code, codeVerifier: verifier, checkAccess: allow });
    // Both calls pass the up-front checks; one wins the conditional update.
    const results = await Promise.allSettled([
      exchangeRefreshToken(db, { client, refreshToken: first.refresh_token!, checkAccess: allow }),
      exchangeRefreshToken(db, { client, refreshToken: first.refresh_token!, checkAccess: allow }),
    ]);
    const won = results.filter((r) => r.status === "fulfilled");
    const lost = results.filter((r) => r.status === "rejected");
    expect(won).toHaveLength(1);
    expect(lost).toHaveLength(1);
    expect(((lost[0] as PromiseRejectedResult).reason as OAuthError).code).toBe("invalid_grant");
    // Reuse is a theft signal: the winner's fresh tokens die with the family.
    const winner = (won[0] as PromiseFulfilledResult<{ access_token: string }>).value;
    expect(await validateAccessToken(db, winner.access_token)).toEqual({ ok: false, error: "invalid_token" });
    const family = await db.select().from(oauthRefreshToken).where(eq(oauthRefreshToken.clientId, client.clientId));
    expect(family.every((r) => r.revokedAt)).toBe(true);
  });

  it("refuses a refresh when membership has ended, and when it cannot be confirmed", async () => {
    const client = await newClient();
    const { code, verifier } = await authorize(client);
    const tokens = await exchangeAuthorizationCode(db, { client, code, codeVerifier: verifier, checkAccess: allow });

    const unavailable = await expectOAuthError(
      exchangeRefreshToken(db, { client, refreshToken: tokens.refresh_token!, checkAccess: async () => "unavailable" }),
      "temporarily_unavailable",
    );
    expect(unavailable.status).toBe(503);
    // An outage spends nothing: the same refresh token still works afterwards.
    const after = await exchangeRefreshToken(db, { client, refreshToken: tokens.refresh_token!, checkAccess: allow });

    await expectOAuthError(
      exchangeRefreshToken(db, { client, refreshToken: after.refresh_token!, checkAccess: async () => "revoked" }),
      "invalid_grant",
    );
  });

  it("refuses a code exchange when membership has ended", async () => {
    const client = await newClient();
    const { code, verifier } = await authorize(client);
    await expectOAuthError(
      exchangeAuthorizationCode(db, { client, code, codeVerifier: verifier, checkAccess: async () => "revoked" }),
      "invalid_grant",
    );
  });

  it("treats expired, revoked and unknown tokens as invalid", async () => {
    const client = await newClient();
    const { code, verifier } = await authorize(client);
    const tokens = await exchangeAuthorizationCode(db, { client, code, codeVerifier: verifier, checkAccess: allow });
    expect((await validateAccessToken(db, "nope")).ok).toBe(false);

    await revoke(db, { client, token: tokens.refresh_token! });
    expect(await validateAccessToken(db, tokens.access_token)).toEqual({ ok: false, error: "invalid_token" });
    const refresh = await db.select().from(oauthRefreshToken).where(eq(oauthRefreshToken.clientId, client.clientId));
    expect(refresh.every((r) => r.revokedAt)).toBe(true);

    const again = await authorize(client);
    const live = await exchangeAuthorizationCode(db, { client, code: again.code, codeVerifier: again.verifier, checkAccess: allow });
    await db
      .update(oauthAccessToken)
      .set({ expiresAt: new Date(Date.now() - 1000) })
      .where(eq(oauthAccessToken.clientId, client.clientId));
    expect(await validateAccessToken(db, live.access_token)).toEqual({ ok: false, error: "expired" });
  });

  it("refuses a token minted for another audience or missing a scope", async () => {
    const client = await newClient();
    const { code, verifier } = await authorize(client, "offline_access");
    const tokens = await exchangeAuthorizationCode(db, { client, code, codeVerifier: verifier, checkAccess: allow });
    expect(await validateAccessToken(db, tokens.access_token, ["read"])).toEqual({ ok: false, error: "insufficient_scope" });
    await db
      .update(oauthAccessToken)
      .set({ resource: "https://elsewhere.example.test/mcp" })
      .where(eq(oauthAccessToken.clientId, client.clientId));
    expect(await validateAccessToken(db, tokens.access_token)).toEqual({ ok: false, error: "audience_mismatch" });
  });
});
