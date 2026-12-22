import { isProduction, siteUrl } from "@wow/site";

// Sign-in configuration, read from the environment. Never throws: a missing or
// bad value makes sign-in refuse everyone (fail closed) and the sign-in page
// say that sign-in is not configured.

export const AUTHENTIK_PROVIDER_ID = "authentik";

export interface AuthConfig {
  secret: string;
  siteUrl: string;
  allowedGroup: string;
  oidc: {
    issuer: string;
    discoveryUrl: string;
    clientId: string;
    clientSecret: string;
  };
}

export type AuthConfigResult = { ok: true; config: AuthConfig } | { ok: false; problems: string[] };

const LOOPBACK = /^(localhost|127(?:\.\d{1,3}){3}|\[::1\]|::1)$/i;

export function readAuthConfig(env: NodeJS.ProcessEnv = process.env): AuthConfigResult {
  const problems: string[] = [];

  let origin = "";
  try {
    origin = siteUrl(env);
  } catch (error) {
    problems.push(error instanceof Error ? error.message : "SITE_URL is invalid");
  }

  const secret = env.AUTH_SECRET?.trim() ?? "";
  if (secret.length < 32) problems.push("AUTH_SECRET must be set to at least 32 characters");

  // No default: an unset group would otherwise open the site to every
  // Authentik user.
  const allowedGroup = env.AUTH_ALLOWED_GROUP?.trim() ?? "";
  if (!allowedGroup) problems.push("AUTH_ALLOWED_GROUP is not set");

  const clientId = env.OIDC_CLIENT_ID?.trim() ?? "";
  const clientSecret = env.OIDC_CLIENT_SECRET?.trim() ?? "";
  if (!clientId) problems.push("OIDC_CLIENT_ID is not set");
  if (!clientSecret) problems.push("OIDC_CLIENT_SECRET is not set");

  const rawIssuer = env.OIDC_ISSUER?.trim() ?? "";
  let issuer = "";
  let discoveryUrl = "";
  if (!rawIssuer) {
    problems.push("OIDC_ISSUER is not set");
  } else {
    try {
      const url = new URL(rawIssuer);
      if (url.protocol !== "https:" && url.protocol !== "http:") {
        problems.push("OIDC_ISSUER must be an http(s) URL");
      } else if (isProduction(env) && (url.protocol !== "https:" || LOOPBACK.test(url.hostname))) {
        // The development issuer (tools/fake-oidc) is plain http on loopback.
        // Refusing both here is what makes it impossible to use in production.
        problems.push("OIDC_ISSUER must be an https URL on a real host in production");
      } else {
        issuer = url.href.endsWith("/") ? url.href : `${url.href}/`;
        discoveryUrl = new URL(".well-known/openid-configuration", issuer).href;
      }
    } catch {
      problems.push("OIDC_ISSUER is not a valid URL");
    }
  }

  if (problems.length > 0) return { ok: false, problems };
  return {
    ok: true,
    config: { secret, siteUrl: origin, allowedGroup, oidc: { issuer, discoveryUrl, clientId, clientSecret } },
  };
}
