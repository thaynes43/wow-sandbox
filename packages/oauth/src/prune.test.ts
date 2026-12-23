import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { sql } from "drizzle-orm";
import { startTestPostgres, type TestPostgres } from "@wow/db/testing";
import {
  authenticateClient,
  createAuthorizationTransaction,
  exchangeAuthorizationCode,
  exchangeRefreshToken,
  grantConsent,
  pruneSignIns,
  registerClient,
  validateAccessToken,
  validateAuthorizationParams,
  type TokenResponse,
} from "./index.js";
import { randomToken, s256Challenge } from "./crypto.js";

// What the purge removes, and above all what it leaves alone. Time passes by
// moving every date in the tables back.

const REDIRECT = "https://client.example.test/callback";
const NOTHING = { clients: 0, authorizations: 0, codes: 0, refreshTokens: 0, accessTokens: 0, sessions: 0 };
const allow = async () => "ok" as const;

let pg: TestPostgres;
let userId: string;

const register = async () => authenticateClient(pg.db, { clientId: (await registerClient(pg.db, { redirect_uris: [REDIRECT] })).client_id });
type Client = Awaited<ReturnType<typeof register>>;

async function begin(client: Client): Promise<{ txnId: string; verifier: string }> {
  const verifier = randomToken(32);
  const validated = validateAuthorizationParams({ responseType: "code", scope: "read offline_access", codeChallenge: s256Challenge(verifier), codeChallengeMethod: "S256" });
  return { verifier, ...(await createAuthorizationTransaction(pg.db, { client, userId, redirectUri: REDIRECT, validated })) };
}
async function connect(client: Client): Promise<TokenResponse> {
  const { txnId, verifier } = await begin(client);
  const code = new URL((await grantConsent(pg.db, txnId, userId)).redirectUrl).searchParams.get("code")!;
  return exchangeAuthorizationCode(pg.db, { client, code, codeVerifier: verifier, checkAccess: allow });
}
const refresh = (client: Client, tokens: TokenResponse) => exchangeRefreshToken(pg.db, { client, refreshToken: tokens.refresh_token!, checkAccess: allow });

async function pass(time: string): Promise<void> {
  const columns = {
    oauth_client: ["created_at", "last_used_at"],
    oauth_authorization: ["expires_at"],
    oauth_authorization_code: ["expires_at"],
    oauth_access_token: ["expires_at", "revoked_at"],
    oauth_refresh_token: ["expires_at", "revoked_at", "rotated_at"],
    session: ["expires_at"],
  };
  for (const [table, names] of Object.entries(columns)) {
    await pg.db.execute(sql.raw(`UPDATE ${table} SET ${names.map((n) => `${n} = ${n} - interval '${time}'`).join(", ")}`));
  }
}
const left = async (table: string) => Number((await pg.db.execute(sql`SELECT count(*) AS n FROM ${sql.raw(table)}`)).rows[0]!.n);

beforeAll(async () => {
  process.env.SITE_URL = "https://wowforever.example.test";
  pg = await startTestPostgres();
});
afterAll(() => pg?.stop());
beforeEach(async () => {
  await pg.db.execute(sql`TRUNCATE users, oauth_client CASCADE`);
  userId = String((await pg.db.execute(sql`INSERT INTO users (email) VALUES ('made-up@example.test') RETURNING id`)).rows[0]!.id);
});

describe("agent registrations", () => {
  it("go after 90 days without a token, whether they ever had one or not", async () => {
    const [, used] = [await register(), await register()];
    await connect(used);
    await pass("60 days");
    expect((await pruneSignIns(pg.db)).clients).toBe(0);
    await connect(used);
    await pass("31 days"); // the first one is 91 days old now, the other was used 31 days ago
    expect((await pruneSignIns(pg.db)).clients).toBe(1);
    expect(await authenticateClient(pg.db, { clientId: used.clientId })).toBeTruthy();
    await pass("60 days");
    expect((await pruneSignIns(pg.db)).clients).toBe(1);
    expect(await left("oauth_client")).toBe(0);
  });

  it("stay while they hold a live token, a code or a pending consent, however old they look", async () => {
    const [tokens, consent] = [await register(), await register()];
    const held = await connect(tokens);
    const { txnId } = await begin(consent);
    await pg.db.execute(sql`UPDATE oauth_client SET created_at = now() - interval '5 years', last_used_at = NULL`);
    expect(await pruneSignIns(pg.db)).toEqual(NOTHING);
    expect(await validateAccessToken(pg.db, held.access_token)).toMatchObject({ ok: true });
    await refresh(tokens, held);
    await grantConsent(pg.db, txnId, userId);
    await pg.db.execute(sql`UPDATE oauth_client SET created_at = now() - interval '5 years', last_used_at = NULL`);
    expect(await pruneSignIns(pg.db)).toEqual(NOTHING);
  });

  it("stay when a token is issued while the purge waits", async () => {
    const client = await register();
    await pass("91 days");
    let purge: Promise<unknown> | undefined;
    await pg.db.transaction(async (tx) => {
      await tx.execute(sql`UPDATE oauth_client SET last_used_at = now() WHERE client_id = ${client.clientId}`);
      await tx.execute(sql`INSERT INTO oauth_access_token (token_hash, family_id, client_id, user_id, scopes, resource, expires_at)
        VALUES ('made-up', ${randomUUID()}, ${client.clientId}, ${userId}, '[]', 'x', now() + interval '5 minutes')`);
      purge = pruneSignIns(pg.db);
      await new Promise((resolve) => setTimeout(resolve, 300));
    });
    expect(await purge).toEqual(NOTHING);
    expect(await left("oauth_access_token")).toBe(1);
  });
});

describe("tokens", () => {
  it("keep an agent connected through every purge, and their used ones still tell of a theft", async () => {
    const client = await register();
    const first = await connect(client);
    let latest = first;
    for (let day = 0; day < 20; day++) {
      await pass("1 day");
      latest = await refresh(client, latest);
      await pruneSignIns(pg.db);
    }
    expect(await left("oauth_access_token")).toBeLessThanOrEqual(2);
    expect(await validateAccessToken(pg.db, latest.access_token)).toMatchObject({ ok: true });
    // Someone comes with the very first one, 20 days on: all of it ends.
    await expect(refresh(client, first)).rejects.toThrow(/already used/);
    expect(await validateAccessToken(pg.db, latest.access_token)).toEqual({ ok: false, error: "invalid_token" });
    await expect(refresh(client, latest)).rejects.toThrow(/already used/);
  });

  it("go a day after they expired or were revoked, and so do codes, consents and sessions", async () => {
    const client = await register();
    await connect(client);
    await begin(client);
    await pg.db.execute(sql`INSERT INTO session (token, expires_at, user_id) VALUES ('ended', now(), ${userId}), ('live', now() + interval '7 days', ${userId})`);
    await pass("23 hours");
    expect(await pruneSignIns(pg.db)).toEqual(NOTHING);
    await pass("2 hours");
    expect(await pruneSignIns(pg.db)).toEqual({ ...NOTHING, authorizations: 1, codes: 1, accessTokens: 1, sessions: 1 });
    expect([await left("session"), await left("oauth_refresh_token")]).toEqual([1, 1]);
    await pg.db.execute(sql`UPDATE oauth_refresh_token SET revoked_at = now()`);
    expect(await pruneSignIns(pg.db)).toEqual(NOTHING);
    await pass("25 hours");
    expect(await pruneSignIns(pg.db)).toEqual({ ...NOTHING, refreshTokens: 1 });
    expect(await left("oauth_client")).toBe(1);
  });
});
