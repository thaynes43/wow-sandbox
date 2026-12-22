import { db } from "@wow/db";
import { getAuthRuntime } from "@wow/auth";
import {
  createAuthorizationTransaction,
  issuerOrigin,
  OAuthError,
  resolveAuthorizationClient,
  validateAuthorizationParams,
} from "@wow/oauth";
import { escapeHtml } from "@/lib/oauth-http";

// Authorization endpoint (RFC 6749 §4.1.1, PKCE, RFC 8707), ported from Cigar
// Journal. It needs a signed-in group member: anyone else goes to sign-in, and
// sign-in refuses people outside the group. Client and redirect errors are not
// safe to send to an untrusted callback, so they render a page; other errors
// go back to the client only once the visitor is signed in.
export const dynamic = "force-dynamic";

function errorPage(message: string, status = 400): Response {
  const body = `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>Connection error</title></head><body style="font-family:system-ui,sans-serif;max-width:32rem;margin:4rem auto;padding:0 1rem"><h1>Connection error</h1><p>${escapeHtml(message)}</p><p>Start the connection again from your agent.</p></body></html>`;
  return new Response(body, { status, headers: { "content-type": "text/html; charset=utf-8" } });
}

function redirectBackWithError(redirectUri: string, error: unknown, state: string | null): Response {
  const oe = error instanceof OAuthError ? error : new OAuthError("server_error", "Unexpected error", 500);
  const target = new URL(redirectUri);
  target.searchParams.set("error", oe.code);
  target.searchParams.set("error_description", oe.description);
  if (state) target.searchParams.set("state", state);
  return Response.redirect(target.href, 302);
}

export async function GET(req: Request): Promise<Response> {
  const url = new URL(req.url);
  const q = url.searchParams;
  const redirectUri = q.get("redirect_uri") ?? undefined;
  const state = q.get("state");

  let client;
  try {
    client = await resolveAuthorizationClient(db, q.get("client_id") ?? undefined, redirectUri);
  } catch (error) {
    return errorPage(error instanceof OAuthError ? error.description : "Invalid authorization request");
  }

  // Sign-in comes before anything is sent back to the client. Anyone can
  // register a client and its redirect URI, so an error redirect for a
  // signed-out visitor would make this an open redirect on the site's address.
  const runtime = getAuthRuntime();
  if (!runtime) return errorPage("Sign-in is not configured on this site.", 503);
  const viewer = await runtime.getViewer(req.headers);
  if (viewer.status === "unavailable") return errorPage("Your access cannot be confirmed right now. Try again shortly.", 503);
  if (viewer.status !== "signed_in") {
    // issuerOrigin, not url.origin: behind the ingress req.url carries the
    // pod's listen address.
    const next = `${url.pathname}${url.search}`;
    return Response.redirect(new URL(`/signin?next=${encodeURIComponent(next)}`, issuerOrigin()).href, 302);
  }

  let validated;
  try {
    validated = validateAuthorizationParams({
      responseType: q.get("response_type") ?? undefined,
      scope: q.get("scope") ?? undefined,
      codeChallenge: q.get("code_challenge") ?? undefined,
      codeChallengeMethod: q.get("code_challenge_method") ?? undefined,
      resource: q.get("resource") ?? undefined,
    });
  } catch (error) {
    return redirectBackWithError(redirectUri!, error, state);
  }

  const { txnId } = await createAuthorizationTransaction(db, {
    client,
    userId: viewer.viewer.userId,
    redirectUri: redirectUri!,
    state: state ?? undefined,
    validated,
  });
  return Response.redirect(new URL(`/oauth/consent?txn=${encodeURIComponent(txnId)}`, issuerOrigin()).href, 302);
}
