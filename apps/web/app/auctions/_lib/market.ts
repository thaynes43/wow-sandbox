import { cookies } from "next/headers";
import { db } from "@wow/db";
import { DEFAULT_MARKET_SLUG, listMarkets, type MarketSummary } from "@wow/auctions";

const MARKET_COOKIE = "wf_market";

/** The market a page shows: ?m=, else the remembered choice, else the owner's, else the first. */
export async function resolveMarket(requested: string | undefined): Promise<{
  market: MarketSummary | null;
  markets: MarketSummary[];
}> {
  const markets = await listMarkets(db);
  const remembered = (await cookies()).get(MARKET_COOKIE)?.value;
  const pick = (slug: string | undefined) => (slug ? markets.find((m) => m.slug === slug) : undefined);
  const market = pick(requested) ?? pick(remembered) ?? pick(DEFAULT_MARKET_SLUG) ?? markets[0] ?? null;
  return { market, markets };
}

export function param(value: string | string[] | undefined): string | undefined {
  return typeof value === "string" ? value : undefined;
}
