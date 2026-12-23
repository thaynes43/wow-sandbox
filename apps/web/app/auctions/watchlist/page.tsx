import type { Metadata } from "next";
import Link from "next/link";
import type { ReactNode } from "react";
import { db } from "@wow/db";
import { listMarkets, listWatches, namedHits, shownWatches, variantLabel, WATCH_LIMITS, type Watch } from "@wow/auctions";
import { formatCount } from "@/lib/format";
import { requireViewer } from "@/lib/session";
import { AuctionsNav } from "../_components/auctions-nav";
import { BlizzardSource, ScanAge } from "../_components/badges";
import { DealReason, LotCost } from "../_components/deal-tag";
import { ItemName } from "../_components/item-name";
import { tip, TipButton } from "../_components/item-tip";
import { Money } from "../_components/money";
import { WatchForm } from "../_components/watch-form";
import { param, resolveMarket } from "../_lib/market";
import { Alerts } from "./_components/alerts";
import { MarkSeen } from "./_components/mark-seen";

export const dynamic = "force-dynamic";
export const metadata: Metadata = { title: "Watchlist" };

export default async function WatchlistPage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const viewer = await requireViewer("/auctions/watchlist");
  const params = await searchParams;
  // The viewer's whole list, whatever market it is in: the mark in the header counts all of it.
  const [{ market }, markets, watches] = await Promise.all([
    resolveMarket(param(params.m)),
    listMarkets(db),
    listWatches(db, { userId: viewer.userId }),
  ]);
  const marketOf = new Map(markets.map((m) => [m.id, m]));
  const severalMarkets = new Set(watches.map((w) => w.marketId)).size > 1;
  const now = watches.filter((w) => w.hits.length > 0);
  const waiting = watches.filter((w) => w.hits.length === 0);
  const newest = watches.reduce<Date | null>((at, w) => (w.dataAt && (!at || w.dataAt > at) ? w.dataAt : at), null);
  const list = (rows: Watch[]) => (
    <ul className="divide-y divide-line overflow-hidden rounded-lg border border-line bg-surface">
      {rows.map((w) => {
        const place = marketOf.get(w.marketId);
        return place ? <Row key={w.id} watch={w} market={place.slug} marketLabel={severalMarkets ? place.label : null} /> : null;
      })}
    </ul>
  );

  return (
    <div className="space-y-5">
      <h1 className="text-2xl font-semibold tracking-tight">Watchlist</h1>
      {market ? <AuctionsNav current="watchlist" market={market.slug} /> : null}
      {param(params.full) === "1" ? (
        <p role="alert" className="text-sm text-danger">
          A watchlist holds {WATCH_LIMITS.perPerson} items. Remove one first.
        </p>
      ) : null}
      {watches.length === 0 ? (
        <p className="text-sm text-fg-2">Nothing here yet. The star beside an item puts it on this list, which only you can see.</p>
      ) : (
        <>
          <section aria-labelledby="now" className="space-y-2">
            <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
              <h2 id="now" className="text-base font-medium">
                {now.length > 0 ? `Buy now (${formatCount(now.length)})` : "Nothing to buy right now"}
              </h2>
              {newest ? (
                <span className="text-sm text-fg-2">
                  <ScanAge at={newest} prefix="" />
                </span>
              ) : null}
              <BlizzardSource />
              <span className="text-xs text-fg-3 sm:ml-auto">Asking prices per unit, not sales</span>
            </div>
            {now.length > 0 ? list(now) : null}
          </section>
          {waiting.length > 0 ? (
            <section aria-labelledby="waiting" className="space-y-2">
              <h2 id="waiting" className="text-base font-medium">
                Waiting ({formatCount(waiting.length)})
              </h2>
              {list(waiting)}
            </section>
          ) : null}
          <MarkSeen shown={shownWatches(watches)} />
        </>
      )}
      <Alerts userId={viewer.userId} watching={watches.length > 0} />
    </div>
  );
}

function Row({ watch: w, market, marketLabel }: { watch: Watch; market: string; marketLabel: string | null }) {
  // Where buying it is: the variant that qualifies, else the one watched.
  const best = w.deal?.suffixId ?? w.hits[0]?.suffixId ?? w.suffixId ?? 0;
  const href = `/auctions/items/${w.itemId}?m=${market}${best ? `&s=${best}` : ""}`;
  const variant = w.suffixId !== null && w.suffixId !== 0 ? (w.suffixName ?? variantLabel(w.suffixId, null)) : null;
  const lowest = w.lowest;
  return (
    <li className="px-3 py-2.5 text-sm">
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0">
          <Link href={href} {...tip(w.itemId, best !== 0)} className="no-underline hover:underline">
            <ItemName name={w.name} quality={w.quality} suffix={variant} className={w.nameKnown ? "font-medium" : "text-fg-2"} />
          </Link>
          <TipButton id={w.itemId} name={w.name} bonus={best !== 0} className="-my-2 align-middle" />
          {w.isNew ? <span className="ml-2 rounded bg-button px-1.5 py-0.5 text-xs font-medium text-button-fg">New</span> : null}
          <Small>
            {w.target === null ? "Any deal" : <>At <Money copper={w.target} pad={false} /> or less</>}
            {marketLabel ? ` · ${marketLabel}` : ""}
          </Small>
          {w.deal ? (
            <Small>
              <DealReason deal={w.deal} />
            </Small>
          ) : null}
          {w.hits.length > 1 ? <Variants watch={w} /> : null}
        </div>
        <div className="shrink-0 text-right">
          {lowest ? <Money copper={w.deal?.from ?? lowest.unitPrice} pad={false} className={w.hits.length > 0 ? "font-semibold" : ""} /> : <span className="text-fg-3">Not listed</span>}
          {w.deal || w.atTarget ? (
            <Small strong>
              <LotCost {...(w.deal ?? w.atTarget!)} />
            </Small>
          ) : lowest ? (
            <Small>lowest now</Small>
          ) : null}
        </div>
      </div>
      <details className="mt-1">
        <summary className="w-fit cursor-pointer text-xs text-fg-3 hover:text-fg-2">Change</summary>
        <div className="pt-2">
          <WatchForm market={market} itemId={w.itemId} suffixId={w.suffixId} watch={{ target: w.target }} />
        </div>
      </details>
    </li>
  );
}

/** Each variant that qualifies, where several do. The list counts as seen, so it has to name them. */
function Variants({ watch }: { watch: Watch }) {
  const named = namedHits(watch);
  const more = watch.hits.length - named.length;
  const fresh = named.filter((hit) => hit.isNew);
  const before = named.filter((hit) => !hit.isNew);
  const lines = [
    { label: "New:", hits: fresh },
    { label: "Seen before:", hits: before },
  ].filter((line) => line.hits.length > 0);
  return lines.map(({ label, hits }, i) => (
    <ul key={label} className="mt-0.5 flex flex-wrap gap-x-3 text-xs text-fg-2">
      {lines.length > 1 ? <li className="font-medium text-fg">{label}</li> : null}
      {hits.map((hit) => (
        <li key={hit.suffixId}>
          {variantLabel(hit.suffixId, hit.suffixName)} <Money copper={hit.unitPrice} pad={false} />
        </li>
      ))}
      {more > 0 && i === lines.length - 1 ? <li className="text-fg-3">{formatCount(more)} more</li> : null}
    </ul>
  ));
}

function Small({ children, strong = false }: { children: ReactNode; strong?: boolean }) {
  return <span className={`block text-xs ${strong ? "text-fg-2" : "text-fg-3"}`}>{children}</span>;
}
