import Link from "next/link";
import { formatCount } from "@/lib/format";
import { Change } from "./change";
import { DealTag } from "./deal-tag";
import { Money } from "./money";

// An item's variants, cheapest first. The page below is about the chosen one.

const th = "px-3 py-2 text-xs font-medium uppercase tracking-wide text-fg-3";
const td = "px-3 py-2";
const SHOWN = 6;

export interface VariantRow {
  suffixId: number;
  label: string;
  min: number | null;
  median: number | null;
  quantity: number;
  change: number | null;
  deal: boolean;
}

export function VariantTable({
  rows,
  current,
  comparedHours,
  href,
}: {
  rows: VariantRow[];
  current: number | null;
  comparedHours: number | null;
  href: (suffixId: number) => string;
}) {
  const sorted = [...rows].sort((a, b) => (a.min ?? Infinity) - (b.min ?? Infinity) || a.suffixId - b.suffixId);
  // The chosen variant is always in the part that shows.
  const top = sorted.slice(0, SHOWN);
  const chosen = sorted.find((row) => row.suffixId === current);
  if (chosen && !top.includes(chosen)) top.splice(-1, 1, chosen);
  const rest = sorted.filter((row) => !top.includes(row));
  const table = (list: VariantRow[], header: boolean) => (
    <table className="w-full table-fixed text-sm">
      <thead className={header ? "border-b border-line" : "sr-only"}>
        <tr>
          <th className={`${th} text-left`}>Variant</th>
          <th className={`${th} text-right`}>Lowest</th>
          <th className={`${th} hidden text-right sm:table-cell`}>Median</th>
          {comparedHours !== null ? <th className={`${th} hidden text-right sm:table-cell`}>Change, {comparedHours} h</th> : null}
          <th className={`${th} w-20 text-right`}>Listed</th>
        </tr>
      </thead>
      <tbody className="divide-y divide-line">
        {list.map((row) => (
          <tr key={row.suffixId} className={row.suffixId === current ? "bg-surface-2" : "hover:bg-surface-2"}>
            <td className={td}>
              <Link
                href={href(row.suffixId)}
                scroll={false}
                aria-current={row.suffixId === current ? "page" : undefined}
                className={`text-fg no-underline hover:underline ${row.suffixId === current ? "font-medium" : ""}`}
              >
                {row.label}
              </Link>
              {row.deal ? <DealTag /> : null}
            </td>
            <td className={`${td} text-right`}>
              <Money copper={row.min} />
            </td>
            <td className={`${td} hidden text-right text-fg-2 sm:table-cell`}>
              <Money copper={row.median} />
            </td>
            {comparedHours !== null ? (
              <td className={`${td} hidden text-right sm:table-cell`}>
                <Change percent={row.change} />
              </td>
            ) : null}
            <td className={`${td} num text-right text-fg-2`}>{formatCount(row.quantity)}</td>
          </tr>
        ))}
      </tbody>
    </table>
  );
  return (
    <section aria-label="Variants" className="overflow-hidden rounded-lg border border-line bg-surface">
      {table(top, true)}
      {rest.length > 0 ? (
        <details className="border-t border-line text-sm">
          <summary className="cursor-pointer px-3 py-2 text-fg-2 hover:bg-surface-2">
            {rest.length} more {rest.length === 1 ? "variant" : "variants"}
          </summary>
          <div className="border-t border-line">{table(rest, false)}</div>
        </details>
      ) : null}
    </section>
  );
}
