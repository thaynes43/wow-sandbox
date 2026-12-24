import { createHash, randomBytes } from "node:crypto";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import { exportJWK, generateKeyPair, SignJWT, type JWK } from "jose";

// A stand-in for Authentik, for tests and local development only. It speaks
// enough OpenID Connect for the site: discovery, an authorize step that picks a
// made-up persona, the code and refresh grants with PKCE, userinfo and a JWKS.
//
// It can never serve production: it refuses to start when NODE_ENV is
// "production", it only listens on loopback over plain http (which the site's
// config refuses in production), and the container image does not contain it.

export interface Persona {
  id: string;
  sub: string;
  email: string;
  name: string;
  /** Whatever the `groups` claim should be. `undefined` leaves the claim out. */
  groups?: unknown;
}

export interface FakeOidcClient {
  clientId: string;
  clientSecret: string;
  redirectUris: string[];
}

export interface FakeOidcOptions {
  port?: number;
  client: FakeOidcClient;
  personas: Persona[];
  /** Path under the origin, like Authentik's per-application issuer. */
  issuerPath?: string;
}

export interface FakeOidc {
  issuer: string;
  personas: Map<string, Persona>;
  /** Make the next refresh of every grant for this persona fail with invalid_grant. */
  revokeGrants: (personaId: string) => void;
  /** An outage: the token endpoint fails with 503, userinfo drops the connection, or discovery takes it and never answers. */
  setOutage: (down: boolean, endpoint?: "token" | "userinfo" | "discovery") => void;
  /** Settles when the next request is taken and left unanswered (a discovery outage). */
  nextUnanswered: () => Promise<void>;
  stop: () => Promise<void>;
}

/** Made-up people for tests and development. No real names or accounts. */
export function defaultPersonas(group: string): Persona[] {
  return [
    { id: "member", sub: "fake-sub-member-0001", email: "member@example.test", name: "Test Member", groups: [group, "other"] },
    { id: "newcomer", sub: "fake-sub-newcomer-0005", email: "newcomer@example.test", name: "Test Newcomer", groups: [group] },
    { id: "outsider", sub: "fake-sub-outsider-0002", email: "outsider@example.test", name: "Test Outsider", groups: ["other"] },
    { id: "no-groups", sub: "fake-sub-nogroups-0003", email: "nogroups@example.test", name: "Test No Groups" },
    { id: "bad-groups", sub: "fake-sub-badgroups-0004", email: "badgroups@example.test", name: "Test Bad Groups", groups: group },
  ];
}

interface CodeRecord {
  personaId: string;
  clientId: string;
  redirectUri: string;
  codeChallenge?: string;
  codeChallengeMethod?: string;
  nonce?: string;
  scope: string;
  expiresAt: number;
}

interface GrantRecord {
  personaId: string;
  scope: string;
  revoked: boolean;
}

function escapeHtml(value: string): string {
  return value.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
}

async function readBody(req: IncomingMessage): Promise<URLSearchParams> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of req) {
    size += (chunk as Buffer).length;
    if (size > 64 * 1024) throw new Error("body too large");
    chunks.push(chunk as Buffer);
  }
  return new URLSearchParams(Buffer.concat(chunks).toString("utf8"));
}

function json(res: ServerResponse, status: number, body: unknown): void {
  res.writeHead(status, { "content-type": "application/json", "cache-control": "no-store" });
  res.end(JSON.stringify(body));
}

