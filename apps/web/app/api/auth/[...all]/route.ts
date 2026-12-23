import { getAuthRuntime } from "@wow/auth";
import { siteUrl } from "@wow/site";

// Better Auth's endpoints (the Authentik callback lands here). With sign-in
// unconfigured, everything answers 503: the site fails closed. The two that
// sign someone in need Authentik; without it they go back to the sign-in page.
export const dynamic = "force-dynamic";

async function handle(req: Request): Promise<Response> {
  const runtime = getAuthRuntime();
  if (!runtime) return new Response("Sign-in is not configured", { status: 503 });
  if (!/^\/api\/auth\/(sign-in|callback)\//.test(new URL(req.url).pathname)) return runtime.auth.handler(req);
  const auth = await runtime.signInAuth();
  return auth ? auth.handler(req) : new Response(null, { status: 303, headers: { location: new URL("/signin?error=no_answer", siteUrl()).href } });
}

export { handle as GET, handle as POST };
