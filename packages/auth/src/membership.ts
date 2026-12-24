import { symmetricDecrypt, symmetricEncrypt } from "better-auth/crypto";
import { and, eq, isNull, sql } from "drizzle-orm";
import { account, oauthAccessToken, oauthRefreshToken, session, users, type Database } from "@wow/db";
import { readAddresses, UPSTREAM_TIMEOUT_MS, type Addresses } from "./addresses.js";
import { AUTHENTIK_PROVIDER_ID, type AuthConfig } from "./config.js";
import { checkGroups } from "./groups.js";
import { authLog } from "./log.js";

// How removal from the group takes effect (ADR-002).
//
// Authentik does not tell the site when someone leaves the group, so the site
// asks. A user's membership is trusted for MEMBERSHIP_MAX_AGE_MS after Authentik
// last confirmed it. After that, the next web request or MCP token refresh uses
// the stored Authentik refresh token to get fresh claims and checks the groups
// claim again. If Authentik refuses the refresh or the group is gone, every web
// session, every MCP token and every PC key the user holds is revoked at once.
// If Authentik cannot be reached, the request is refused but nothing is revoked.
//
// Worst case after removal: a web session lasts at most MEMBERSHIP_MAX_AGE_MS
// more; an MCP client keeps working until its access token expires
// (ACCESS_TOKEN_TTL_SECONDS in @wow/oauth, five minutes) plus at most one more
// such token minted from a still-fresh check: ten minutes in all.

export const MEMBERSHIP_MAX_AGE_MS = 5 * 60 * 1000;

export type MembershipResult = "ok" | "revoked" | "unavailable";

export interface MembershipDeps {
  db: Database;
  config: AuthConfig;
  /** The key Better Auth encrypts OAuth tokens with: `(await auth.$context).secretConfig`. */
  secretKey: () => Promise<Parameters<typeof symmetricDecrypt>[0]["key"]>;
  fetch?: typeof fetch;
}

/** Revoke everything a user holds: web sessions, MCP tokens, the keys of their PCs (ADR-016), the stored Authentik tokens. */
export async function revokeUserAccess(db: Database, userId: string, reason: string): Promise<void> {
  const now = new Date();
  await db.transaction(async (tx) => {
    await tx.delete(session).where(eq(session.userId, userId));
    await tx
      .update(oauthRefreshToken)
      .set({ revokedAt: now })
      .where(and(eq(oauthRefreshToken.userId, userId), isNull(oauthRefreshToken.revokedAt)));
    await tx
      .update(oauthAccessToken)
      .set({ revokedAt: now })
      .where(and(eq(oauthAccessToken.userId, userId), isNull(oauthAccessToken.revokedAt)));
    await tx.execute(sql`DELETE FROM upload_pcs WHERE user_id = ${userId}`);
    await tx
      .update(account)
      .set({ accessToken: null, refreshToken: null, idToken: null, updatedAt: now })
      .where(eq(account.userId, userId));
    await tx.update(users).set({ membershipCheckedAt: null }).where(eq(users.id, userId));
  });
  authLog("access_revoked", { userId, reason });
}

