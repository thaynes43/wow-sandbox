import { eq } from "drizzle-orm";
import { oauthAccessToken, users, type Database } from "@wow/db";
import { mcpResource, resourceMatches } from "./config.js";
import { hashToken } from "./crypto.js";
import { authEvent } from "./logger.js";

// Bearer-token validation for the MCP server, which runs in another process
// and learns everything from the database: a hash lookup, then expiry,
// revocation, audience and scope. Revocation (including the revocation that
// follows removal from the group) takes effect on the next request.

export type TokenErrorCode = "invalid_token" | "expired" | "insufficient_scope" | "audience_mismatch";

export type ValidateResult =
  | { ok: true; userId: string; scopes: string[]; clientId: string; resource: string }
  | { ok: false; error: TokenErrorCode };

export async function validateAccessToken(
  db: Database,
  token: string,
  requiredScopes: string[] = [],
): Promise<ValidateResult> {
  if (!token) return { ok: false, error: "invalid_token" };
  const rows = await db
    .select({
      userId: oauthAccessToken.userId,
      clientId: oauthAccessToken.clientId,
      scopes: oauthAccessToken.scopes,
      resource: oauthAccessToken.resource,
      expiresAt: oauthAccessToken.expiresAt,
      revokedAt: oauthAccessToken.revokedAt,
    })
    .from(oauthAccessToken)
    .innerJoin(users, eq(users.id, oauthAccessToken.userId))
    .where(eq(oauthAccessToken.tokenHash, hashToken(token)))
    .limit(1);

  const rec = rows[0];
  if (!rec || rec.revokedAt) return { ok: false, error: "invalid_token" };
  if (rec.expiresAt.getTime() <= Date.now()) return { ok: false, error: "expired" };
  if (!resourceMatches(rec.resource, mcpResource())) {
    authEvent("audience_mismatch", { phase: "verify", requested: rec.resource, expected: mcpResource() });
    return { ok: false, error: "audience_mismatch" };
  }
  for (const scope of requiredScopes) {
    if (!rec.scopes.includes(scope)) {
      authEvent("token_rejected", { reason: "insufficient_scope", required: requiredScopes, granted: rec.scopes });
      return { ok: false, error: "insufficient_scope" };
    }
  }
  return { ok: true, userId: rec.userId, scopes: rec.scopes, clientId: rec.clientId, resource: rec.resource };
}
