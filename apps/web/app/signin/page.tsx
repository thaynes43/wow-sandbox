import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { SITE_NAME } from "@wow/site";
import { ForgetDevice } from "../_components/forget-device";
import { currentViewer } from "@/lib/session";
import { safeNext } from "@/lib/safe-next";

export const dynamic = "force-dynamic";
export const metadata: Metadata = { title: "Sign in" };

const REFUSED = "This account can't use the site.";

const MESSAGES: Record<string, string> = {
  not_in_group: REFUSED,
  groups_missing: REFUSED,
  groups_malformed: REFUSED,
  group_not_configured: "Sign-in is not configured.",
  not_configured: "Sign-in is not configured.",
  unavailable: "Authentik could not confirm your access just now. Try again in a minute.",
  no_answer: "Authentik is not answering right now. Try again in a minute.",
  access_denied: "Sign-in was cancelled.",
};

export default async function SignInPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const params = await searchParams;
  const one = (key: string) => (typeof params[key] === "string" ? (params[key] as string) : undefined);
  const next = safeNext(one("next"));
  const error = one("error");

  const result = await currentViewer();
  if (result.status === "signed_in" && !error) redirect(next);

  const configured = result.status !== "not_configured";
  const message = !configured
    ? MESSAGES.not_configured
    : error
      ? (MESSAGES[error] ?? "Sign-in failed. Try again.")
      : undefined;

  return (
    <div className="mx-auto mt-6 max-w-sm sm:mt-16">
      <div className="rounded-lg border border-line bg-surface p-6">
        <h1 className="text-xl font-semibold tracking-tight">{SITE_NAME}</h1>
        <p className="mt-1 text-sm text-fg-2">Use your haynesnetwork login. Plex works too.</p>
        {one("signed_out") && result.status !== "signed_in" ? <ForgetDevice /> : null}
        {one("signed_out") && !message ? (
          <p className="mt-4 text-sm text-fg-2" role="status">
            Signed out.
          </p>
        ) : null}
        {message ? (
          <p className="mt-4 rounded-md border border-note-line bg-note px-3 py-2 text-sm text-note-fg" role="alert">
            {message}
          </p>
        ) : null}
        {configured ? (
          <form action="/signin/start" method="post" className="mt-5">
            <input type="hidden" name="next" value={next} />
            <button
              type="submit"
              className="w-full rounded-md bg-button px-4 py-2.5 text-sm font-medium text-button-fg hover:opacity-90"
            >
              Sign in with Authentik
            </button>
          </form>
        ) : null}
      </div>
    </div>
  );
}