export function createMembershipChecker(deps: MembershipDeps) {
  const doFetch = deps.fetch ?? fetch;
  let discovery: Promise<Addresses> | undefined;

  async function getDiscovery(): Promise<Addresses> {
    discovery ??= readAddresses(deps.config, doFetch);
    try {
      return await discovery;
    } catch (error) {
      discovery = undefined;
      throw error;
    }
  }

  function isFresh(checkedAt: Date | null | undefined, maxAgeMs: number): boolean {
    return !!checkedAt && Date.now() - checkedAt.getTime() < maxAgeMs;
  }

  const running = new Map<string, Promise<MembershipResult>>();

  /**
   * Is this user still in the group? Answers from the last confirmation while it
   * is fresh; otherwise asks Authentik. Revokes everything on a definite no.
   *
   * Requests for the same user at the same moment share one check. Each check
   * holds a database connection while it asks, so one page's requests could
   * otherwise use up all of them while Authentik is slow.
   */
  function ensureMembership(userId: string, options: { maxAgeMs?: number } = {}): Promise<MembershipResult> {
    const maxAgeMs = options.maxAgeMs ?? MEMBERSHIP_MAX_AGE_MS;
    const key = `${userId} ${maxAgeMs}`;
    let check = running.get(key);
    if (!check) {
      check = checkMembership(userId, maxAgeMs).finally(() => running.delete(key));
      running.set(key, check);
    }
    return check;
  }

  async function checkMembership(userId: string, maxAgeMs: number): Promise<MembershipResult> {
    const first = await deps.db
      .select({ checkedAt: users.membershipCheckedAt })
      .from(users)
      .where(eq(users.id, userId))
      .limit(1);
    if (first.length === 0) return "revoked";
    if (isFresh(first[0]!.checkedAt, maxAgeMs)) return "ok";

    type Outcome = { result: MembershipResult; revokeReason?: string };
    let outcome: Outcome;
    try {
      // Step 1, in one transaction: lock the user row (so concurrent requests
      // serialise their refresh-token rotations), use the stored Authentik grant,
      // and save a rotated refresh token. The transaction commits before
      // anything else can fail, because Authentik has already spent the old token.
      const step1 = await deps.db.transaction(
        async (tx): Promise<Outcome | { accessToken: string; accountId: string }> => {
          const locked = await tx.execute<{ membership_checked_at: Date | null }>(
            sql`SELECT membership_checked_at FROM users WHERE id = ${userId} FOR UPDATE`,
          );
          const lockedRow = locked.rows[0];
          if (!lockedRow) return { result: "revoked" };
          const checkedAt = lockedRow.membership_checked_at ? new Date(lockedRow.membership_checked_at) : null;
          if (isFresh(checkedAt, maxAgeMs)) return { result: "ok" };

          const rows = await tx
            .select({ id: account.id, accountId: account.accountId, refreshToken: account.refreshToken })
            .from(account)
            .where(and(eq(account.userId, userId), eq(account.providerId, AUTHENTIK_PROVIDER_ID)))
            .limit(1);
          const linked = rows[0];
          if (!linked?.refreshToken) return { result: "revoked", revokeReason: "no_upstream_grant" };

          const key = await deps.secretKey();
          let refreshToken: string;
          try {
            refreshToken = await symmetricDecrypt({ key, data: linked.refreshToken });
          } catch {
            return { result: "revoked", revokeReason: "upstream_grant_unreadable" };
          }

          const endpoints = await getDiscovery();
          const tokenRes = await doFetch(endpoints.token_endpoint, {
            method: "POST",
            headers: {
              "content-type": "application/x-www-form-urlencoded",
              authorization: `Basic ${Buffer.from(
                `${encodeURIComponent(deps.config.oidc.clientId)}:${encodeURIComponent(deps.config.oidc.clientSecret)}`,
              ).toString("base64")}`,
            },
            body: new URLSearchParams({ grant_type: "refresh_token", refresh_token: refreshToken }),
            signal: AbortSignal.timeout(UPSTREAM_TIMEOUT_MS),
          });
          if (!tokenRes.ok) {
            const body = (await tokenRes.json().catch(() => ({}))) as { error?: unknown };
            // invalid_grant: the grant is gone (user deactivated, token revoked or
            // expired). Anything else is our problem or Authentik's, not the user's.
            if (tokenRes.status === 400 && body.error === "invalid_grant") {
              return { result: "revoked", revokeReason: "upstream_invalid_grant" };
            }
            authLog("membership_check_failed", { userId, status: tokenRes.status, error: String(body.error ?? "") });
            return { result: "unavailable" };
          }
          const tokens = (await tokenRes.json().catch(() => ({}))) as { access_token?: unknown; refresh_token?: unknown };

          // Save a rotated refresh token first, before any early return.
          if (typeof tokens.refresh_token === "string" && tokens.refresh_token !== refreshToken) {
            await tx
              .update(account)
              .set({ refreshToken: await symmetricEncrypt({ key, data: tokens.refresh_token }), updatedAt: new Date() })
              .where(eq(account.id, linked.id));
          }
          if (typeof tokens.access_token !== "string") {
            authLog("membership_check_failed", { userId, step: "token_response" });
            return { result: "unavailable" };
          }
          return { accessToken: tokens.access_token, accountId: linked.accountId };
        },
      );

      if ("result" in step1) {
        outcome = step1;
      } else {
        // Step 2, outside the transaction: read the current claims. A failure
        // here leaves the saved grant in place, so the next check can retry.
        const endpoints = await getDiscovery();
        const infoRes = await doFetch(endpoints.userinfo_endpoint, {
          headers: { authorization: `Bearer ${step1.accessToken}` },
          signal: AbortSignal.timeout(UPSTREAM_TIMEOUT_MS),
        });
        if (!infoRes.ok) {
          authLog("membership_check_failed", { userId, status: infoRes.status, step: "userinfo" });
          outcome = { result: "unavailable" };
        } else {
          const claims = (await infoRes.json()) as Record<string, unknown>;
          const verdict = checkGroups(claims, deps.config.allowedGroup);
          if (String(claims.sub ?? "") !== step1.accountId) {
            outcome = { result: "revoked", revokeReason: "subject_mismatch" };
          } else if (!verdict.ok) {
            outcome = { result: "revoked", revokeReason: verdict.reason };
          } else {
            // Only while the grant is still stored: a revocation that landed
            // meanwhile cleared it, and must not be undone by this stamp.
            const stamped = await deps.db.execute(sql`
              UPDATE users SET membership_checked_at = now()
               WHERE id = ${userId}
                 AND EXISTS (SELECT 1 FROM account
                              WHERE user_id = ${userId}
                                AND provider_id = ${AUTHENTIK_PROVIDER_ID}
                                AND refresh_token IS NOT NULL)`);
            outcome = stamped.rowCount === 1 ? { result: "ok" } : { result: "revoked", revokeReason: "revoked_meanwhile" };
          }
        }
      }
    } catch (error) {
      // Network failure, timeout, or discovery trouble: refuse this request,
      // revoke nothing. A rotated grant saved in step 1 stays saved.
      authLog("membership_check_failed", {
        userId,
        error: error instanceof Error ? error.name : "unknown",
      });
      return "unavailable";
    }

    if (outcome.result === "revoked") {
      await revokeUserAccess(deps.db, userId, outcome.revokeReason ?? "unknown");
    } else if (outcome.result === "ok") {
      authLog("membership_confirmed", { userId });
    }
    return outcome.result;
  }

  return { ensureMembership };
}

export type MembershipChecker = ReturnType<typeof createMembershipChecker>;
