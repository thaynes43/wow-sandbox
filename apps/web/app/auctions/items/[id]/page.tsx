import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { db } from "@wow/db";
import { getItem, getItemHistory, getItemPrices } from "@wow/auctions";
import { formatCount, formatDateTime } from "@/lib/format";
import { requireViewer } from "@/lib/session";
import { ScanAge, SampleBadge } from "../../_components/badges";
import { ItemName } from "../../_components/item-name";
import { MarketSwitcher } from "../../_components/market-switcher";
import { Money } from "../../_components/money";
import { PriceChart } from "../../_components/price-chart";
import { param, resolveMarket } from "../../_lib/market";

export const dynamic = "force-dynamic";

const RANGES = [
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
  const item = id ? await getItem(db, id).catch(() => null) : null;
  return { title: item ? item.name : "Item" };
}

const th = "px-3 py-2 text-left text-xs font-medium uppercase tracking-wide text-fg-3";
const td = "px-3 py-2";

export default async function ItemPage({ params, searchParams }: { params: Params; searchParams: Search }) {
  const { id: rawId } = await params;
  const search = await searchParams;
  await requireViewer(`/auctions/items/${encodeURIComponent(rawId)}`);

  const id = parseId(rawId);
  const item = id ? await getItem(db, id) : null;
  if (!item) notFound();

  const { market, markets } = await resolveMarket(param(search.m));
  const requestedSuffix = Number(param(search.s) ?? NaN);
  const variant =
    item.variants.find((v) => v.suffixId === requestedSuffix) ??
    item.variants.find((v) => v.suffixId === 0) ??
    item.variants[0] ??
    null;
  const days = RANGES.find((r) => r.days === Number(param(search.d)))?.days ?? 30;

  const prices = market ? await getItemPrices(db, { itemId: item.id, marketId: market.id }) : [];
  const latest = variant ? (prices.find((p) => p.suffixId === variant.suffixId) ?? null) : null;
  const history =
    market && variant ? await getItemHistory(db, { itemId: item.id, suffixId: variant.suffixId, marketId: market.id, days }) : null;

  const href = (next: { m?: string; s?: number; d?: number }) => {
    const query = new URLSearchParams();
    const m = next.m ?? market?.slug;
    if (m) query.set("m", m);
    const s = next.s ?? variant?.suffixId;
    if (s) query.set("s", String(s));
    const d = next.d ?? days;
    if (d !== 30) query.set("d", String(d));
    const qs = query.toString();
    return `/auctions/items/${item.id}${qs ? `?${qs}` : ""}`;
  };

  const sample = latest?.source === "seed";
  const recent = history ? [...history.points].reverse().slice(0, 30) : [];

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
          <p className="mt-0.5 text-sm text-fg-3">Item {item.id}</p>
        </div>
        {market ? <MarketSwitcher markets={markets.map((m) => ({ slug: m.slug, label: m.label }))} current={market.slug} /> : null}
      </div>

      {item.variants.length > 1 ? (
        <nav aria-label="Variants" className="-mx-4 overflow-x-auto px-4">
          <ul className="flex gap-1.5">
            {item.variants.map((v) => {
              const current = v.suffixId === variant?.suffixId;
              return (
                <li key={v.suffixId}>
                  <Link
                    href={href({ s: v.suffixId })}
                    aria-current={current ? "page" : undefined}
                    className={`block whitespace-nowrap rounded-md border px-2.5 py-1 text-sm no-underline ${
                      current ? "border-line-strong bg-surface-2 font-medium text-fg" : "border-line text-fg-2 hover:bg-surface-2"
                    }`}
                  >
                    {v.suffixName ?? "No suffix"}
                  </Link>
                </li>
              );
            })}
          </ul>
        </nav>
      ) : null}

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
          <p className="mt-2 text-sm text-fg-2">Not listed in any scan of {market?.label ?? "this market"}.</p>
        )}
      </section>

      {history ? (
        <section aria-labelledby="history" className="rounded-lg border border-line bg-surface p-4">
          <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
            <h2 id="history" className="text-base font-medium">
              Price history
            </h2>
            <nav aria-label="Range">
              <ul className="flex gap-1 text-sm">
                {RANGES.map((r) => (
                  <li key={r.days}>
                    <Link
                      href={href({ d: r.days })}
                      aria-current={r.days === days ? "page" : undefined}
                      className={`block rounded-md px-2 py-1 no-underline ${
                        r.days === days ? "bg-surface-2 font-medium text-fg" : "text-fg-2 hover:bg-surface-2"
                      }`}
                    >
                      {r.label}
                    </Link>
                  </li>
                ))}
              </ul>
            </nav>
          </div>
          <PriceChart
            label={`Lowest and median buyout per scan over the last ${days} days. The scans table below lists the same values.`}
            points={history.points.map((p) => ({
              t: p.scannedAt.getTime(),
              min: p.minUnitBuyout,
              median: p.medianUnitBuyout,
              quantity: p.quantity,
            }))}
          />
          {history.range.lowest && history.range.highest ? (
            <dl className="mt-3 border-t border-line pt-3 text-sm">
              <dt className="text-xs text-fg-3">Lowest buyout, last {days} days</dt>
              <dd className="mt-0.5">
                <span title={formatDateTime(history.range.lowest.at)}>
                  <Money copper={history.range.lowest.copper} pad={false} />
                </span>
                <span className="px-1.5 text-fg-3">to</span>
                <span title={formatDateTime(history.range.highest.at)}>
                  <Money copper={history.range.highest.copper} pad={false} />
                </span>
              </dd>
            </dl>
          ) : null}
        </section>
      ) : null}

      {recent.length > 0 ? (
        <section aria-labelledby="scans" className="space-y-2">
          <h2 id="scans" className="text-base font-medium">
            Scans
          </h2>
          <div className="overflow-hidden rounded-lg border border-line bg-surface">
            <table className="w-full text-sm">
              <thead className="border-b border-line">
                <tr>
                  <th className={th}>Scanned</th>
                  <th className={`${th} text-right`}>Lowest</th>
                  <th className={`${th} text-right`}>Median</th>
                  <th className={`${th} hidden text-right sm:table-cell`}>Listed</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-line">
                {recent.map((p) => (
                  <tr key={p.scannedAt.toISOString()}>
                    <td className={`${td} whitespace-nowrap text-fg-2`}>
                      <time dateTime={p.scannedAt.toISOString()}>{formatDateTime(p.scannedAt)}</time>
                    </td>
                    <td className={`${td} text-right`}>
                      <Money copper={p.minUnitBuyout} />
                    </td>
                    <td className={`${td} text-right text-fg-2`}>
                      <Money copper={p.medianUnitBuyout} />
                    </td>
                    <td className={`${td} num hidden text-right text-fg-2 sm:table-cell`}>{formatCount(p.quantity)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          {history && history.points.length > recent.length ? (
            <p className="text-xs text-fg-3">
              The {recent.length} newest of {history.points.length} scans in this range.
            </p>
          ) : null}
        </section>
      ) : null}
    </div>
  );
}
