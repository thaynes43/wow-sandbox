import type { Metadata } from "next";
import Link from "next/link";
import { db } from "@wow/db";
import {
  browseAuctions,
  getNewestComparison,
  listAuctionCategories,
  rankingRule,
  searchItems,
  watchedItems,
  type MarketSummary,
} from "@wow/auctions";
import { formatCount, formatDateTime } from "@/lib/format";
import { requireViewer } from "@/lib/session";
import { AuctionsNav } from "./_components/auctions-nav";
import { BlizzardSource, ScanAge } from "./_components/badges";
import { BrowseForm } from "./_components/browse-form";
import { BrowseTable } from "./_components/browse-table";
import { FilterChips } from "./_components/filter-chips";
import { ItemName } from "./_components/item-name";
import { tip } from "./_components/item-tip";
import { MarketSwitcher } from "./_components/market-switcher";
import { Pager } from "./_components/pager";
import { LatestScanTable, SearchResults } from "./_components/scan-tables";
import { UnknownNote } from "./_components/unknown-note";
import { categoryOptions } from "./_lib/categories";
import { filterCount, parseView, SORT_OPTIONS, viewQuery, type Params, type Sort, type View } from "./_lib/browse";
import { param, resolveMarket } from "./_lib/market";

export const dynamic = "force-dynamic";
export const metadata: Metadata = { title: "Auctions" };

/**
 * The first view, when the URL names no order: what got cheaper since
 * yesterday, because that is what someone can act on at the auction house.
 * Until there is a day-old snapshot to compare with, the most listed items.
 */
const firstSort = (canCompare: boolean): Sort => (canCompare ? { by: "change", descending: false } : { by: "listed", descending: true });

export default async function AuctionsPage({ searchParams }: { searchParams: Promise<Params> }) {
  const params = await searchParams;
  const view = parseView(params);
  const askedScans = param(params.src) === "scan";
  const viewer = await requireViewer(askedScans ? `/auctions?src=scan${view.q ? `&q=${encodeURIComponent(view.q)}` : ""}` : `/auctions${viewQuery(view, param(params.m))}`);
  const { market, markets } = await resolveMarket(param(params.m));
  const fromScans = market !== null && market.latestScanAt !== null && (market.latestBlizzardAt === null || askedScans);

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h1 className="text-2xl font-semibold tracking-tight">Auctions</h1>
        <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
          <Link href="/auctions/upload" className="text-sm">
            Upload a scan
          </Link>
          {market ? <MarketSwitcher markets={markets.map((m) => ({ slug: m.slug, label: m.label }))} current={market.slug} /> : null}
        </div>
      </div>
      {market?.latestBlizzardAt ? <AuctionsNav current="browse" market={market.slug} /> : null}
      {market?.latestBlizzardAt && market.latestScanAt ? <SourceNav market={market} fromScans={fromScans} /> : null}
      {!market ? (
        <p className="text-sm text-fg-2">No markets yet.</p>
      ) : fromScans ? (
        <Scans market={market} query={view.q} />
      ) : market.latestBlizzardAt ? (
        <Browser market={market} view={view} userId={viewer.userId} />
      ) : (
        <p className="text-sm text-fg-2">No prices for this market yet.</p>
      )}
    </div>
  );
}

const itemHref = (market: MarketSummary) => (id: number, suffixId?: number) =>
  `/auctions/items/${id}?m=${market.slug}${suffixId ? `&s=${suffixId}` : ""}`;

function SourceNav({ market, fromScans }: { market: MarketSummary; fromScans: boolean }) {
  const sources = [
    { label: "Blizzard", href: `/auctions?m=${market.slug}`, current: !fromScans },
    { label: "Latest scan", href: `/auctions?m=${market.slug}&src=scan`, current: fromScans },
  ];
  return (
    <nav aria-label="Source">
      <ul className="flex gap-1 text-sm">
        {sources.map((s) => (
          <li key={s.label}>
            <Link
              href={s.href}
              aria-current={s.current ? "page" : undefined}
              className={`block rounded-md px-2.5 py-1 no-underline ${s.current ? "bg-surface-2 font-medium text-fg" : "text-fg-2 hover:bg-surface-2"}`}
            >
              {s.label}
            </Link>
          </li>
        ))}
      </ul>
    </nav>
  );
}

