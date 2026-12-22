import { cache } from "react";
import { headers } from "next/headers";
import { redirect } from "next/navigation";
import { getAuthRuntime, type Viewer, type ViewerResult } from "@wow/auth";

// The only way a page learns who is looking: the session cookie, checked
// server-side on every request, including the membership re-check.

export type CurrentViewer = ViewerResult | { status: "not_configured" };

export const currentViewer = cache(async (): Promise<CurrentViewer> => {
  const runtime = getAuthRuntime();
  if (!runtime) return { status: "not_configured" };
  return runtime.getViewer(await headers());
});

/** The signed-in viewer, or a redirect to sign-in (which keeps `next`). */
export async function requireViewer(nextPath: string): Promise<Viewer> {
  const result = await currentViewer();
  if (result.status === "signed_in") return result.viewer;
  const next = encodeURIComponent(nextPath);
  if (result.status === "unavailable") redirect(`/signin?error=unavailable&next=${next}`);
  if (result.status === "not_configured") redirect(`/signin?error=not_configured`);
  redirect(`/signin?next=${next}`);
}
