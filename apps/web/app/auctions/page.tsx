import type { Metadata } from "next";
import Link from "next/link";
import { db } from "@wow/db";
import { getLatestScan, normalizeQuery, searchItems } from "@wow/auctions";
import { formatCount } from "@/lib/format";
import { requireViewer } from "@/lib/session";
import { ScanAge, SampleBadge } from "./_components/badges";
import { ItemName } from "./_components/item-name";
import { MarketSwitcher } from "./_components/market-switcher";
import { Money } from "./_components/money";
import { param, resolveMarket } from "./_lib/market";

export const dynamic = "force-dynamic";
export const metadata: Metadata = { title: "Auctions" };

const th = "px-3 py-2 text-left text-xs font-medium uppercase tracking-wide text-fg-3";
const td = "px-3 py-2";

export default async function AuctionsPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const params = await searchParams;
  const q = normalizeQuery(param(params.q) ?? "");
  const self = `/auctions${q ? `?q=${encodeURIComponent(q)}` : ""}`;
  await requireViewer(self);
  const { market, markets } = await resolveMarket(param(params.m));

  const itemHref = (id: number) => `/auctions/items/${id}${market ? `?m=${market.slug}` : ""}`;

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h1 className="text-2xl font-semibold tracking-tight">Auctions</h1>
        {market ? <MarketSwitcher markets={markets.map((m) => ({ slug: m.slug, label: m.label }))} current={market.slug} /> : null}
      </div>

      <form method="get" action="/auctions" role="search" className="flex gap-2">
        {market ? <input type="hidden" name="m" value={market.slug} /> : null}
        <label htmlFor="q" className="sr-only">
          Item name or id
        </label>
        <input
          id="q"
          name="q"
          type="search"
          defaultValue={q}
          placeholder="Item name or id"
          autoComplete="off"
          maxLength={64}
          className="min-w-0 flex-1 rounded-md border border-line bg-surface px-3 py-2 text-base text-fg placeholder:text-fg-3 sm:text-sm"
        />
        <button type="submit" className="rounded-md bg-button px-4 py-2 text-sm font-medium text-button-fg hover:opacity-90">
          Search
        </button>
      </form>

      {!market ? (
        <p className="text-sm text-fg-2">No markets yet.</p>
      ) : q ? (
        <SearchResults query={q} marketId={market.id} sample={market.latestScanSource === "seed"} itemHref={itemHref} />
      ) : (
        <LatestScanTable marketId={market.id} itemHref={itemHref} />
      )}
    </div>
  );
}

async function SearchResults({
  query,
  marketId,
  sample,
  itemHref,
}: {
  query: string;
  marketId: number;
  sample: boolean;
  itemHref: (id: number) => string;
}) {
  const hits = await searchItems(db, { query, marketId, limit: 50 });
  if (hits.length === 0) {
    return <p className="text-sm text-fg-2">No items match “{query}”.</p>;
  }
  return (
    <section aria-labelledby="results" className="space-y-2">
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
        <h2 id="results" className="text-base font-medium">
          {hits.length === 1 ? "1 item" : `${hits.length} items`}
        </h2>
        {sample ? <SampleBadge /> : null}
        <span className="text-xs text-fg-3 sm:ml-auto">Lowest asking price per unit in the latest scan that listed it</span>
      </div>
      <div className="overflow-hidden rounded-lg border border-line bg-surface">
      <table className="w-full text-sm">
        <thead className="border-b border-line">
          <tr>
            <th className={th}>Item</th>
            <th className={`${th} text-right`}>Lowest buyout</th>
            <th className={`${th} hidden text-right sm:table-cell`}>Last listed</th>
          </tr>
        </thead>
        <tbody className="divide-y divide-line">
          {hits.map((hit) => (
            <tr key={hit.id} className="hover:bg-surface-2">
              <td className={td}>
                <Link href={itemHref(hit.id)} className="no-underline hover:underline">
                  <ItemName name={hit.name} quality={hit.quality} className="font-medium" />
                </Link>
                {hit.variantCount > 1 ? <span className="ml-2 text-xs text-fg-3">{hit.variantCount} variants</span> : null}
              </td>
              <td className={`${td} text-right`}>
                <Money copper={hit.lowestUnitBuyout} />
              </td>
              <td className={`${td} hidden text-right text-fg-2 sm:table-cell`}>
                {hit.lastSeenAt ? <ScanAge at={hit.lastSeenAt} prefix="" /> : "Never"}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
      </div>
    </section>
  );
}

async function LatestScanTable({ marketId, itemHref }: { marketId: number; itemHref: (id: number) => string }) {
  const scan = await getLatestScan(db, { marketId });
  if (!scan) return <p className="text-sm text-fg-2">No scans for this market yet.</p>;
  return (
    <section aria-labelledby="latest-scan" className="space-y-2">
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
        <h2 id="latest-scan" className="text-base font-medium">
          Latest scan
        </h2>
        <span className="text-sm text-fg-2">
          <ScanAge at={scan.scannedAt} prefix="" /> · {formatCount(scan.rows.length)} items
        </span>
        {scan.source === "seed" ? <SampleBadge /> : null}
        <span className="text-xs text-fg-3 sm:ml-auto">Asking prices per unit</span>
      </div>
      <div className="overflow-hidden rounded-lg border border-line bg-surface">
        <table className="w-full text-sm">
          <thead className="border-b border-line">
            <tr>
              <th className={th}>Item</th>
              <th className={`${th} text-right`}>Lowest buyout</th>
              <th className={`${th} hidden text-right sm:table-cell`}>Median</th>
              <th className={`${th} hidden text-right md:table-cell`}>Listed</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-line">
            {scan.rows.map((row) => (
              <tr key={`${row.itemId}:${row.suffixId}`} className="hover:bg-surface-2">
                <td className={td}>
                  <Link
                    href={`${itemHref(row.itemId)}${row.suffixId ? `&s=${row.suffixId}` : ""}`}
                    className="no-underline hover:underline"
                  >
                    <ItemName name={row.name} quality={row.quality} suffix={row.suffixName} className="font-medium" />
                  </Link>
                </td>
                <td className={`${td} text-right`}>
                  <Money copper={row.minUnitBuyout} />
                </td>
                <td className={`${td} hidden text-right text-fg-2 sm:table-cell`}>
                  <Money copper={row.medianUnitBuyout} />
                </td>
                <td className={`${td} num hidden text-right text-fg-2 md:table-cell`}>{formatCount(row.quantity)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {scan.truncated ? <p className="text-xs text-fg-3">Showing the first {scan.rows.length}. Search to find others.</p> : null}
    </section>
  );
}
