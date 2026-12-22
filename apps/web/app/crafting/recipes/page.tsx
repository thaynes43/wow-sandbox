import type { Metadata } from "next";
import Link from "next/link";
import { db } from "@wow/db";
import { AUCTION_CUT_PERCENT } from "@wow/auctions";
import { priceProfession, RECIPE_SOURCES, type Profession } from "@wow/crafting";
import { formatCount } from "@/lib/format";
import { requireViewer } from "@/lib/session";
import { BlizzardSource, SampleBadge, ScanAge } from "../../auctions/_components/badges";
import { MarketSwitcher } from "../../auctions/_components/market-switcher";
import { param, resolveMarket } from "../../auctions/_lib/market";
import { COLUMNS, Crafts } from "../_components/crafts";
import { Picker } from "../_components/picker";
import { CraftingTabs } from "../_components/tabs";
import { choiceQuery, parseChoice, type Choice, type Sort } from "../_lib/choice";

export const dynamic = "force-dynamic";
export const metadata: Metadata = { title: "All recipes" };

const PAGE_SIZE = 50;

export default async function RecipesPage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const params = await searchParams;
  const choice = parseChoice(params);
  await requireViewer(`/crafting/recipes${choiceQuery(choice, param(params.m))}`);
  const { market, markets } = await resolveMarket(param(params.m));

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h1 className="text-2xl font-semibold tracking-tight">Crafting</h1>
        {market ? <MarketSwitcher markets={markets.map((m) => ({ slug: m.slug, label: m.label }))} current={market.slug} /> : null}
      </div>
      <CraftingTabs current="recipes" market={market?.slug} />
      {market ? (
        <Picker choice={choice} market={market.slug}>
          {choice.profession ? (
            <Results choice={choice} profession={choice.profession} market={market} />
          ) : (
            <p className="text-sm text-fg-2">Choose a profession to see its recipes.</p>
          )}
        </Picker>
      ) : (
        <p className="text-sm text-fg-2">No markets yet.</p>
      )}
      <Sources />
    </div>
  );
}

async function Results({ choice, profession, market }: { choice: Choice; profession: Profession; market: { id: number; slug: string } }) {
  const { crafts, asOf, sources } = await priceProfession(db, market.id, { ...choice, profession });
  const pages = Math.max(1, Math.ceil(crafts.length / PAGE_SIZE));
  const page = Math.min(choice.page, pages);
  const shown = crafts.slice((page - 1) * PAGE_SIZE, page * PAGE_SIZE);
  const href = (next: Partial<Choice>) => `/crafting/recipes${choiceQuery({ ...choice, page: 1, ...next }, market.slug)}`;

  return (
    <section aria-labelledby="recipes" className="space-y-2">
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
        <h2 id="recipes" className="text-base font-medium">
          {formatCount(crafts.length)} {crafts.length === 1 ? "recipe" : "recipes"}
        </h2>
        {sources.includes("blizzard") ? <BlizzardSource /> : null}
        {sources.includes("seed") ? <SampleBadge /> : null}
        <span className="text-xs text-fg-3 sm:ml-auto">
          {asOf ? (
            <>
              Asking prices from <ScanAge at={asOf} prefix="" />, margin after the {AUCTION_CUT_PERCENT}% cut
            </>
          ) : (
            "No auction prices for this market yet"
          )}
        </span>
      </div>
      <div className="overflow-hidden rounded-lg border border-line bg-surface">
        <SortBar sort={choice.sort} href={href} />
        <Crafts crafts={shown} market={market.slug} />
      </div>
      {pages > 1 ? (
        <nav aria-label="Pages" className="flex items-center justify-between gap-3 text-sm">
          {page > 1 ? <Link href={href({ page: page - 1 })}>Previous</Link> : <span className="text-fg-3">Previous</span>}
          <span className="num text-fg-2">
            {page} of {pages}
          </span>
          {page < pages ? <Link href={href({ page: page + 1 })}>Next</Link> : <span className="text-fg-3">Next</span>}
        </nav>
      ) : null}
    </section>
  );
}

const th = "text-xs font-medium uppercase tracking-wide text-fg-3";

/** The column heads of a wide screen, and what to sort by. */
function SortBar({ sort, href }: { sort: Sort; href: (next: Partial<Choice>) => string }) {
  const by = (key: Sort, label: string) => (
    <Link
      href={href({ sort: key })}
      scroll={false}
      aria-current={sort === key ? "true" : undefined}
      className={`rounded px-1.5 py-0.5 text-xs font-medium no-underline ${sort === key ? "bg-surface-2 text-fg" : "text-link hover:underline"}`}
    >
      {label}
    </Link>
  );
  return (
    <div className={`border-b border-line px-3 py-2 sm:grid sm:items-center sm:gap-x-3 ${COLUMNS}`}>
      <div className="flex flex-wrap items-center gap-1" role="group" aria-label="Sort by">
        <span className={`${th} mr-1`}>Sort</span>
        {by("margin", "Margin")}
        {by("percent", "Margin per cost")}
        {by("name", "Name")}
      </div>
      {["Materials", "Sells for", "Margin"].map((label) => (
        <span key={label} aria-hidden className={`${th} hidden text-right sm:block`}>
          {label}
        </span>
      ))}
    </div>
  );
}

function Sources() {
  const { game, att } = RECIPE_SOURCES;
  return (
    <p className="text-xs text-fg-3">
      Recipes from game build {game.build} ({game.dated}), read through{" "}
      <a href={game.url} target="_blank" rel="noreferrer">
        wago.tools
      </a>
      . Where they are learned from{" "}
      <a href={att.url} target="_blank" rel="noreferrer">
        {att.name}
      </a>{" "}
      ({att.dated}).
    </p>
  );
}
