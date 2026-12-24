import type { ReactNode } from "react";
import type { GearUploadStatus } from "@wow/gear";
import { formatAgeInWords, formatCount } from "@/lib/format";

/** An upload as the endpoint and the page hand it over (dates may be JSON strings). */
export interface GearUploadView {
  status: GearUploadStatus;
  message: string | null;
  savedAt: Date | string | null;
  characters: number | null;
  items: number | null;
}

export const UPLOAD_LABELS: Record<GearUploadStatus, string> = {
  waiting: "Link not used yet",
  expired: "Link ran out",
  reading: "Reading",
  stored: "Stored",
  unchanged: "Nothing new",
  refused: "Refused",
  failed: "Failed",
};

/** What came of the upload that just finished. `children` is where to go from a good one. */
export function UploadResult({ upload: u, children }: { upload: GearUploadView; children: ReactNode }) {
  const good = u.status === "stored" || u.status === "unchanged";
  const facts: [string, string][] = [];
  if (u.characters !== null) facts.push(["Characters", formatCount(u.characters)]);
  if (u.items !== null && u.status === "stored") facts.push(["Items brought up to date", formatCount(u.items)]);
  if (u.savedAt) facts.push(["File written", formatAgeInWords(new Date(u.savedAt))]);
  return (
    <section aria-label="Result" className="space-y-3 rounded-lg border border-line bg-surface p-4 text-sm">
      <div className="space-y-1">
        <h2 className={`text-base font-medium ${good ? "" : "text-danger"}`}>{UPLOAD_LABELS[u.status]}</h2>
        {u.message ? <p className="text-fg-2">{u.message}</p> : null}
      </div>
      {facts.length > 0 ? (
        <dl className="grid grid-cols-2 gap-x-4 gap-y-3 sm:grid-cols-3">
          {facts.map(([name, value]) => (
            <div key={name}>
              <dt className="text-xs text-fg-3">{name}</dt>
              <dd className="num mt-0.5">{value}</dd>
            </div>
          ))}
        </dl>
      ) : null}
      {good ? <p>{children}</p> : null}
    </section>
  );
}
