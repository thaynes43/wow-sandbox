import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { db } from "@wow/db";
import {
  AUCTION_CUT_PERCENT,
  DEAL_RULE,
  findItemDetails,
  findWatch,
  getBlizzardItemHistory,
  getBlizzardItemPrices,
  getDailyItemHistory,
  getItemDeals,
  getItemHistory,
  getItemOverview,
  getItemPrices,
  getItemRecords,
  getLatestPriceLevels,
  getUsualPrices,
  USUAL_PRICE,
  variantLabel,
  type StoredDeal,
  type UsualPrice,
} from "@wow/auctions";
import { formatCount, formatDateTime } from "@/lib/format";
import { requireViewer } from "@/lib/session";
import { BlizzardSource, PartialBadge, ScanAge, SampleBadge } from "../../_components/badges";
import { Change } from "../../_components/change";
import { CheapestListings } from "../../_components/cheapest-listings";
import { DealReason, DealTag, Gain, LotCost } from "../../_components/deal-tag";
import { ItemCard } from "../../_components/item-card";
import { ItemName } from "../../_components/item-name";
import { MarketSwitcher } from "../../_components/market-switcher";
import { Money } from "../../_components/money";
import { PriceCalendar } from "../../_components/price-calendar";
import { PriceChart } from "../../_components/price-chart";
import { Records } from "../../_components/records";
import { VariantTable } from "../../_components/variant-table";
import { WatchForm } from "../../_components/watch-form";
import { param, resolveMarket } from "../../_lib/market";

export const dynamic = "force-dynamic";

// Blizzard keeps at most 30 days (ADR-003); scans keep history for good.
const BLIZZARD_RANGES = [
  { days: 1, label: "1 day" },
  { days: 7, label: "7 days" },
  { days: 30, label: "30 days" },
];
const SCAN_RANGES = [
  { days: 7, label: "7 days" },
  { days: 30, label: "30 days" },
  { days: 90, label: "90 days" },
  { days: 365, label: "1 year" },
];

type Params = Promise<{ id: string }>;
type Search = Promise<Record<string, string | string[] | undefined>>;

function parseId(raw: string): number | null {
  return /^\d{1,10}$/.test(raw) ? Number(raw) : null;
}

export async function generateMetadata({ params }: { params: Params }): Promise<Metadata> {
  const id = parseId((await params).id);
  const item = id ? await getItemOverview(db, id, null).catch(() => null) : null;
  return { title: item ? item.name : "Item" };
}

const th = "px-3 py-2 text-left text-xs font-medium uppercase tracking-wide text-fg-3";
const td = "px-3 py-2";

