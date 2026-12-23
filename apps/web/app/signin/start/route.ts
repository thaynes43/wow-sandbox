import { AUTHENTIK_PROVIDER_ID, getAuthRuntime } from "@wow/auth";
import { siteUrl } from "@wow/site";
import { safeNext } from "@/lib/safe-next";

// The sign-in button posts here; this starts Better Auth's redirect flow to
// Authentik and forwards its state cookie. A plain form, so no client script.
export const dynamic = "force-dynamic";

function seeOther(path: string): Response {
  return new Response(null, { status: 303, headers: { location: new URL(path, siteUrl()).href } });
}

export async function POST(req: Request): Promise<Response> {
  const runtime = getAuthRuntime();
  if (!runtime) return seeOther("/signin?error=not_configured");
  const form = await req.formData().catch(() => null);
  const next = safeNext(typeof form?.get("next") === "string" ? (form!.get("next") as string) : "/");

  const auth = await runtime.signInAuth();
  if (!auth) return seeOther(`/signin?error=no_answer&next=${encodeURIComponent(next)}`);
  const res = await auth.api.signInSocial({
    body: {
      provider: AUTHENTIK_PROVIDER_ID,
      callbackURL: next,
      errorCallbackURL: `/signin?next=${encodeURIComponent(next)}`,
    },
    headers: req.headers,
    asResponse: true,
  });
  const body = (await res.json().catch(() => ({}))) as { url?: unknown };
  if (!res.ok || typeof body.url !== "string") {
    console.error(`[auth] sign-in start failed with ${res.status}`);
    return seeOther(`/signin?error=unavailable&next=${encodeURIComponent(next)}`);
  }
  const out = new Response(null, { status: 303, headers: { location: body.url } });
  for (const cookie of res.headers.getSetCookie()) out.headers.append("set-cookie", cookie);
  return out;
}