async function Browser({ market, view: asked, userId }: { market: MarketSummary; view: View; userId: string }) {
  const [comparison, { categories, uncategorized }, watched] = await Promise.all([
    getNewestComparison(db, market.id),
    listAuctionCategories(db, market.id),
    watchedItems(db, { userId, marketId: market.id }),
  ]);
  const canCompare = comparison !== null;
  // Without a comparison there is no change to sort or filter by.
  const view: View = canCompare ? asked : { ...asked, minChange: null, sort: asked.sort?.by === "change" ? null : asked.sort };
  const askedForChange = !canCompare && (asked.minChange !== null || asked.sort?.by === "change");
  const sort = view.sort ?? firstSort(canCompare);
  const result = await browseAuctions(db, {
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
      quantityMin: view.minListed,
      changeMin: view.minChange,
    },
  });
  if (!result) return <p className="text-sm text-fg-2">No prices for this market yet.</p>;

  const link = (next: Partial<View>) => `/auctions${viewQuery({ ...view, page: 1, ...next }, market.slug)}`;
  const toItem = itemHref(market);
  return (
    <>
      <BrowseForm
        market={market.slug}
        view={view}
        sort={sort}
        sortOptions={SORT_OPTIONS.filter((o) => canCompare || !o.needsComparison)}
        categories={categoryOptions(categories, uncategorized)}
        canCompare={canCompare}
        active={filterCount(view)}
      />
      <section aria-labelledby="items" className="space-y-2">
        <FilterChips view={view} categories={categories} link={link} />
        {askedForChange ? <p className="text-sm text-fg-2">No prices from about a day ago to compare with yet.</p> : null}
        <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
          <h2 id="items" className="text-base font-medium" aria-live="polite">
            {result.total === 1 ? "1 item" : `${formatCount(result.total)} items`}
          </h2>
          <span className="text-sm text-fg-2">
            <ScanAge at={result.snapshot.dataAt} prefix="" />
          </span>
          <BlizzardSource />
          <span className="text-xs text-fg-3 sm:ml-auto">Asking prices per unit</span>
        </div>
        {result.rows.length > 0 ? (
          <BrowseTable
            result={result}
            sort={sort}
            market={market.slug}
            watched={watched}
            itemHref={toItem}
            sortHref={(next) => link({ sort: next })}
          />
        ) : (
          <p className="text-sm text-fg-2">Nothing listed matches.</p>
        )}
        <UnknownNote count={result.unknown} view={view} href={link({ category: "none", minLevel: null, maxLevel: null })} />
        <Pager page={result.page} pages={result.pages} href={(page) => link({ page })} />
        {result.rows.length > 0 ? (
          <p className="text-xs text-fg-3">
            {result.comparison ? `Change since ${formatDateTime(result.comparison.dataAt)}. ` : ""}
            {rankingRule(result.comparison !== null)}
          </p>
        ) : null}
        {view.q && result.page === result.pages ? <NotListed query={view.q} marketId={market.id} href={toItem} /> : null}
      </section>
    </>
  );
}

/** Items that match the search but are not on the auction house right now. */
async function NotListed({ query, marketId, href }: { query: string; marketId: number; href: (id: number) => string }) {
  const hits = (await searchItems(db, { query, marketId, limit: 50 })).filter((hit) => hit.blizzardDataAt === null).slice(0, 10);
  if (hits.length === 0) return null;
  return (
    <p className="text-sm text-fg-2">
      Not listed right now:{" "}
      {hits.map((hit, i) => (
        <span key={hit.id}>
          {i > 0 ? ", " : ""}
          <Link href={href(hit.id)} {...tip(hit.id)} className="no-underline hover:underline">
            <ItemName name={hit.name} quality={hit.quality} />
          </Link>
        </span>
      ))}
    </p>
  );
}

function Scans({ market, query }: { market: MarketSummary; query: string }) {
  return (
    <>
      <form method="get" action="/auctions" role="search" className="flex gap-2">
        <input type="hidden" name="m" value={market.slug} />
        {market.latestBlizzardAt ? <input type="hidden" name="src" value="scan" /> : null}
        <label htmlFor="q" className="sr-only">
          Item name or id
        </label>
        <input
          id="q"
          name="q"
          type="search"
          defaultValue={query}
          placeholder="Item name or id"
          autoComplete="off"
          maxLength={64}
          className="min-w-0 flex-1 rounded-md border border-line bg-surface px-3 py-2 text-base text-fg placeholder:text-fg-3 sm:text-sm"
        />
        <button type="submit" className="rounded-md bg-button px-4 py-2 text-sm font-medium text-button-fg hover:opacity-90">
          Search
        </button>
      </form>
      {query ? (
        <SearchResults
          query={query}
          marketId={market.id}
          blizzardAt={market.latestBlizzardAt}
          hasScans
          sample={market.latestScanSource === "seed"}
          itemHref={itemHref(market)}
        />
      ) : (
        <LatestScanTable marketId={market.id} itemHref={itemHref(market)} />
      )}
    </>
  );
}
