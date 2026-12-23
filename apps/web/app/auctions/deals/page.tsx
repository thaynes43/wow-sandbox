import type { Metadata } from "next";
import { db } from "@wow/db";
import { AUCTION_CUT_PERCENT, countPriceDays, DEAL_RULE, listAuctionCategories, listDeals, watchedItems, type MarketSummary } from "@wow/auctions";
import { formatCount } from "@/lib/format";
import { requireViewer } from "@/lib/session";
import { AuctionsNav } from "../_components/auctions-nav";
import { BlizzardSource, ScanAge } from "../_components/badges";
import { BrowseForm } from "../_components/browse-form";
import { DealTable } from "../_components/deal-table";
import { FilterChips } from "../_components/filter-chips";
import { MarketSwitcher } from "../_components/market-switcher";
import { Pager } from "../_components/pager";
import { UnknownNote } from "../_components/unknown-note";
import { DEAL_SORT_KEYS, DEAL_SORT_OPTIONS, filterCount, parseView, viewQuery, type DealSortKey, type Params, type Sort, type View } from "../_lib/browse";
import { categoryOptions } from "../_lib/categories";
import { param, resolveMarket } from "../_lib/market";

export const dynamic = "force-dynamic";
export const metadata: Metadata = { title: "Deals" };

const FIRST_SORT: Sort<DealSortKey> = { by: "gain", descending: true };

export default async function DealsPage({ searchParams }: { searchParams: Promise<Params> }) {
  const params = await searchParams;
  const view = parseView(params, DEAL_SORT_KEYS);
  const viewer = await requireViewer(`/auctions/deals${viewQuery(view, param(params.m))}`);
  const { market, markets } = await resolveMarket(param(params.m));

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h1 className="text-2xl font-semibold tracking-tight">Deals</h1>
        {market ? <MarketSwitcher markets={markets.map((m) => ({ slug: m.slug, label: m.label }))} current={market.slug} /> : null}
      </div>
      {market ? <AuctionsNav current="deals" market={market.slug} /> : null}
      {market?.latestBlizzardAt ? <Deals market={market} view={view} userId={viewer.userId} /> : <p className="text-sm text-fg-2">No prices for this market yet.</p>}
    </div>
  );
}

async function Deals({ market, view, userId }: { market: MarketSummary; view: View<DealSortKey>; userId: string }) {
  const sort = view.sort ?? FIRST_SORT;
  const [result, { categories, uncategorized }, watched, days] = await Promise.all([
    listDeals(db, {
      marketId: market.id,
      sort,
      page: view.page,
      filters: {
        query: view.q,
        category: view.category,
        qualities: view.qualities,
        levelMin: view.minLevel,
        levelMax: view.maxLevel,
        priceMin: view.minPrice,
        priceMax: view.maxPrice,
        kind: view.kind,
        gainMin: view.minGain,
        costMax: view.maxCost,
      },
    }),
    listAuctionCategories(db, market.id),
    watchedItems(db, { userId, marketId: market.id }),
    countPriceDays(db, market.id),
  ]);
  if (!result) return <p className="text-sm text-fg-2">No prices for this market yet.</p>;

  const link = (next: Partial<View<DealSortKey>>) => `/auctions/deals${viewQuery({ ...view, page: 1, ...next }, market.slug)}`;
  const filters = filterCount(view);
  return (
    <>
      <BrowseForm
        list="deals"
        market={market.slug}
        view={view}
        sort={sort}
        sortOptions={DEAL_SORT_OPTIONS}
        categories={categoryOptions(categories, uncategorized, false)}
        canCompare={false}
        active={filters}
      />
      <section aria-labelledby="deals" className="space-y-2">
        <FilterChips view={view} categories={categories} link={link} price="Price each" />
        <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
          <h2 id="deals" className="text-base font-medium" aria-live="polite">
            {result.total === 1 ? "1 deal" : `${formatCount(result.total)} deals`}
          </h2>
          <span className="text-sm text-fg-2">
            <ScanAge at={result.snapshot.dataAt} prefix="" />
          </span>
          <BlizzardSource />
          <span className="text-xs text-fg-3 sm:ml-auto">Asking prices per unit, not sales</span>
        </div>
        {days < DEAL_RULE.minDays ? (
          <p className="text-sm text-fg-2">
            {days} of {DEAL_RULE.minDays} days of prices so far. Before that, nothing is compared with its usual price.
          </p>
        ) : null}
        {result.rows.length > 0 ? (
          <DealTable
            rows={result.rows}
            sort={sort}
            market={market.slug}
            watched={watched}
            itemHref={(id, suffixId) => `/auctions/items/${id}?m=${market.slug}${suffixId ? `&s=${suffixId}` : ""}`}
            sortHref={(next) => link({ sort: next })}
          />
        ) : (
          <p className="text-sm text-fg-2">{filters > 0 || view.q ? "No deal matches." : "No deals right now."}</p>
        )}
        <UnknownNote count={result.unknown} view={view} href={link({ category: "none", minLevel: null, maxLevel: null })} />
        <Pager page={result.page} pages={result.pages} href={(page) => link({ page })} />
        {result.rows.length > 0 ? (
          <p className="text-xs text-fg-3">
            Gain is what selling all of them at their worth would leave, after the {AUCTION_CUT_PERCENT}% auction house cut. A vendor takes no cut.
          </p>
        ) : null}
      </section>
    </>
  );
}
