import { getAuthRuntime } from "@wow/auth";
import { siteUrl } from "@wow/site";

export const dynamic = "force-dynamic";

export async function POST(req: Request): Promise<Response> {
  const out = new Response(null, { status: 303, headers: { location: new URL("/signin?signed_out=1", siteUrl()).href } });
  const runtime = getAuthRuntime();
  if (!runtime) return out;
  const res = await runtime.auth.api.signOut({ headers: req.headers, asResponse: true });
  for (const cookie of res.headers.getSetCookie()) out.headers.append("set-cookie", cookie);
  return out;
}