export async function startFakeOidc(options: FakeOidcOptions): Promise<FakeOidc> {
  if (process.env.NODE_ENV === "production") {
    throw new Error("fake-oidc is for tests and development only and refuses to run in production");
  }

  const { privateKey, publicKey } = await generateKeyPair("RS256", { extractable: true });
  const jwk: JWK = { ...(await exportJWK(publicKey)), kid: "fake-oidc-key", alg: "RS256", use: "sig" };
  const personas = new Map(options.personas.map((p) => [p.id, p]));
  const codes = new Map<string, CodeRecord>();
  const accessTokens = new Map<string, { personaId: string; expiresAt: number }>();
  const refreshTokens = new Map<string, GrantRecord>();
  const outage = { token: false, userinfo: false, discovery: false };
  const unanswered: (() => void)[] = [];
  const issuerPath = options.issuerPath ?? "/application/o/wowforever/";
  let issuer = "";

  function claimsFor(persona: Persona): Record<string, unknown> {
    const claims: Record<string, unknown> = {
      sub: persona.sub,
      email: persona.email,
      email_verified: false,
      name: persona.name,
      preferred_username: persona.id,
    };
    if (persona.groups !== undefined) claims.groups = persona.groups;
    return claims;
  }

  async function issueTokens(personaId: string, scope: string, nonce?: string) {
    const persona = personas.get(personaId);
    if (!persona) throw new Error("unknown persona");
    const accessToken = randomBytes(24).toString("base64url");
    accessTokens.set(accessToken, { personaId, expiresAt: Date.now() + 5 * 60 * 1000 });
    const idToken = await new SignJWT({ ...claimsFor(persona), ...(nonce ? { nonce } : {}) })
      .setProtectedHeader({ alg: "RS256", kid: jwk.kid! })
      .setIssuer(issuer)
      .setAudience(options.client.clientId)
      .setIssuedAt()
      .setExpirationTime("5m")
      .sign(privateKey);
    const body: Record<string, unknown> = {
      access_token: accessToken,
      token_type: "Bearer",
      expires_in: 300,
      id_token: idToken,
      scope,
    };
    if (scope.split(" ").includes("offline_access")) {
      const refreshToken = randomBytes(24).toString("base64url");
      refreshTokens.set(refreshToken, { personaId, scope, revoked: false });
      body.refresh_token = refreshToken;
    }
    return body;
  }

  function clientFromRequest(req: IncomingMessage, form: URLSearchParams): boolean {
    let id = form.get("client_id") ?? "";
    let secret = form.get("client_secret") ?? "";
    const header = req.headers.authorization;
    if (header?.startsWith("Basic ")) {
      const decoded = Buffer.from(header.slice(6), "base64").toString("utf8");
      const index = decoded.indexOf(":");
      id = decodeURIComponent(decoded.slice(0, index));
      secret = decodeURIComponent(decoded.slice(index + 1));
    }
    return id === options.client.clientId && secret === options.client.clientSecret;
  }

  const server: Server = createServer((req, res) => {
    void (async () => {
      const url = new URL(req.url ?? "/", issuer);
      const path = url.pathname;

      if (path === `${issuerPath}.well-known/openid-configuration`) {
        if (outage.discovery) {
          for (const taken of unanswered.splice(0)) taken();
          return;
        }
        const origin = new URL(issuer).origin;
        json(res, 200, {
          issuer,
          authorization_endpoint: `${origin}/application/o/authorize/`,
          token_endpoint: `${origin}/application/o/token/`,
          userinfo_endpoint: `${origin}/application/o/userinfo/`,
          jwks_uri: `${issuer}jwks/`,
          response_types_supported: ["code"],
          grant_types_supported: ["authorization_code", "refresh_token"],
          id_token_signing_alg_values_supported: ["RS256"],
          scopes_supported: ["openid", "profile", "email", "offline_access"],
          code_challenge_methods_supported: ["S256"],
          token_endpoint_auth_methods_supported: ["client_secret_basic", "client_secret_post"],
        });
        return;
      }

      if (path === `${issuerPath}jwks/`) {
        json(res, 200, { keys: [jwk] });
        return;
      }

      if (path === "/application/o/authorize/") {
        const params = url.searchParams;
        const clientId = params.get("client_id") ?? "";
        const redirectUri = params.get("redirect_uri") ?? "";
        if (clientId !== options.client.clientId || !options.client.redirectUris.includes(redirectUri)) {
          res.writeHead(400, { "content-type": "text/plain" }).end("unknown client or redirect_uri");
          return;
        }
        const personaId = params.get("persona");
        if (!personaId) {
          // Development: pick a made-up person.
          const links = [...personas.values()]
            .map((p) => {
              const next = new URL(url);
              next.searchParams.set("persona", p.id);
              const groups = p.groups === undefined ? "no groups claim" : JSON.stringify(p.groups);
              return `<li><a href="${escapeHtml(next.pathname + next.search)}">${escapeHtml(p.name)}</a> <code>${escapeHtml(groups)}</code></li>`;
            })
            .join("");
          res.writeHead(200, { "content-type": "text/html; charset=utf-8" });
          res.end(
            `<!doctype html><meta name="viewport" content="width=device-width"><title>Fake sign-in</title>` +
              `<body style="font-family:system-ui;max-width:32rem;margin:3rem auto;padding:0 1rem">` +
              `<h1>Fake sign-in (development only)</h1><p>Choose a made-up person.</p><ul>${links}</ul></body>`,
          );
          return;
        }
        if (!personas.has(personaId)) {
          res.writeHead(400, { "content-type": "text/plain" }).end("unknown persona");
          return;
        }
        const code = randomBytes(24).toString("base64url");
        codes.set(code, {
          personaId,
          clientId,
          redirectUri,
          codeChallenge: params.get("code_challenge") ?? undefined,
          codeChallengeMethod: params.get("code_challenge_method") ?? undefined,
          nonce: params.get("nonce") ?? undefined,
          scope: params.get("scope") ?? "openid",
          expiresAt: Date.now() + 60_000,
        });
        const back = new URL(redirectUri);
        back.searchParams.set("code", code);
        const state = params.get("state");
        if (state) back.searchParams.set("state", state);
        back.searchParams.set("iss", issuer);
        res.writeHead(302, { location: back.href }).end();
        return;
      }

      if (path === "/application/o/token/" && req.method === "POST") {
        if (outage.token) {
          json(res, 503, { error: "temporarily_unavailable" });
          return;
        }
        const form = await readBody(req);
        if (!clientFromRequest(req, form)) {
          json(res, 401, { error: "invalid_client" });
          return;
        }
        const grantType = form.get("grant_type");
        if (grantType === "authorization_code") {
          const record = codes.get(form.get("code") ?? "");
          codes.delete(form.get("code") ?? "");
          if (!record || record.expiresAt < Date.now() || record.redirectUri !== form.get("redirect_uri")) {
            json(res, 400, { error: "invalid_grant" });
            return;
          }
          if (record.codeChallenge) {
            const verifier = form.get("code_verifier") ?? "";
            const challenge = createHash("sha256").update(verifier).digest("base64url");
            if (record.codeChallengeMethod !== "S256" || challenge !== record.codeChallenge) {
              json(res, 400, { error: "invalid_grant", error_description: "PKCE" });
              return;
            }
          }
          json(res, 200, await issueTokens(record.personaId, record.scope, record.nonce));
          return;
        }
        if (grantType === "refresh_token") {
          const presented = form.get("refresh_token") ?? "";
          const grant = refreshTokens.get(presented);
          if (!grant || grant.revoked) {
            json(res, 400, { error: "invalid_grant" });
            return;
          }
          // Rotate, as Authentik does.
          refreshTokens.delete(presented);
          json(res, 200, await issueTokens(grant.personaId, grant.scope));
          return;
        }
        json(res, 400, { error: "unsupported_grant_type" });
        return;
      }

      if (path === "/application/o/userinfo/") {
        if (outage.userinfo) {
          // A network failure, not an HTTP error: the caller's fetch throws.
          req.socket.destroy();
          return;
        }
        const token = /^Bearer (.+)$/.exec(req.headers.authorization ?? "")?.[1] ?? "";
        const record = accessTokens.get(token);
        const persona = record && record.expiresAt > Date.now() ? personas.get(record.personaId) : undefined;
        if (!persona) {
          json(res, 401, { error: "invalid_token" });
          return;
        }
        json(res, 200, claimsFor(persona));
        return;
      }

      res.writeHead(404, { "content-type": "text/plain" }).end("not found");
    })().catch((error: unknown) => {
      if (!res.headersSent) json(res, 500, { error: "server_error", error_description: String(error) });
    });
  });

  await new Promise<void>((resolve) => server.listen(options.port ?? 0, "127.0.0.1", resolve));
  const address = server.address();
  const port = typeof address === "object" && address ? address.port : 0;
  issuer = `http://127.0.0.1:${port}${issuerPath}`;

  return {
    issuer,
    personas,
    revokeGrants: (personaId) => {
      for (const grant of refreshTokens.values()) if (grant.personaId === personaId) grant.revoked = true;
    },
    setOutage: (down, endpoint = "token") => {
      outage[endpoint] = down;
    },
    nextUnanswered: () => new Promise<void>((resolve) => unanswered.push(resolve)),
    stop: () =>
      new Promise<void>((resolve) => {
        server.closeAllConnections();
        server.close(() => resolve());
      }),
  };
}
