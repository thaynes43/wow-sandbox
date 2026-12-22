import type { ItemRecords, PriceRecord } from "@wow/auctions";
import { formatCount, formatDate } from "@/lib/format";
import { Money } from "./money";

// All-time low and high from uploaded full scans (ADR-008), kept apart from
// Blizzard's prices and named as what they are. The page renders this only
// where real uploads have a price for the item.
export function Records({ records }: { records: ItemRecords }) {
  return (
    <section aria-labelledby="records" className="rounded-lg border border-line bg-surface p-4">
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
        <h2 id="records" className="text-base font-medium">
          All-time
        </h2>
        <span className="inline-flex items-center rounded border border-line px-1.5 py-0.5 text-xs font-medium text-fg-2">
          Source: uploaded scans
        </span>
        <span className="text-xs text-fg-3 sm:ml-auto">
          {formatCount(records.scans)} full {records.scans === 1 ? "scan" : "scans"} since {formatDate(records.since)}
        </span>
      </div>
      <dl className="mt-3 grid grid-cols-2 gap-x-4 gap-y-3">
        <Entry label="Lowest price" record={records.low} />
        <Entry label="Highest price" record={records.high} />
      </dl>
      <p className="mt-3 text-xs text-fg-3">
        The lowest asking price per unit in each scan. It counts once a second auction backs it up.
      </p>
    </section>
  );
}

function Entry({ label, record }: { label: string; record: PriceRecord | null }) {
  return (
    <div>
      <dt className="text-xs text-fg-3">{label}</dt>
      <dd className="mt-0.5 text-xl font-semibold">
        <Money copper={record?.copper ?? null} pad={false} />
        {record ? <span className="block text-xs font-normal text-fg-3">{formatDate(record.at)}</span> : null}
      </dd>
    </div>
  );
}
