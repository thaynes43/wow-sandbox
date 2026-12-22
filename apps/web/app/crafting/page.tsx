import type { ReactNode } from "react";
import type { Metadata } from "next";
import Link from "next/link";
import { redirect } from "next/navigation";
import { db } from "@wow/db";
import { AUCTION_CUT_PERCENT } from "@wow/auctions";
import {
  DEEP_MARKET_AUCTIONS,
  findRecipe,
  gatherKindsOf,
  getOwnCrafts,
  LISTED_PER_SOLD,
  MIN_ADDS_PERCENT,
  MODES,
  nameUnrecorded,
  recommendNow,
  type Crafter,
  type Mode,
  type RecommendNow,
} from "@wow/crafting";
import { formatCount } from "@/lib/format";
import { requireViewer } from "@/lib/session";
import { BlizzardSource, SampleBadge, ScanAge } from "../auctions/_components/badges";
import { MarketSwitcher } from "../auctions/_components/market-switcher";
import { Money } from "../auctions/_components/money";
import { param, resolveMarket } from "../auctions/_lib/market";
import { GatherToggles } from "./_components/gather-toggles";
import { Picks, RawSales } from "./_components/picks";
import { Professions } from "./_components/professions";
import { CraftingTabs } from "./_components/tabs";
import { choiceQuery, parseChoice } from "./_lib/choice";
import { AMOUNTS, parsePlanChoice, planQuery, type PlanChoice, type Way } from "./_lib/plan-choice";

export const dynamic = "force-dynamic";
export const metadata: Metadata = { title: "Crafting" };

const SHOWN = 10;

const WAY_OF: Record<Mode, Way> = { farm_all: "farm-all", farm_some: "farm-some", buy_all: "buy-all" };
const TITLES: Record<Mode, string> = { farm_all: "Farm everything", farm_some: "Farm some, buy the rest", buy_all: "Buy everything" };

export default async function CraftingPage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const params = await searchParams;
  // The recipe list used to live here, with its choice in ?p=.
  if (params.p !== undefined) redirect(`/crafting/recipes${choiceQuery(parseChoice(params), param(params.m))}`);
  const choice = parsePlanChoice(params);
  const viewer = await requireViewer(`/crafting${planQuery(choice, param(params.m))}`);
  const { market, markets } = await resolveMarket(param(params.m));
  const crafter = await getOwnCrafts(db, viewer.userId);

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h1 className="text-2xl font-semibold tracking-tight">Crafting</h1>
        {market ? <MarketSwitcher markets={markets.map((m) => ({ slug: m.slug, label: m.label }))} current={market.slug} /> : null}
      </div>
      <CraftingTabs current="gold" market={market?.slug} />
      {/* Saving redraws it, closed and with the new values. */}
      <Professions
        key={JSON.stringify(crafter.professions)}
        saved={crafter.professions}
        recipes={crafter.recipes.map((id) => ({ id, name: findRecipe(id)!.name })).sort((a, b) => a.name.localeCompare(b.name))}
      />
      {!market ? (
        <p className="text-sm text-fg-2">No markets yet.</p>
      ) : crafter.professions.length === 0 ? (
        <p className="text-sm text-fg-2">Save your professions to see what is worth making.</p>
      ) : (
        <Plans crafter={crafter} choice={choice} market={market} />
      )}
    </div>
  );
}

