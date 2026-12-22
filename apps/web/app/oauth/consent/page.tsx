import type { Metadata } from "next";
import { db } from "@wow/db";
import { getConsentView } from "@wow/oauth";
import { SITE_NAME } from "@wow/site";
import { requireViewer } from "@/lib/session";
import { approveConsent, denyConsentAction } from "./actions";

export const dynamic = "force-dynamic";
export const metadata: Metadata = { title: "Connect an agent" };

export default async function ConsentPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const params = await searchParams;
  const txn = typeof params.txn === "string" ? params.txn : "";
  const viewer = await requireViewer(`/oauth/consent?txn=${encodeURIComponent(txn)}`);
  const view = params.expired ? undefined : await getConsentView(db, txn);

  if (!view || view.userId !== viewer.userId) {
    return (
      <div className="mx-auto max-w-md rounded-lg border border-line bg-surface p-6">
        <h1 className="text-xl font-semibold">Request expired</h1>
        <p className="mt-2 text-sm text-fg-2">Start the connection again from your agent.</p>
      </div>
    );
  }

  return (
    <div className="mx-auto max-w-md rounded-lg border border-line bg-surface p-6">
      <h1 className="text-xl font-semibold tracking-tight">Connect {view.clientName}?</h1>
      <p className="mt-2 text-sm text-fg-2">
        It will act as {viewer.name ?? viewer.email} on {SITE_NAME} and may:
      </p>
      <ul className="mt-3 space-y-1.5 text-sm">
        {view.scopes.map((s) => (
          <li key={s.scope} className="flex gap-2">
            <span aria-hidden className="text-fg-3">
              •
            </span>
            {s.description}
          </li>
        ))}
      </ul>
      <p className="mt-4 text-sm">
        <span className="text-fg-2">Sends access to </span>
        <span className="font-medium">{view.redirectHost ?? "an app on this device"}</span>
      </p>
      <p className="mt-1 text-xs text-fg-3">Allow only if you started this from that agent. Access ends if you leave the group.</p>
      <div className="mt-5 flex gap-2">
        <form action={approveConsent} className="flex-1">
          <input type="hidden" name="txn" value={view.txnId} />
          <button
            type="submit"
            className="w-full rounded-md border border-transparent bg-button px-4 py-2 text-sm font-medium text-button-fg hover:opacity-90"
          >
            Allow
          </button>
        </form>
        <form action={denyConsentAction} className="flex-1">
          <input type="hidden" name="txn" value={view.txnId} />
          <button type="submit" className="w-full rounded-md border border-line px-4 py-2 text-sm hover:bg-surface-2">
            Deny
          </button>
        </form>
      </div>
    </div>
  );
}
