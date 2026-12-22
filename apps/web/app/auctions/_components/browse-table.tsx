import Link from "next/link";
import type { ReactNode } from "react";
import { RANKING, type BrowseResult, type BrowseRow } from "@wow/auctions";
import { formatCount } from "@/lib/format";
import type { Sort, SortKey } from "../_lib/browse";
import { Change, formatPercent } from "./change";
import { DealTag } from "./deal-tag";
import { ItemName } from "./item-name";
import { tip, TipButton } from "./item-tip";
import { Money } from "./money";
import { WatchStar } from "./watch-star";

// One row per item. On a phone the columns fold into two: what it is and how
// many are listed, and the lowest price with the number the list is sorted by.

const th = "px-3 py-2 text-left text-xs font-medium uppercase tracking-wide text-fg-3";
const td = "px-3 py-2";

interface Column {
  by: SortKey;
  label: ReactNode;
  /** Which way the first click sorts. */
  descending: boolean;
  className: string;
}

export function BrowseTable({
  result,
  sort,
  market,
  watched,
  itemHref,
  sortHref,
}: {
  result: BrowseResult;
  sort: Sort;
  market: string;
  /** Items the viewer watches, in any variant. */
  watched: ReadonlyMap<number, (number | null)[]>;
  itemHref: (itemId: number, suffixId: number) => string;
  sortHref: (sort: Sort) => string;
}) {
  const { rows, comparison } = result;
  const columns: Column[] = [
    { by: "name", label: "Item", descending: false, className: "pl-1" },
    { by: "price", label: "Lowest", descending: false, className: "text-right" },
    { by: "median", label: "Median", descending: false, className: "hidden text-right sm:table-cell" },
    { by: "gap", label: "Below median", descending: true, className: "hidden text-right sm:table-cell" },
    ...(comparison
      ? [{ by: "change" as const, label: `Change, ${comparison.hours} h`, descending: false, className: "hidden text-right sm:table-cell" }]
      : []),
    { by: "listed", label: "Listed", descending: true, className: "hidden text-right md:table-cell" },
  ];
  const isLast = (row: BrowseRow): boolean =>
    sort.by === "price" || sort.by === "median" ? row.thin : sort.by === "change" ? row.change === null : sort.by === "gap" ? row.gap === null : false;
  const firstLast = rows.findIndex(isLast);

  return (
    <div className="overflow-hidden rounded-lg border border-line bg-surface">
      <table className="w-full text-sm">
        <thead className="border-b border-line">
          <tr>
            <th scope="col" className="w-9">
              <span className="sr-only">Watch</span>
            </th>
            {columns.map((column) => {
              const active = sort.by === column.by;
              const next = { by: column.by, descending: active ? !sort.descending : column.descending };
              return (
                <th
                  key={column.by}
                  scope="col"
                  aria-sort={active ? (sort.descending ? "descending" : "ascending") : undefined}
                  className={`${th} ${column.className}`}
                >
                  <Link href={sortHref(next)} scroll={false} className={`no-underline hover:underline ${active ? "text-fg" : "text-fg-3"}`}>
                    {column.label}
                    {active ? <span aria-hidden> {sort.descending ? "↓" : "↑"}</span> : null}
                  </Link>
                </th>
              );
            })}
          </tr>
        </thead>
        <tbody className="divide-y divide-line">
          {rows.flatMap((row, i) => {
            const star = <WatchStar market={market} itemId={row.itemId} suffixId={null} name={row.name} watched={watched.get(row.itemId)?.includes(null) ?? false} />;
            const line = <Row key={row.itemId} row={row} sort={sort} compared={comparison !== null} href={(suffixId) => itemHref(row.itemId, suffixId)} star={star} />;
            if (i !== firstLast) return [line];
            return [
              <tr key="last" className="bg-surface-2">
                <th scope="colgroup" colSpan={columns.length + 1} className="px-3 py-1.5 text-left text-xs font-normal text-fg-2">
                  {sort.by === "change" || sort.by === "gap" ? "Too few auctions to compare" : `Fewer than ${RANKING.minAuctions} auctions`}
                </th>
              </tr>,
              line,
            ];
          })}
        </tbody>
      </table>
    </div>
  );
}

function Row({ row, sort, compared, href, star }: { row: BrowseRow; sort: Sort; compared: boolean; href: (suffixId: number) => string; star: ReactNode }) {
  return (
    <tr className="hover:bg-surface-2">
      <td className="w-9 pl-1.5 align-top sm:align-middle">{star}</td>
      <td className={`${td} pl-1`}>
        <Link href={href(row.leadSuffixId)} {...tip(row.itemId, row.leadSuffixId !== 0)} className="no-underline hover:underline">
          <ItemName name={row.name} quality={row.quality} className={row.nameKnown ? "font-medium" : "text-fg-2"} />
        </Link>
        <TipButton id={row.itemId} name={row.name} bonus={row.leadSuffixId !== 0} className="-my-2 align-middle" />
        {row.deal ? <DealTag href={href(row.deal.suffixId)} /> : null}
        {row.variants > 1 ? <span className="ml-2 whitespace-nowrap text-xs text-fg-3">{row.variants} variants</span> : null}
        <span className="block text-xs text-fg-3 md:hidden">{formatCount(row.quantity)} listed</span>
      </td>
      <td className={`${td} text-right align-top sm:align-middle`}>
        <Money copper={row.minUnitBuyout} />
        <span className="block text-xs text-fg-3 sm:hidden">
          <PhoneNumber row={row} sort={sort} compared={compared} />
        </span>
      </td>
      <td className={`${td} hidden text-right text-fg-2 sm:table-cell`}>
        <Money copper={row.medianUnitBuyout} />
      </td>
      <td className={`${td} num hidden text-right text-fg-2 sm:table-cell`}>
        <Gap percent={row.gap} />
      </td>
      {compared ? (
        <td className={`${td} hidden text-right sm:table-cell`}>
          <Change percent={row.change} />
        </td>
      ) : null}
      <td className={`${td} num hidden text-right text-fg-2 md:table-cell`}>{formatCount(row.quantity)}</td>
    </tr>
  );
}

function PhoneNumber({ row, sort, compared }: { row: BrowseRow; sort: Sort; compared: boolean }) {
  if (sort.by === "median") {
    return (
      <>
        median <Money copper={row.medianUnitBuyout} pad={false} />
      </>
    );
  }
  if (sort.by === "gap" || !compared) return row.gap === null ? null : <>{formatPercent(row.gap)} below median</>;
  return row.change === null ? null : <Change percent={row.change} />;
}

function Gap({ percent }: { percent: number | null }) {
  return percent === null ? (
    <span className="text-fg-3" aria-label="unknown">
      —
    </span>
  ) : (
    formatPercent(percent)
  );
}
