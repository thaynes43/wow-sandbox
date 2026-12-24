import { createHash, randomBytes } from "node:crypto";
import type { Server } from "node:http";
import { users } from "@wow/db";
import { startTestPostgres, type TestPostgres } from "@wow/db/testing";
import {
  createAuthorizationTransaction,
  exchangeAuthorizationCode,
  grantConsent,
  registerClient,
  resolveAuthorizationClient,
  validateAuthorizationParams,
} from "@wow/oauth";
import { buildApp } from "../app.js";

// The real MCP endpoint over HTTP against an embedded Postgres, for tests only:
// tokens come from the real authorization server functions, and a call gives
// back the raw result, as a client gets it.

export interface RawResult {
  isError?: boolean;
  content: { type: string; text: string }[];
  structuredContent?: Record<string, unknown>;
}

export interface TestMcp {
  pg: TestPostgres;
  url: string;
  /** A token of a new person with these scopes. */
  token(scope?: string): Promise<string>;
  rpc(token: string, method: string, params?: Record<string, unknown>): Promise<{ result?: unknown; error?: { code: number; message: string } }>;
  /** tools/call, as it goes over the wire. */
  call(token: string, name: string, args?: Record<string, unknown>): Promise<RawResult>;
  stop(): Promise<void>;
}

/** With empty reference tables unless `reference` asks for the repo's files. */
export async function startTestMcp(options: { reference?: boolean } = {}): Promise<TestMcp> {
  process.env.SITE_URL = "https://wowforever.example.test";
  const pg = await startTestPostgres(options);
  const server = await new Promise<Server>((resolve) => {
    const listening: Server = buildApp(pg.db).listen(0, "127.0.0.1", () => resolve(listening));
  });
  const address = server.address();
  const url = `http://127.0.0.1:${typeof address === "object" && address ? address.port : 0}/mcp`;
  let nextId = 1;

  const token = async (scope = "read offline_access") => {
    const redirectUri = "http://127.0.0.1/callback";
    const email = `${randomBytes(6).toString("hex")}@example.test`;
    const userId = (await pg.db.insert(users).values({ email }).returning({ id: users.id }))[0]!.id;
    const registered = await registerClient(pg.db, { redirect_uris: [redirectUri], client_name: "Test Agent" });
    const client = (await resolveAuthorizationClient(pg.db, registered.client_id, redirectUri))!;
    const codeVerifier = randomBytes(32).toString("base64url");
    const validated = validateAuthorizationParams({
      responseType: "code",
      scope,
      codeChallenge: createHash("sha256").update(codeVerifier).digest("base64url"),
      codeChallengeMethod: "S256",
    });
    const { txnId } = await createAuthorizationTransaction(pg.db, { client, userId, redirectUri, validated });
    const { redirectUrl } = await grantConsent(pg.db, txnId, userId);
    const code = new URL(redirectUrl).searchParams.get("code")!;
    return (await exchangeAuthorizationCode(pg.db, { client, code, codeVerifier, checkAccess: async () => "ok" })).access_token;
  };

  const rpc: TestMcp["rpc"] = async (bearer, method, params = {}) => {
    const res = await fetch(url, {
      method: "POST",
      headers: { "content-type": "application/json", accept: "application/json, text/event-stream", authorization: `Bearer ${bearer}` },
      body: JSON.stringify({ jsonrpc: "2.0", id: nextId++, method, params }),
    });
    if (res.status !== 200) throw new Error(`${method}: HTTP ${res.status}`);
    return (await res.json()) as Awaited<ReturnType<TestMcp["rpc"]>>;
  };

  return {
    pg,
    url,
    token,
    rpc,
    call: async (bearer, name, args = {}) => {
      const { result, error } = await rpc(bearer, "tools/call", { name, arguments: args });
      if (!result) throw new Error(`${name}: ${error?.message}`);
      return result as RawResult;
    },
    stop: async () => {
      await new Promise((resolve) => server.close(resolve));
      await pg.stop();
    },
  };
}