export default async function ItemPage({ params, searchParams }: { params: Params; searchParams: Search }) {
  const { id: rawId } = await params;
  const search = await searchParams;
  const viewer = await requireViewer(`/auctions/items/${encodeURIComponent(rawId)}`);

  const { market, markets } = await resolveMarket(param(search.m));
  const id = parseId(rawId);
  const item = id ? await getItemOverview(db, id, market?.id ?? null) : null;
  if (!item) notFound();

  const requestedSuffix = Number(param(search.s) ?? NaN);
  const variant =
    item.variants.find((v) => v.suffixId === requestedSuffix) ??
    item.variants.find((v) => v.suffixId === 0) ??
    item.variants[0] ??
    null;
  const blizzardDays = BLIZZARD_RANGES.find((r) => r.days === Number(param(search.bd)))?.days ?? 7;
  const scanDays = SCAN_RANGES.find((r) => r.days === Number(param(search.d)))?.days ?? 30;

  // A variant is watched as itself, the plain item as the item in any variant.
  const ownSuffix = variant?.suffixId || null;
  const watchOn = (suffixId: number | null) => (market ? findWatch(db, { userId: viewer.userId, marketId: market.id, itemId: item.id, suffixId }) : null);
  const [details, ownWatch, itemWatch] = await Promise.all([
    findItemDetails(db, item.id),
    ownSuffix === null ? null : watchOn(ownSuffix),
    watchOn(null),
  ]);
  const today = new Date().toISOString().slice(0, 10);
  const [blizzard, blizzardHistory, prices, scanHistory, records, levels, deals, usualPrices, daily] = market
    ? await Promise.all([
        getBlizzardItemPrices(db, { itemId: item.id, marketId: market.id }),
        variant
          ? getBlizzardItemHistory(db, { itemId: item.id, suffixId: variant.suffixId, marketId: market.id, days: blizzardDays, limit: 720 })
          : null,
        getItemPrices(db, { itemId: item.id, marketId: market.id }),
        variant ? getItemHistory(db, { itemId: item.id, suffixId: variant.suffixId, marketId: market.id, days: scanDays }) : null,
        variant ? getItemRecords(db, { itemId: item.id, suffixId: variant.suffixId, marketId: market.id }) : null,
        getLatestPriceLevels(db, { marketId: market.id, itemIds: [item.id] }),
        getItemDeals(db, { marketId: market.id, itemId: item.id }),
        getUsualPrices(db, { marketId: market.id, itemIds: [item.id] }),
        variant ? getDailyItemHistory(db, { marketId: market.id, itemId: item.id, suffixId: variant.suffixId, today }) : null,
      ])
    : [null, null, [], null, null, [], [], [], null];
  const deal = variant ? (deals.find((d) => d.suffixId === variant.suffixId) ?? null) : null;
  const cheapest = variant ? (levels.find((l) => l.suffixId === variant.suffixId) ?? null) : null;
  const blizzardLatest = variant ? (blizzard?.variants.find((v) => v.suffixId === variant.suffixId) ?? null) : null;
  const latest = variant ? (prices.find((p) => p.suffixId === variant.suffixId) ?? null) : null;
  // Scan sections appear only where this item has scan data.
  const hasScans = latest !== null || (scanHistory?.points.length ?? 0) > 0;

  const href = (next: { s?: number; d?: number; bd?: number }) => {
    const query = new URLSearchParams();
    if (market) query.set("m", market.slug);
    const s = next.s ?? variant?.suffixId;
    if (s) query.set("s", String(s));
    const bd = next.bd ?? blizzardDays;
    if (bd !== 7) query.set("bd", String(bd));
    const d = next.d ?? scanDays;
    if (d !== 30) query.set("d", String(d));
    const qs = query.toString();
    return `/auctions/items/${item.id}${qs ? `?${qs}` : ""}`;
  };

  const sample = latest?.source === "seed";
  const recentScans = scanHistory ? [...scanHistory.points].reverse().slice(0, 30) : [];
  const recentBlizzard = blizzardHistory ? [...blizzardHistory.points].reverse().slice(0, 30) : [];

  return (
    <div className="space-y-5">
      <nav aria-label="Breadcrumb" className="text-sm">
        <Link href={market ? `/auctions?m=${market.slug}` : "/auctions"} className="text-fg-2 no-underline hover:underline">
          Auctions
        </Link>
      </nav>

      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0">
          <h1 className="text-2xl font-semibold tracking-tight">
            <ItemName name={item.name} quality={item.quality} suffix={variant?.suffixName} />
          </h1>
          {item.nameKnown || (variant && variant.suffixId !== 0 && !variant.suffixName) ? (
            <p className="mt-0.5 text-sm text-fg-3">
              {[item.nameKnown ? `Item ${item.id}` : null, variant && variant.suffixId !== 0 && !variant.suffixName ? variantLabel(variant.suffixId, null) : null]
                .filter(Boolean)
                .join(" · ")}
            </p>
          ) : null}
        </div>
        {market ? <MarketSwitcher markets={markets.map((m) => ({ slug: m.slug, label: m.label }))} current={market.slug} /> : null}
      </div>

      {market ? (
        <div className="flex flex-wrap items-center gap-2">
          {ownSuffix !== null && (ownWatch || !itemWatch) ? (
            <WatchForm market={market.slug} itemId={item.id} suffixId={ownSuffix} watch={ownWatch} label="Watch this variant" />
          ) : null}
          {ownSuffix === null || !ownWatch ? (
            <WatchForm market={market.slug} itemId={item.id} suffixId={null} watch={itemWatch} label={item.variants.length > 1 ? "Watch any variant" : "Watch"} />
          ) : null}
          {itemWatch && !ownWatch && item.variants.length > 1 ? <span className="text-sm text-fg-3">in any variant</span> : null}
        </div>
      ) : null}

      {item.variants.length > 1 ? (
        <VariantTable
          rows={item.variants.map((v) => {
            const from = blizzard?.variants.length ? blizzard.variants : prices;
            const price = from.find((p) => p.suffixId === v.suffixId);
            return {
              suffixId: v.suffixId,
              label: variantLabel(v.suffixId, v.suffixName),
              min: price?.minUnitBuyout ?? null,
              median: price?.medianUnitBuyout ?? null,
              quantity: price?.quantity ?? 0,
              change: price && "change" in price ? price.change : null,
              deal: deals.some((d) => d.suffixId === v.suffixId),
            };
          })}
          current={variant?.suffixId ?? null}
          comparedHours={blizzard?.variants.length ? (blizzard.comparison?.hours ?? null) : null}
          href={(s) => href({ s })}
        />
      ) : null}

      <section aria-label="What it does" className={details.status === "found" || details.known ? "item-card w-fit min-w-56 max-w-sm p-3 text-sm" : "text-sm"}>
        <ItemCard id={item.id} result={details} bonus={variant !== null && variant.suffixId !== 0} />
      </section>

      <section aria-labelledby="blizzard-price" className="rounded-lg border border-line bg-surface p-4">
        <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
          <h2 id="blizzard-price" className="text-base font-medium">
            Blizzard
          </h2>
          {blizzard ? (
            <>
              <span className="text-sm text-fg-2">
                <ScanAge at={blizzard.snapshot.dataAt} prefix="" />
              </span>
              <BlizzardSource />
              <span className="text-xs text-fg-3 sm:ml-auto">Asking prices per unit, not sales</span>
            </>
          ) : null}
        </div>
        {blizzardLatest ? (
          <dl className="mt-3 grid grid-cols-2 gap-x-4 gap-y-3 sm:grid-cols-4">
            <div>
              <dt className="text-xs text-fg-3">Lowest buyout</dt>
              <dd className="mt-0.5 text-xl font-semibold">
                <Money copper={blizzardLatest.minUnitBuyout} pad={false} />
              </dd>
            </div>
            <div>
              <dt className="text-xs text-fg-3">Median buyout</dt>
              <dd className="mt-0.5 text-xl">
                <Money copper={blizzardLatest.medianUnitBuyout} pad={false} />
              </dd>
            </div>
            <div>
              <dt className="text-xs text-fg-3">Listed</dt>
              <dd className="num mt-0.5 text-base text-fg-2">
                {formatCount(blizzardLatest.quantity)} in {formatCount(blizzardLatest.auctions)}{" "}
                {blizzardLatest.auctions === 1 ? "auction" : "auctions"}
              </dd>
            </div>
            {blizzard?.comparison && blizzardLatest.change !== null ? (
              <div>
                <dt className="text-xs text-fg-3">Change, {blizzard.comparison.hours} h</dt>
                <dd className="mt-0.5 text-base" title={`Since ${formatDateTime(blizzard.comparison.dataAt)}`}>
                  <Change percent={blizzardLatest.change} />
                  <span className="block text-xs text-fg-3">third-cheapest auction</span>
                </dd>
              </div>
            ) : null}
          </dl>
        ) : (
          <p className="mt-2 text-sm text-fg-2">{blizzard ? "Not listed right now." : "No Blizzard data for this market yet."}</p>
        )}
        {blizzard && variant && deal?.kind !== "usual" ? <UsualLine usual={usualPrices.find((u) => u.suffixId === variant.suffixId)} /> : null}
        {deal ? <DealBox deal={deal} /> : null}
      </section>

      {daily && market && variant ? (
        <PriceCalendar key={`${market.id}-${item.id}-${variant.suffixId}-${today}`} history={daily} today={today} />
      ) : null}

      {cheapest ? (
        <CheapestListings levels={cheapest} partial={cheapest.source !== "blizzard" && market !== null && !market.latestScanComplete} />
      ) : null}

      {blizzardHistory ? (
        <section aria-labelledby="blizzard-history" className="rounded-lg border border-line bg-surface p-4">
          <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
            <h2 id="blizzard-history" className="text-base font-medium">
              Blizzard history
            </h2>
            <RangeNav ranges={BLIZZARD_RANGES} current={blizzardDays} href={(days) => href({ bd: days })} />
          </div>
          <PriceChart
            label={`Lowest and median buyout from Blizzard over the last ${blizzardDays === 1 ? "day" : `${blizzardDays} days`}. The values are listed below the chart.`}
            emptyText="No Blizzard data in this range."
            points={blizzardHistory.points.map((p) => ({
              t: p.at.getTime(),
              min: p.minUnitBuyout,
              median: p.medianUnitBuyout,
              quantity: p.quantity,
            }))}
          />
          <RangeSpan range={blizzardHistory.range} label={blizzardDays === 1 ? "last day" : `last ${blizzardDays} days`} />
          {blizzardHistory.truncated ? (
            <p className="mt-2 text-xs text-fg-3">Showing the {blizzardHistory.points.length} newest observations; older points in this range are omitted.</p>
          ) : null}
          {recentBlizzard.length > 0 ? (
            <details className="mt-3 border-t border-line pt-3 text-sm">
              <summary className="cursor-pointer text-fg-2">
                Values{blizzardHistory.points.length > recentBlizzard.length ? ` · newest ${recentBlizzard.length} of ${blizzardHistory.points.length} shown` : ""}
              </summary>
              <PointTable
                rows={recentBlizzard.map((p) => ({ at: p.at, min: p.minUnitBuyout, median: p.medianUnitBuyout, quantity: p.quantity }))}
                timeLabel="Data from"
              />
            </details>
          ) : null}
        </section>
      ) : null}

      {hasScans ? (
        <section aria-labelledby="latest-price" className="rounded-lg border border-line bg-surface p-4">
          <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
            <h2 id="latest-price" className="text-base font-medium">
              Latest scan
            </h2>
            {latest ? (
              <span className="text-sm text-fg-2">
                <ScanAge at={latest.scannedAt} prefix="" />
              </span>
            ) : null}
            {sample ? <SampleBadge /> : null}
            {latest && !latest.complete ? <PartialBadge /> : null}
            <span className="text-xs text-fg-3 sm:ml-auto">Asking prices per unit, not sales</span>
          </div>
          {latest ? (
            <dl className="mt-3 grid grid-cols-2 gap-x-4 gap-y-3 sm:grid-cols-4">
              <div>
                <dt className="text-xs text-fg-3">Lowest buyout</dt>
                <dd className="mt-0.5 text-xl font-semibold">
                  <Money copper={latest.minUnitBuyout} pad={false} />
                </dd>
              </div>
              <div>
                <dt className="text-xs text-fg-3">Median buyout</dt>
                <dd className="mt-0.5 text-xl">
                  <Money copper={latest.medianUnitBuyout} pad={false} />
                </dd>
              </div>
              <div>
                <dt className="text-xs text-fg-3">Lowest bid</dt>
                <dd className="mt-0.5 text-base text-fg-2">
                  <Money copper={latest.minUnitBid} pad={false} />
                </dd>
              </div>
              <div>
                <dt className="text-xs text-fg-3">Listed</dt>
                <dd className="num mt-0.5 text-base text-fg-2">
                  {formatCount(latest.quantity)} in {formatCount(latest.auctions)} {latest.auctions === 1 ? "auction" : "auctions"}
                </dd>
              </div>
            </dl>
          ) : (
            <p className="mt-2 text-sm text-fg-2">Not in the latest scan of {market?.label ?? "this market"}.</p>
          )}
        </section>
      ) : null}

      {records ? <Records records={records} /> : null}

      {hasScans && scanHistory ? (
        <section aria-labelledby="history" className="rounded-lg border border-line bg-surface p-4">
          <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
            <h2 id="history" className="text-base font-medium">
              Scan history
            </h2>
            <RangeNav ranges={SCAN_RANGES} current={scanDays} href={(days) => href({ d: days })} />
          </div>
          <PriceChart
            label={`Lowest and median buyout per scan over the last ${scanDays} days. The scans table below lists the same values.`}
            points={scanHistory.points.map((p) => ({
              t: p.scannedAt.getTime(),
              min: p.minUnitBuyout,
              median: p.medianUnitBuyout,
              quantity: p.quantity,
            }))}
          />
          <RangeSpan range={scanHistory.range} label={`last ${scanDays} days`} />
        </section>
      ) : null}

      {hasScans && recentScans.length > 0 ? (
        <section aria-labelledby="scans" className="space-y-2">
          <h2 id="scans" className="text-base font-medium">
            Scans
          </h2>
          <div className="overflow-hidden rounded-lg border border-line bg-surface">
            <PointTable
              rows={recentScans.map((p) => ({ at: p.scannedAt, min: p.minUnitBuyout, median: p.medianUnitBuyout, quantity: p.quantity }))}
              timeLabel="Scanned"
            />
          </div>
          {scanHistory && scanHistory.points.length > recentScans.length ? (
            <p className="text-xs text-fg-3">
              The {recentScans.length} newest of {scanHistory.points.length} scans in this range.
            </p>
          ) : null}
        </section>
      ) : null}
    </div>
  );
}

