import { db } from "@wow/db";
import { getAuthRuntime } from "@wow/auth";
import { authenticateClient, exchangeAuthorizationCode, exchangeRefreshToken, OAuthError } from "@wow/oauth";
import { json, oauthErrorResponse, parseClientAuth, preflight, readForm, str } from "@/lib/oauth-http";

// Token endpoint (RFC 6749 §4.1.3 and §6, RFC 8707). Both grants re-check the
// user's group membership first (see @wow/auth membership.ts): a removed member
// gets invalid_grant, and an Authentik outage gets 503 without spending the
// refresh token.
export const dynamic = "force-dynamic";

export async function POST(req: Request): Promise<Response> {
  try {
    const runtime = getAuthRuntime();
    if (!runtime) throw new OAuthError("temporarily_unavailable", "Sign-in is not configured", 503);
    const checkAccess = (userId: string) => runtime.membership.ensureMembership(userId);

    const form = await readForm(req);
    const client = await authenticateClient(db, parseClientAuth(req, form));
    const grantType = str(form.get("grant_type"));

    if (grantType === "authorization_code") {
      return json(
        await exchangeAuthorizationCode(db, {
          client,
          code: str(form.get("code")) ?? "",
          codeVerifier: str(form.get("code_verifier")),
          redirectUri: str(form.get("redirect_uri")),
          resource: str(form.get("resource")),
          checkAccess,
        }),
      );
    }
    if (grantType === "refresh_token") {
      return json(
        await exchangeRefreshToken(db, {
          client,
          refreshToken: str(form.get("refresh_token")) ?? "",
          scope: str(form.get("scope")),
          resource: str(form.get("resource")),
          checkAccess,
        }),
      );
    }
    throw new OAuthError("unsupported_grant_type", `Unsupported grant_type: ${grantType ?? "(none)"}`);
  } catch (error) {
    return oauthErrorResponse(error);
  }
}

export function OPTIONS(): Response {
  return preflight();
}
