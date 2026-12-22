import { formatCount, formatDateTime } from "@/lib/format";

/** An upload as the endpoint and the page hand it over (dates may be JSON strings). */
export interface UploadView {
  id: string;
  status: string;
  message: string | null;
  marketLabel: string;
  scannedAt: Date | string | null;
  complete: boolean | null;
  listings: number | null;
  items: number | null;
  namesAdded: number | null;
  skipped: { bad: number; multiBonus: number; gone: number };
}

const LABELS: Record<string, string> = {
  waiting: "Link not used yet",
  reading: "Reading",
  stored: "Stored",
  duplicate: "Already uploaded",
  held: "On hold",
  refused: "Refused",
  failed: "Failed",
  removed: "Removed",
};

export function uploadLabel(upload: { status: string; complete: boolean | null }): string {
  if (upload.status === "stored" && upload.complete === false) return "Stored, partial scan";
  return LABELS[upload.status] ?? upload.status;
}

const good = (status: string) => status === "stored" || status === "duplicate";

function skippedText(skipped: UploadView["skipped"]): string | null {
  const parts = [
    skipped.gone > 0 ? `${formatCount(skipped.gone)} no longer listed` : null,
    skipped.bad > 0 ? `${formatCount(skipped.bad)} unreadable` : null,
    skipped.multiBonus > 0 ? `${formatCount(skipped.multiBonus)} with several bonuses` : null,
  ].filter(Boolean);
  return parts.length > 0 ? parts.join(", ") : null;
}

/** What came of the upload that just finished. */
export function UploadSummary({ upload }: { upload: UploadView }) {
  const skipped = skippedText(upload.skipped);
  const facts: [string, string][] = [["Market", upload.marketLabel]];
  if (upload.scannedAt) facts.push(["Scanned", formatDateTime(new Date(upload.scannedAt))]);
  if (upload.listings !== null) facts.push(["Listings", formatCount(upload.listings)]);
  if (upload.items !== null) facts.push(["Items", formatCount(upload.items)]);
  if (upload.namesAdded) facts.push(["New item names", formatCount(upload.namesAdded)]);
  if (skipped) facts.push(["Skipped", skipped]);
  return (
    <section aria-label="Result" className="rounded-lg border border-line bg-surface p-4">
      <h2 className={`text-base font-medium ${good(upload.status) ? "" : "text-danger"}`}>{uploadLabel(upload)}</h2>
      {upload.message && upload.status !== "duplicate" ? <p className="mt-1 text-sm text-fg-2">{upload.message}</p> : null}
      <dl className="mt-3 grid grid-cols-2 gap-x-4 gap-y-3 sm:grid-cols-3">
        {facts.map(([name, value]) => (
          <div key={name}>
            <dt className="text-xs text-fg-3">{name}</dt>
            <dd className="num mt-0.5 text-sm">{value}</dd>
          </div>
        ))}
      </dl>
    </section>
  );
}