/** What the variant usually costs, or how far its history is from saying so. */
function UsualLine({ usual }: { usual: UsualPrice | undefined }) {
  return (
    <p className="mt-3 border-t border-line pt-3 text-sm text-fg-2">
      {!usual ? (
        `No usual price: no day yet with ${USUAL_PRICE.minAuctions} auctions or more.`
      ) : (
        <>
          Usual lowest price <Money copper={usual.unitPrice} pad={false} className="font-medium text-fg" />, over {usual.days} {usual.days === 1 ? "day" : "days"}
          {usual.days < DEAL_RULE.minDays ? <span className="text-fg-3"> ({DEAL_RULE.minDays} needed to call a deal)</span> : null}
        </>
      )}
    </p>
  );
}

function DealBox({ deal }: { deal: StoredDeal }) {
  return (
    <div className="mt-3 border-t border-line pt-3 text-sm">
      <p>
        <DealTag />{" "}
        <span className="text-fg-2">
          <DealReason deal={deal} />
        </span>
      </p>
      <dl className="mt-2 grid grid-cols-2 gap-x-4 gap-y-3 sm:grid-cols-4">
        <div>
          <dt className="text-xs text-fg-3">{deal.upTo > deal.from ? "Up to" : "At"}</dt>
          <dd className="mt-0.5 text-base">
            <Money copper={deal.upTo} pad={false} />
          </dd>
        </div>
        <div>
          <dt className="text-xs text-fg-3">All of them</dt>
          <dd className="mt-0.5 text-base">
            <LotCost units={deal.units} cost={deal.cost} />
          </dd>
        </div>
        <div>
          <dt className="text-xs text-fg-3">{deal.kind === "vendor" ? "Gain at a vendor" : `Gain after the ${AUCTION_CUT_PERCENT}% cut`}</dt>
          <dd className="mt-0.5 text-base">
            <Gain copper={deal.gain} />
          </dd>
        </div>
      </dl>
    </div>
  );
}

