import Link from "next/link";
import { variantLabel, type DealRow } from "@wow/auctions";
import type { DealSortKey, Sort } from "../_lib/browse";
import { formatPercent } from "./change";
import { DealReason, Gain, LotCost } from "./deal-tag";
import { ItemName } from "./item-name";
import { tip, TipButton } from "./item-tip";
import { Money } from "./money";
import { WatchStar } from "./watch-star";

// One row per deal: what it is and why it is one, what it costs, and what
// buying all of it would leave. On a phone the numbers fold into two columns.

const th = "px-3 py-2 text-left text-xs font-medium uppercase tracking-wide text-fg-3";
const td = "px-3 py-2 align-top";

const COLUMNS: { by: DealSortKey | null; label: string; descending: boolean; className: string }[] = [
  { by: "name", label: "Item", descending: false, className: "pl-1" },
  { by: "price", label: "Price", descending: false, className: "text-right" },
  { by: null, label: "Worth", descending: false, className: "hidden text-right sm:table-cell" },
  { by: "off", label: "Below", descending: true, className: "hidden text-right sm:table-cell" },
  { by: "cost", label: "All of them", descending: false, className: "hidden text-right md:table-cell" },
  { by: "gain", label: "Gain", descending: true, className: "hidden text-right sm:table-cell" },
];

export function DealTable({
  rows,
  sort,
  market,
  watched,
  itemHref,
  sortHref,
}: {
  rows: DealRow[];
  sort: Sort<DealSortKey>;
  market: string;
  watched: ReadonlyMap<number, (number | null)[]>;
  itemHref: (itemId: number, suffixId: number) => string;
  sortHref: (sort: Sort<DealSortKey>) => string;
}) {
  return (
    <div className="overflow-hidden rounded-lg border border-line bg-surface">
      <table className="w-full text-sm">
        <thead className="border-b border-line">
          <tr>
            <th scope="col" className="w-9">
              <span className="sr-only">Watch</span>
            </th>
            {COLUMNS.map(({ by, label, descending, className }) => {
              const active = by !== null && sort.by === by;
              return (
                <th key={label} scope="col" aria-sort={active ? (sort.descending ? "descending" : "ascending") : undefined} className={`${th} ${className}`}>
                  {by === null ? (
                    label
                  ) : (
                    <Link
                      href={sortHref({ by, descending: active ? !sort.descending : descending })}
                      scroll={false}
                      className={`no-underline hover:underline ${active ? "text-fg" : "text-fg-3"}`}
                    >
                      {label}
                      {active ? <span aria-hidden> {sort.descending ? "↓" : "↑"}</span> : null}
                    </Link>
                  )}
                </th>
              );
            })}
          </tr>
        </thead>
        <tbody className="divide-y divide-line">
          {rows.map((row) => {
            // An item's plain form is watched as the item, a variant as itself or with the whole item.
            const own = row.suffixId === 0 ? null : row.suffixId;
            const keys = watched.get(row.itemId) ?? [];
            const suffixId = !keys.includes(own) && keys.includes(null) ? null : own;
            const star = { market, suffixId, watched: keys.includes(suffixId) };
            return <Row key={`${row.itemId}.${row.suffixId}`} row={row} href={itemHref(row.itemId, row.suffixId)} star={star} />;
          })}
        </tbody>
      </table>
    </div>
  );
}

function Row({ row, href, star }: { row: DealRow; href: string; star: { market: string; suffixId: number | null; watched: boolean } }) {
  const bonus = row.suffixId !== 0;
  return (
    <tr className="hover:bg-surface-2">
      <td className="w-9 pl-1.5 pt-0.5 align-top">
        <WatchStar {...star} itemId={row.itemId} name={star.suffixId === null ? row.name : `${row.name}, ${variantLabel(star.suffixId, row.suffixName)}`} />
      </td>
      <td className={`${td} pl-1`}>
        <Link href={href} {...tip(row.itemId, bonus)} className="no-underline hover:underline">
          <ItemName name={row.name} quality={row.quality} suffix={row.suffixName} className={row.nameKnown ? "font-medium" : "text-fg-2"} />
        </Link>
        <TipButton id={row.itemId} name={row.name} bonus={bonus} className="-my-2 align-middle" />
        {bonus && !row.suffixName ? <span className="ml-2 whitespace-nowrap text-xs text-fg-3">{variantLabel(row.suffixId, null)}</span> : null}
        <span className="block text-xs text-fg-3">
          <DealReason deal={row} />
        </span>
        <span className="block text-xs text-fg-2 md:hidden">
          <LotCost units={row.units} cost={row.cost} />
        </span>
      </td>
      <td className={`${td} text-right`}>
        <Money copper={row.from} />
        {row.upTo > row.from ? (
          <span className="block text-xs text-fg-3">
            to <Money copper={row.upTo} pad={false} />
          </span>
        ) : null}
        <span className="block text-xs text-fg-3 sm:hidden">{formatPercent(row.off)} below</span>
        <span className="block text-xs text-fg-2 sm:hidden">
          <Gain copper={row.gain} />
        </span>
      </td>
      <td className={`${td} hidden text-right text-fg-2 sm:table-cell`}>
        <Money copper={row.worth} />
      </td>
      <td className={`${td} num hidden text-right text-fg-2 sm:table-cell`}>{formatPercent(row.off)}</td>
      <td className={`${td} hidden whitespace-nowrap text-right text-fg-2 md:table-cell`}>
        <LotCost units={row.units} cost={row.cost} />
      </td>
      <td className={`${td} hidden text-right sm:table-cell`}>
        <Gain copper={row.gain} />
      </td>
    </tr>
  );
}