async function Plans({ crafter, choice, market }: { crafter: Crafter; choice: PlanChoice; market: { id: number; slug: string } }) {
  const kinds = gatherKindsOf(crafter);
  const now = await recommendNow(db, market.id, crafter, { crafts: choice.crafts, gather: kinds.filter((k) => !choice.without.includes(k)) });
  const best = (mode: Mode) => now.modes[mode].ready[0]?.adds ?? 0;
  const mode = MODES.find((m) => WAY_OF[m] === choice.way) ?? MODES.reduce((a, b) => (best(b) > best(a) ? b : a));
  const href = (next: Partial<PlanChoice>) => `/crafting${planQuery({ ...choice, way: WAY_OF[mode], ...next }, market.slug)}`;

  return (
    <div className="space-y-6">
      <div className="space-y-3">
        <nav aria-label="Ways to make gold">
          <ul className="grid grid-cols-3 gap-2">
            {MODES.map((m) => (
              <li key={m}>
                <Link
                  href={href({ way: WAY_OF[m] })}
                  scroll={false}
                  aria-current={m === mode ? "true" : undefined}
                  className={`flex h-full flex-col justify-between gap-1 rounded-lg border px-3 py-2.5 text-sm no-underline ${m === mode ? "border-(--button) bg-surface ring-1 ring-(--button)" : "border-line bg-surface hover:border-line-strong"}`}
                >
                  <span className={m === mode ? "font-medium text-fg" : "text-fg-2"}>{TITLES[m]}</span>
                  <span className="text-xs text-fg-3">
                    {best(m) > 0 ? (
                      <>
                        up to <Money copper={best(m)} pad={false} />
                      </>
                    ) : (
                      "nothing now"
                    )}
                  </span>
                </Link>
              </li>
            ))}
          </ul>
        </nav>
        <div className="flex flex-wrap items-center gap-x-8 gap-y-2">
          <div role="group" aria-label="How many of each" className="flex items-center gap-1 text-sm">
            <span className="mr-1 text-fg-2">Make</span>
            {AMOUNTS.map((n) => (
              <Link
                key={n}
                href={href({ crafts: n })}
                scroll={false}
                aria-current={n === choice.crafts ? "true" : undefined}
                className={`num rounded-md border px-3 py-1 no-underline ${n === choice.crafts ? "border-line-strong bg-surface-2 font-medium text-fg" : "border-line text-fg-2 hover:bg-surface-2"}`}
              >
                {n}
              </Link>
            ))}
          </div>
          {mode === "buy_all" ? null : <GatherToggles kinds={kinds} choice={{ ...choice, way: WAY_OF[mode] }} market={market.slug} />}
        </div>
      </div>
      <Results now={now} mode={mode} market={market.slug} />
      <p className="text-sm text-fg-2">
        Every recipe:{" "}
        {crafter.professions.map((p, i) => (
          <span key={p.profession}>
            {i > 0 ? ", " : ""}
            <Link href={`/crafting/recipes${choiceQuery(parseChoice({ p: p.profession.toLowerCase().replaceAll(" ", "-"), skill: String(p.skill) }), market.slug)}`}>{p.profession}</Link>
          </span>
        ))}
      </p>
    </div>
  );
}

async function Results({ now, mode, market }: { now: RecommendNow; mode: Mode; market: string }) {
  const { ready, toLearn, sellAsIs, tooFewListed } = now.modes[mode];
  const [mine, others] = [ready.slice(0, SHOWN), toLearn.slice(0, SHOWN)];
  const shared = { mode, market, names: await nameUnrecorded(db, [...mine, ...others]), batches: (r: { recipe: (typeof ready)[number]["recipe"] }) => now.batches(mode, r.recipe) };

  return (
    <>
      <Section
        title="Worth making"
        aside={
          <>
            {now.sources.includes("blizzard") ? <BlizzardSource /> : null}
            {now.sources.includes("seed") ? <SampleBadge /> : null}
            <span className="text-xs text-fg-3 sm:ml-auto">
              {now.asOf ? (
                <>
                  Asking prices from <ScanAge at={now.asOf} prefix="" />, after the {AUCTION_CUT_PERCENT}% cut
                </>
              ) : (
                "No auction prices for this market yet"
              )}
            </span>
          </>
        }
      >
        {mine.length > 0 ? <Picks picks={mine} {...shared} /> : <p className="rounded-lg border border-line bg-surface px-4 py-6 text-sm text-fg-2">{nothing(mode, toLearn.length)}</p>}
        <p className="text-xs text-fg-3">
          {mode === "buy_all" ? "Biggest gain first. " : "Ordered by what crafting adds to what your materials would sell for. "}
          Left out: fewer than {DEEP_MARKET_AUCTIONS} auctions, fewer than {LISTED_PER_SOLD} listed for each one you&apos;d sell, or under {MIN_ADDS_PERCENT}% gain
          {tooFewListed > 0 ? ` (${formatCount(tooFewListed)} have too few listed)` : ""}.
        </p>
      </Section>
      {others.length > 0 ? (
        <Section title="With a recipe you don't have">
          <Picks picks={others} {...shared} />
        </Section>
      ) : null}
      {sellAsIs.length > 0 ? (
        <Section title="Better sold as they are">
          <RawSales sales={sellAsIs.slice(0, SHOWN)} market={market} />
          <p className="text-xs text-fg-3">Nothing you can make adds to these. How long they take to gather is not known here.</p>
        </Section>
      ) : null}
    </>
  );
}

function nothing(mode: Mode, toLearn: number): string {
  if (mode === "farm_all") return "Nothing you can make is worth farming everything for.";
  if (mode === "farm_some") return "Nothing you can make gains from buying the rest.";
  return toLearn > 0 ? "Nothing gains with the recipes you have." : "Nothing gains at these prices.";
}

function Section({ title, aside, children }: { title: string; aside?: ReactNode; children: ReactNode }) {
  return (
    <section className="space-y-2">
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
        <h2 className="text-base font-medium">{title}</h2>
        {aside}
      </div>
      {children}
    </section>
  );
}
