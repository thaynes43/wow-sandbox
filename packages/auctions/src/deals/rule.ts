import { AUCTION_CUT_PERCENT } from "../fees.js";
import type { UsualPrice } from "../usual-prices.js";

// What counts as a deal (ADR-010). One pure function, so the rule can be read,
// tested and tuned in one place. The feed runs it over every variant of a new
// snapshot (build.ts); nothing else decides what a deal is.
//
//   Usual price (usual-prices.ts): the median, over the last two weeks, of what
//   the cheapest listing asked each day.
//
//   Deal: one or two auctions that ask at most 60% of what the item is worth,
//   where worth is the lowest of its usual price, its latest day's price, and
//   what the listings left on the auction house would ask.
//
// Two kinds need no price history: a listing below what a vendor pays, and one
// at half of what several other sellers ask right now.

export const DEAL_RULE = {
  /**
   * Days of prices before a usual price flags anything. An auction lasts two
   * days at most, so one seller's batch reaches three of these daily prices
   * and can never be the middle one of seven. A week also has its weekend.
   */
  minDays: 7,
  /** A deal asks at most this share of what the item is worth. */
  share: 0.6,
  /**
   * And at most this many auctions do. Of the lots of three or more found on
   * 2026-12-22, nearly all had grown an hour later: they were the new price.
   * Most lots of one or two were gone.
   */
  maxAuctions: 2,
  /** Without enough history: at most this share, */
  restShare: 0.5,
  /** when this many different prices follow */
  restPrices: 4,
  /** and the last of them is at most this many times the first. */
  restSpread: 1.5,
  /** The whole lot has to gain this much copper, after the auction house cut. */
  minGain: 5_000,
  /** A vendor's gain is certain, so less will do: this share of what the vendor pays, */
  vendorShare: 0.95,
  /** and this much copper for the lot. */
  minVendorGain: 100,
} as const;

export const DEAL_KINDS = ["usual", "rest", "vendor"] as const;
/** What the deal is measured against: the usual price, the rest of today's listings, or what a vendor pays. */
export type DealKind = (typeof DEAL_KINDS)[number];

/** One price of a variant in the snapshot. */
export interface DealLevel {
  unitPrice: number;
  /** Units at this price, and the auctions they are in. */
  quantity: number;
  auctions: number;
}

/** What the rule reads of a usual price. */
export type History = Pick<UsualPrice, "unitPrice" | "days" | "latest">;

export interface DealInput {
  /** Cheapest first. */
  levels: readonly DealLevel[];
  usual?: History | null;
  /** What a vendor pays for one. */
  vendorPays?: number | null;
  /** What a vendor asks for one, where vendors sell it without a limit. Nobody pays more. */
  vendorSells?: number | null;
}

export interface Deal {
  kind: DealKind;
  /** Lowest and highest unit price in the lot. */
  from: number;
  upTo: number;
  units: number;
  auctions: number;
  /** Copper for the whole lot. */
  cost: number;
  /** What one is worth: see `kind`. */
  worth: number;
  /** Copper left after selling the lot at `worth`, less the auction house cut; a vendor takes no cut. */
  gain: number;
  /** How far the lot's average price is below `worth`, in percent, one decimal. */
  off: number;
}

const least = (...values: (number | null | undefined)[]): number => Math.min(...values.map((v) => v ?? Infinity));

/** What selling `units` at `worth` each leaves after the auction house cut and what they cost. */
export function gainAfterCut(units: number, worth: number, cost: number): number {
  return Math.floor((units * worth * (100 - AUCTION_CUT_PERCENT)) / 100) - cost;
}

