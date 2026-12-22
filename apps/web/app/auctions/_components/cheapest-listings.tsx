import { costOfBuying, type ItemPriceLevels } from "@wow/auctions";
import { formatCount } from "@/lib/format";
import { BlizzardSource, PartialBadge, SampleBadge, ScanAge } from "./badges";
import { Money } from "./money";

// What is listed near the bottom, and what buying many would really cost:
// the lowest price is often for one unit only.

const th = "px-3 py-2 text-xs font-medium uppercase tracking-wide text-fg-3";
const td = "px-3 py-2";
const LEVELS_SHOWN = 8;
const AMOUNTS = [20, 100];

export function CheapestListings({ levels, partial }: { levels: ItemPriceLevels; partial: boolean }) {
  const listed = levels.levels.reduce((sum, level) => sum + level.quantity, 0);
  if (listed <= 1) return null;
  const amounts = AMOUNTS.filter((n) => n < listed);
  if (amounts.length < AMOUNTS.length) amounts.push(listed);
  const costs = amounts.flatMap((n) => costOfBuying(levels.levels, n) ?? []);
  let units = 0;
  const rows = levels.levels.slice(0, LEVELS_SHOWN).map((level) => ({ ...level, units: (units += level.quantity) }));

  return (
    <section aria-labelledby="cheapest" className="rounded-lg border border-line bg-surface">
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1 p-4 pb-0">
        <h2 id="cheapest" className="text-base font-medium">
          Cheapest listings
        </h2>
        <span className="text-sm text-fg-2">
          <ScanAge at={levels.asOf} prefix="" />
        </span>
        {levels.source === "blizzard" ? <BlizzardSource /> : levels.source === "seed" ? <SampleBadge /> : <span className="text-sm text-fg-2">Latest scan</span>}
        {partial ? <PartialBadge /> : null}
      </div>
      <dl className="grid grid-cols-2 gap-x-4 gap-y-3 p-4 sm:grid-cols-4">
        {costs.map((cost) => (
          <div key={cost.units}>
            <dt className="text-xs text-fg-3">
              {cost.units === listed ? "Buying all" : "Buying"} {formatCount(cost.units)}
            </dt>
            <dd className="mt-0.5 text-base">
              <Money copper={cost.total} pad={false} />
              <span className="block text-xs text-fg-3">
                <Money copper={Math.round(cost.total / cost.units)} pad={false} /> each on average
              </span>
            </dd>
          </div>
        ))}
      </dl>
      <table className="w-full border-t border-line text-sm">
        <thead className="border-b border-line">
          <tr>
            <th className={`${th} text-left`}>Price</th>
            <th className={`${th} text-right`}>Listed</th>
            <th className={`${th} text-right`}>At this price or less</th>
          </tr>
        </thead>
        <tbody className="divide-y divide-line">
          {rows.map((row) => (
            <tr key={row.unitPrice}>
              <td className={td}>
                <Money copper={row.unitPrice} />
              </td>
              <td className={`${td} num text-right`}>{formatCount(row.quantity)}</td>
              <td className={`${td} num text-right text-fg-2`}>{formatCount(row.units)}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </section>
  );
}