function RangeNav({
  ranges,
  current,
  href,
}: {
  ranges: { days: number; label: string }[];
  current: number;
  href: (days: number) => string;
}) {
  return (
    <nav aria-label="Range">
      <ul className="flex gap-1 text-sm">
        {ranges.map((r) => (
          <li key={r.days}>
            <Link
              href={href(r.days)}
              aria-current={r.days === current ? "page" : undefined}
              className={`block rounded-md px-2 py-1 no-underline ${
                r.days === current ? "bg-surface-2 font-medium text-fg" : "text-fg-2 hover:bg-surface-2"
              }`}
            >
              {r.label}
            </Link>
          </li>
        ))}
      </ul>
    </nav>
  );
}

function RangeSpan({
  range,
  label,
}: {
  range: { lowest: { copper: number; at: Date } | null; highest: { copper: number; at: Date } | null };
  label: string;
}) {
  if (!range.lowest || !range.highest) return null;
  return (
    <dl className="mt-3 border-t border-line pt-3 text-sm">
      <dt className="text-xs text-fg-3">Lowest buyout, {label}</dt>
      <dd className="mt-0.5">
        <span title={formatDateTime(range.lowest.at)}>
          <Money copper={range.lowest.copper} pad={false} />
        </span>
        <span className="px-1.5 text-fg-3">to</span>
        <span title={formatDateTime(range.highest.at)}>
          <Money copper={range.highest.copper} pad={false} />
        </span>
      </dd>
    </dl>
  );
}

function PointTable({
  rows,
  timeLabel,
}: {
  rows: { at: Date; min: number | null; median: number | null; quantity: number }[];
  timeLabel: string;
}) {
  return (
    <table className="w-full text-sm">
      <thead className="border-b border-line">
        <tr>
          <th className={th}>{timeLabel}</th>
          <th className={`${th} text-right`}>Lowest</th>
          <th className={`${th} text-right`}>Median</th>
          <th className={`${th} hidden text-right sm:table-cell`}>Listed</th>
        </tr>
      </thead>
      <tbody className="divide-y divide-line">
        {rows.map((p) => (
          <tr key={p.at.toISOString()}>
            <td className={`${td} whitespace-nowrap text-fg-2`}>
              <time dateTime={p.at.toISOString()}>{formatDateTime(p.at)}</time>
            </td>
            <td className={`${td} text-right`}>
              <Money copper={p.min} />
            </td>
            <td className={`${td} text-right text-fg-2`}>
              <Money copper={p.median} />
            </td>
            <td className={`${td} num hidden text-right text-fg-2 sm:table-cell`}>{formatCount(p.quantity)}</td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}
