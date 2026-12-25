import type { Metadata } from "next";
import Link from "next/link";
import { db } from "@wow/db";
import { DEFAULT_MARKET_SLUG, findUploadMarket, lastUploadMarket, listUploads, UPLOAD_MARKETS } from "@wow/auctions";
import { formatAge, formatCount, formatDateTime } from "@/lib/format";
import { requireViewer } from "@/lib/session";
import { sentFrom } from "@/lib/uploads/via";
import { RemoveButton } from "./_components/remove-button";
import { UploadForm } from "./_components/upload-form";
import { uploadLabel } from "./_components/upload-summary";

export const dynamic = "force-dynamic";
export const metadata: Metadata = { title: "Upload a scan" };

const th = "px-3 py-2 text-left text-xs font-medium uppercase tracking-wide text-fg-3";
const td = "px-3 py-2 align-top";

export default async function UploadPage() {
  const viewer = await requireViewer("/auctions/upload");
  const [last, uploads] = await Promise.all([lastUploadMarket(db, viewer.userId), listUploads(db, viewer.userId, 10)]);
  // The site's main market first; the person's last choice is preselected and shown.
  const markets = [...UPLOAD_MARKETS].sort((a, b) => Number(b.slug === DEFAULT_MARKET_SLUG) - Number(a.slug === DEFAULT_MARKET_SLUG));

  return (
    <div className="space-y-5">
      <nav aria-label="Breadcrumb" className="text-sm">
        <Link href="/auctions" className="text-fg-2 no-underline hover:underline">
          Auctions
        </Link>
      </nav>
      <h1 className="text-2xl font-semibold tracking-tight">Upload an Auctioneer scan</h1>

      <UploadForm
        markets={markets.map((m) => ({ slug: m.slug, label: m.label }))}
        preselected={last && findUploadMarket(last) ? last : null}
      />
      <p className="text-sm">
        <Link href="/uploads">Let your Windows PC send scans by itself</Link>
      </p>

      {uploads.length > 0 ? (
        <section aria-labelledby="yours" className="space-y-2">
          <h2 id="yours" className="text-base font-medium">
            Your uploads
          </h2>
          <div className="overflow-hidden rounded-lg border border-line bg-surface">
            <table className="w-full text-sm">
              <thead className="border-b border-line">
                <tr>
                  <th className={`${th} hidden sm:table-cell`}>Uploaded</th>
                  <th className={th}>Scan</th>
                  <th className={`${th} hidden text-right sm:table-cell`}>Listings</th>
                  <th className={th}>Result</th>
                  <th className={th}>
                    <span className="sr-only">Remove</span>
                  </th>
                </tr>
              </thead>
              <tbody className="divide-y divide-line">
                {uploads.map((u) => (
                  <tr key={u.id}>
                    <td className={`${td} hidden whitespace-nowrap text-fg-2 sm:table-cell`}>
                      <time dateTime={u.createdAt.toISOString()} title={formatDateTime(u.createdAt)}>
                        {formatAge(u.createdAt)}
                      </time>
                    </td>
                    <td className={`${td} whitespace-nowrap`}>
                      {u.marketLabel}
                      {u.scannedAt ? <span className="block text-xs text-fg-3">{formatDateTime(u.scannedAt)}</span> : null}
                    </td>
                    <td className={`${td} num hidden text-right text-fg-2 sm:table-cell`}>{u.listings === null ? "—" : formatCount(u.listings)}</td>
                    <td className={td}>
                      {uploadLabel(u)}
                      {u.message && u.status !== "stored" && u.status !== "duplicate" ? (
                        <span className="mt-0.5 block text-xs text-fg-3">{u.message}</span>
                      ) : null}
                      {sentFrom(u) ? <span className="mt-0.5 block text-xs text-fg-3 [overflow-wrap:anywhere]">{sentFrom(u)}</span> : null}
                    </td>
                    <td className={`${td} text-right`}>
                      {u.status === "stored" ? (
                        <RemoveButton id={u.id} what={`the ${u.marketLabel} scan of ${u.scannedAt ? formatDateTime(u.scannedAt) : "unknown time"}`} />
                      ) : null}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>
      ) : null}
    </div>
  );
}
