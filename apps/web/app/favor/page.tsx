import type { Metadata } from "next";
import { db } from "@wow/db";
import { getRewardDetails, planForMarket, rewardLines } from "@wow/favor";
import { requireViewer } from "@/lib/session";
import { MarketSwitcher } from "../auctions/_components/market-switcher";
import { param, resolveMarket } from "../auctions/_lib/market";
import { Chooser } from "./_components/chooser";
import { Crates } from "./_components/crates";
import { Plan } from "./_components/plan";
import { choiceQuery, parseChoice } from "./_lib/choice";

export const dynamic = "force-dynamic";
export const metadata: Metadata = { title: "Merchant's Favor" };

export default async function FavorPage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const params = await searchParams;
  const choice = parseChoice(params);
  await requireViewer(`/favor${choiceQuery(choice, param(params.m))}`);
  const { market, markets } = await resolveMarket(param(params.m));
  const lines = rewardLines(await getRewardDetails(db));

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h1 className="text-2xl font-semibold tracking-tight">Merchant&apos;s Favor</h1>
        {market ? <MarketSwitcher markets={markets.map((m) => ({ slug: m.slug, label: m.label }))} current={market.slug} /> : null}
      </div>
      {market ? (
        <Chooser choice={choice} market={market.slug} faction={market.faction} lines={lines}>
          <Plan result={await planForMarket(db, market.id, { faction: market.faction, ...choice })} faction={market.faction} marketLabel={market.label} />
        </Chooser>
      ) : (
        <p className="text-sm text-fg-2">No markets yet.</p>
      )}
      <Crates />
    </div>
  );
}
