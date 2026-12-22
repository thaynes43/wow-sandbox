import { getAuthRuntime } from "@wow/auth";

// Better Auth's endpoints (the Authentik callback lands here). With sign-in
// unconfigured, everything answers 503: the site fails closed.
export const dynamic = "force-dynamic";

async function handle(req: Request): Promise<Response> {
  const runtime = getAuthRuntime();
  if (!runtime) return new Response("Sign-in is not configured", { status: 503 });
  return runtime.auth.handler(req);
}

export { handle as GET, handle as POST };
