import Link from "next/link";
import { db } from "@wow/db";
import { getLatestScan, searchItems } from "@wow/auctions";
import { formatCount } from "@/lib/format";
import { BlizzardSource, PartialBadge, ScanAge, SampleBadge } from "./badges";
import { ItemName } from "./item-name";
import { tip, TipButton } from "./item-tip";
import { Money } from "./money";

// What the page shows from scans (uploads, or the made-up seed): a search over
// every known item and the market's latest scan.

const th = "px-3 py-2 text-left text-xs font-medium uppercase tracking-wide text-fg-3";
const td = "px-3 py-2";

type ItemHref = (id: number, suffixId?: number) => string;

export async function SearchResults({
  query,
  marketId,
  blizzardAt,
  hasScans,
  sample,
  itemHref,
}: {
  query: string;
  marketId: number;
  blizzardAt: Date | null;
  hasScans: boolean;
  sample: boolean;
  itemHref: ItemHref;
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
        {blizzardAt ? <BlizzardSource /> : null}
        <span className="text-xs text-fg-3 sm:ml-auto">Lowest asking price per unit</span>
      </div>
      <div className="overflow-hidden rounded-lg border border-line bg-surface">
        <table className="w-full text-sm">
          <thead className="border-b border-line">
            <tr>
              <th className={th}>Item</th>
              <th className={`${th} text-right`}>
                Blizzard
                {blizzardAt ? (
                  <span className="block font-normal normal-case tracking-normal">
                    <ScanAge at={blizzardAt} prefix="" />
                  </span>
                ) : null}
              </th>
              {hasScans ? (
                <th className={`${th} hidden text-right sm:table-cell`}>
                  Latest scan
                  {sample ? (
                    <span className="mt-0.5 block font-normal normal-case tracking-normal">
                      <SampleBadge />
                    </span>
                  ) : null}
                </th>
              ) : null}
            </tr>
          </thead>
          <tbody className="divide-y divide-line">
            {hits.map((hit) => (
              <tr key={hit.id} className="hover:bg-surface-2">
                <td className={td}>
                  <Link href={itemHref(hit.id)} {...tip(hit.id)} className="no-underline hover:underline">
                    <ItemName name={hit.name} quality={hit.quality} className={hit.nameKnown ? "font-medium" : "text-fg-2"} />
                  </Link>
                  <TipButton id={hit.id} name={hit.name} className="-my-2 align-middle" />
                </td>
                <td className={`${td} text-right`}>
                  <Money copper={hit.blizzardLowestUnitBuyout} />
                </td>
                {hasScans ? (
                  <td className={`${td} hidden text-right sm:table-cell`}>
                    <Money copper={hit.lowestUnitBuyout} />
                    {hit.lastSeenAt ? (
                      <span className="block text-xs text-fg-3">
                        <ScanAge at={hit.lastSeenAt} prefix="" />
                      </span>
                    ) : null}
                  </td>
                ) : null}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </section>
  );
}

export async function LatestScanTable({ marketId, itemHref }: { marketId: number; itemHref: ItemHref }) {
  const scan = await getLatestScan(db, { marketId });
  if (!scan) return null;
  return (
    <section aria-labelledby="latest-scan" className="space-y-2">
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
        <h2 id="latest-scan" className="text-base font-medium">
          Latest scan
        </h2>
        <span className="text-sm text-fg-2">
          <ScanAge at={scan.scannedAt} prefix="" /> · {formatCount(scan.rows.length)}
          {scan.truncated ? "+" : ""} items
        </span>
        {scan.source === "seed" ? <SampleBadge /> : null}
        {scan.complete ? null : <PartialBadge />}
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
                  <Link href={itemHref(row.itemId, row.suffixId)} {...tip(row.itemId, row.suffixId !== 0)} className="no-underline hover:underline">
                    <ItemName name={row.name} quality={row.quality} suffix={row.suffixName} className="font-medium" />
                  </Link>
                  <TipButton id={row.itemId} name={row.name} bonus={row.suffixId !== 0} className="-my-2 align-middle" />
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
