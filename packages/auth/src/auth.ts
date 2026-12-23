import { betterAuth } from "better-auth";
import { drizzleAdapter } from "better-auth/adapters/drizzle";
import { APIError, createAuthMiddleware } from "better-auth/api";
import { genericOAuth } from "better-auth/plugins/generic-oauth";
import { eq } from "drizzle-orm";
import { account, rateLimit, session, users, verification, type Database } from "@wow/db";
import { AUTHENTIK_PROVIDER_ID, type AuthConfig } from "./config.js";
import { checkGroups } from "./groups.js";
import { authLog } from "./log.js";

// Sign-in for the whole site (ADR-002): Better Auth over @wow/db, with Authentik
// as the only way in. There are no local passwords.
//
// The gate is `user.validateUserInfo`. Better Auth runs it with the provider's
// fresh claims before it creates a user and on every later sign-in, and treats a
// throw as a refusal. It admits only a `groups` claim that contains the
// configured group. A second check in the session-create hook refuses any
// session for a user whose membership was not confirmed in the last two
// minutes, so a session cannot appear by a path that skipped the gate.

const SESSION_MAX_AGE_SECONDS = 60 * 60 * 24 * 7;
const SESSION_UPDATE_AGE_SECONDS = 60 * 60 * 24;
const ADMISSION_WINDOW_MS = 2 * 60 * 1000;

export const SIGN_IN_SCOPES = ["openid", "profile", "email", "offline_access"];

const authentik = (config: AuthConfig) =>
  genericOAuth({
    config: [
      {
        providerId: AUTHENTIK_PROVIDER_ID,
        name: "Authentik",
        discoveryUrl: config.oidc.discoveryUrl,
        clientId: config.oidc.clientId,
        clientSecret: config.oidc.clientSecret,
        scopes: SIGN_IN_SCOPES,
        pkce: true,
        // ID tokens are checked against Authentik's published keys, and the
        // nonce binds each one to this sign-in.
        requireIdTokenVerification: true,
        // Keep name and email in step with Authentik on every sign-in.
        overrideUserInfo: true,
        mapProfileToUser: (profile) => {
          const sub = String(profile.sub ?? "");
          const email =
            typeof profile.email === "string" && profile.email.includes("@")
              ? profile.email
              : // Authentik allows a user with no address; the site needs a
                // unique value, and this one can never receive mail.
                `${sub}@users.invalid`;
          const name =
            (typeof profile.name === "string" && profile.name.trim()) ||
            (typeof profile.preferred_username === "string" && profile.preferred_username) ||
            undefined;
          return { email, name, emailVerified: false };
        },
      },
    ],
  });

/**
 * With `signIn`, Better Auth reads Authentik's addresses while it starts, and
 * everything it is asked waits for that. Without, it knows no provider: it reads
 * and ends sessions at once, whatever Authentik does, and can sign nobody in.
 */
export function createAuth(config: AuthConfig, db: Database, { signIn }: { signIn: boolean }) {
  return betterAuth({
    appName: "wowforever",
    secret: config.secret,
    baseURL: config.siteUrl,
    trustedOrigins: [config.siteUrl],
    database: drizzleAdapter(db, {
      provider: "pg",
      schema: { user: users, session, account, verification, rateLimit },
    }),
    // Postgres owns every id (gen_random_uuid defaults).
    advanced: { database: { generateId: false } },
    emailAndPassword: { enabled: false },
    user: {
      modelName: "user",
      additionalFields: {
        // Written only by this file and membership.ts; never from input or a
        // provider profile.
        membershipCheckedAt: { type: "date", required: false, input: false },
      },
      validateUserInfo: async ({ user, source }) => {
        if (source.method !== "oauth" || source.oauth?.providerId !== AUTHENTIK_PROVIDER_ID) {
          authLog("sign_in_refused", { reason: "method_not_allowed", method: source.method });
          return { error: "method_not_allowed" };
        }
        if (source.action === "link-account") {
          authLog("sign_in_refused", { reason: "linking_disabled" });
          return { error: "linking_disabled" };
        }
        const verdict = checkGroups(source.oauth.profile, config.allowedGroup);
        if (!verdict.ok) {
          authLog("sign_in_refused", { reason: verdict.reason, action: source.action });
          return { error: verdict.reason };
        }
        // An existing user: record the confirmation now. A new user gets it in
        // the user-create hook below, which runs right after this check.
        if (source.action === "sign-in" && typeof user.id === "string") {
          await db.update(users).set({ membershipCheckedAt: new Date() }).where(eq(users.id, user.id));
        }
        authLog("sign_in_admitted", { action: source.action });
      },
    },
    account: {
      // One Authentik identity is one user. An email that matches another user
      // links nothing.
      accountLinking: { enabled: false },
      // The Authentik refresh token is what re-checks membership later
      // (membership.ts), so it is stored, encrypted with AUTH_SECRET.
      encryptOAuthTokens: true,
      updateAccountOnSignIn: true,
    },
    plugins: signIn ? [authentik(config)] : [],
    // OAuth callback refusals land on the sign-in page with ?error=<code>.
    onAPIError: { errorURL: "/signin" },
    session: {
      expiresIn: SESSION_MAX_AGE_SECONDS,
      updateAge: SESSION_UPDATE_AGE_SECONDS,
      // Every request reads the session row, so deleting it (membership.ts)
      // signs the person out at once.
      cookieCache: { enabled: false },
    },
    rateLimit: { enabled: true, storage: "database" },
    hooks: {
      before: createAuthMiddleware(async (ctx) => {
        // A posted ID token would sign someone in with whatever groups it held
        // when it was issued. Only the redirect flow is allowed.
        if (ctx.path === "/sign-in/social" && ctx.body && typeof ctx.body === "object" && "idToken" in ctx.body) {
          throw new APIError("FORBIDDEN", { code: "id_token_sign_in_disabled", message: "Use the sign-in page." });
        }
      }),
    },
    // Only sign-in, the callback, the session and sign-out are used. In
    // particular /get-access-token and /refresh-token would hand the browser the
    // decrypted Authentik tokens and rotate them outside the membership lock.
    disabledPaths: [
      "/account-info",
      "/change-email",
      "/change-password",
      "/delete-user",
      "/delete-user/callback",
      "/get-access-token",
      "/link-social",
      "/list-accounts",
      "/refresh-token",
      "/request-password-reset",
      "/reset-password",
      "/reset-password/:token",
      "/send-verification-email",
      "/sign-in/email",
      "/sign-up/email",
      "/unlink-account",
      "/update-session",
      "/update-user",
      "/verify-email",
      "/verify-password",
    ],
    databaseHooks: {
      user: {
        create: {
          before: async (user) => ({ data: { ...user, membershipCheckedAt: new Date() } }),
        },
      },
      session: {
        create: {
          before: async (newSession) => {
            const rows = await db
              .select({ checkedAt: users.membershipCheckedAt })
              .from(users)
              .where(eq(users.id, newSession.userId))
              .limit(1);
            const checkedAt = rows[0]?.checkedAt;
            if (!checkedAt || Date.now() - checkedAt.getTime() > ADMISSION_WINDOW_MS) {
              authLog("sign_in_refused", { reason: "membership_not_confirmed" });
              throw new APIError("FORBIDDEN", {
                code: "membership_not_confirmed",
                message: "Membership was not confirmed for this sign-in.",
              });
            }
          },
        },
      },
    },
  });
}

export type Auth = ReturnType<typeof createAuth>;