function lot(kind: DealKind, bought: readonly DealLevel[], worth: number): Deal {
  const units = bought.reduce((sum, l) => sum + l.quantity, 0);
  const cost = bought.reduce((sum, l) => sum + l.quantity * l.unitPrice, 0);
  return {
    kind,
    from: bought[0]!.unitPrice,
    upTo: bought[bought.length - 1]!.unitPrice,
    units,
    auctions: bought.reduce((sum, l) => sum + l.auctions, 0),
    cost,
    worth,
    gain: kind === "vendor" ? units * worth - cost : gainAfterCut(units, worth, cost),
    off: Math.round((1 - cost / units / worth) * 1000) / 10,
  };
}

/** Everything a vendor pays clearly more for. A copper more, the most common case by far, is no reason to buy. */
function belowVendor({ levels, vendorPays }: DealInput): Deal | null {
  if (!vendorPays) return null;
  const bought = levels.filter((l) => l.unitPrice <= DEAL_RULE.vendorShare * vendorPays);
  return bought.length > 0 ? lot("vendor", bought, vendorPays) : null;
}

/**
 * Against the usual price. The listings that stay behind set a limit too: when
 * the market falls they are cheap as well, and whoever resells has to undercut
 * them. The second price above the lot counts, so one odd listing cannot hide
 * a deal. A lot is every listing cheap enough for its worth, and cheap has to
 * be the exception: with more than two such auctions, or more cheap prices
 * than others, the price has changed.
 */
function belowUsual({ levels, vendorSells }: DealInput, usual: History): Deal | null {
  const cap = least(usual.unitPrice, usual.latest, vendorSells);
  for (let last = levels.length - 1; last >= 0; last--) {
    if (levels[last]!.unitPrice > DEAL_RULE.share * cap) continue;
    const above = levels.length - 1 - last;
    if (last > 0 && last + 1 > above) continue;
    const worth = least(cap, (levels[last + 2] ?? levels[last + 1])?.unitPrice);
    const cheap = DEAL_RULE.share * worth;
    if (levels[last]!.unitPrice > cheap || (above > 0 && levels[last + 1]!.unitPrice <= cheap)) continue;
    const deal = lot("usual", levels.slice(0, last + 1), worth);
    if (deal.auctions <= DEAL_RULE.maxAuctions) return deal;
  }
  return null;
}

/**
 * Against the other listings, while there is too little history. Only one or
 * two auctions may be cheap, and the others must agree: several different prices
 * close together. Forty listings at one price are most likely one seller's, so
 * they count as one. What history there is can only lower the worth.
 */
function belowRest({ levels, usual, vendorSells }: DealInput): Deal | null {
  let best: Deal | null = null;
  let auctions = 0;
  for (let last = 0; last + DEAL_RULE.restPrices < levels.length; last++) {
    auctions += levels[last]!.auctions;
    if (auctions > DEAL_RULE.maxAuctions) break;
    const next = levels[last + 1]!.unitPrice;
    if (levels[last + DEAL_RULE.restPrices]!.unitPrice > DEAL_RULE.restSpread * next) continue;
    const worth = least(next, usual?.unitPrice, usual?.latest, vendorSells);
    if (levels[last]!.unitPrice <= DEAL_RULE.restShare * worth) best = lot("rest", levels.slice(0, last + 1), worth);
  }
  return best;
}

/** The deal in one variant's listings, or null. Where a vendor and a buyer would both pay more, the larger gain counts. */
export function findDeal(input: DealInput): Deal | null {
  if (input.levels.length === 0) return null;
  const { usual } = input;
  const vendor = belowVendor(input);
  const resale = usual && usual.days >= DEAL_RULE.minDays ? belowUsual(input, usual) : belowRest(input);
  const deals = [
    vendor && vendor.gain >= DEAL_RULE.minVendorGain ? vendor : null,
    resale && resale.gain >= DEAL_RULE.minGain ? resale : null,
  ]
    .filter((d) => d !== null)
    // Listings at ten million gold exist. A sum too large to count exactly is no gain, and no page could show it.
    .filter((d) => Number.isSafeInteger(d.units * d.worth * 100));
  return deals.sort((a, b) => b.gain - a.gain)[0] ?? null;
}
