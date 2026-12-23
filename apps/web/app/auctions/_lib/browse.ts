import { moneyInput, parseMoney } from "@wow/auctions/money";

// What someone is looking at, kept in the URL so a view can be shared and the
// back button works:
//   q=cloth                  search, by name or item id
//   cat=7 | 7.9 | none       item class, class and subclass, or no known class
//   quality=2,3              item quality
//   minlevel=20 maxlevel=30  required level
//   minprice=50s maxprice=5g lowest asking price per unit
//   minlisted=20             units listed
//   minchange=10             percent, up or down
//   sort=price | -price      name, price, median, listed, change, gap; "-" is descending
//   page=3
//   m=us-normal-horde        the market
// The deals page (/auctions/deals) shares all of this, sorts by gain, off,
// price, cost and name, holds minprice and maxprice against every unit of a
// deal, and adds:
//   kind=usual | rest | vendor  what the deal is measured against
//   mingain=5g maxcost=20g      of the whole lot
// Anything malformed is dropped, never an error page. No server imports: the
// form uses this in the browser.

export const SORT_KEYS = ["name", "price", "median", "listed", "change", "gap"] as const;
export type SortKey = (typeof SORT_KEYS)[number];
export const DEAL_SORT_KEYS = ["gain", "off", "price", "cost", "name"] as const;
export type DealSortKey = (typeof DEAL_SORT_KEYS)[number];
export interface Sort<K extends string = SortKey> {
  by: K;
  descending: boolean;
}

export const KINDS = [
  { value: "usual", label: "Below usual price" },
  { value: "rest", label: "Below other listings" },
  { value: "vendor", label: "Below vendor price" },
] as const;
export type Kind = (typeof KINDS)[number]["value"];

export type Category = { classId: number; subclassId: number | null } | "none";

export interface View<K extends string = SortKey> {
  q: string;
  category: Category | null;
  qualities: number[];
  minLevel: number | null;
  maxLevel: number | null;
  minPrice: number | null;
  maxPrice: number | null;
  minListed: number | null;
  minChange: number | null;
  /** The next three filter deals only. */
  kind: Kind | null;
  minGain: number | null;
  maxCost: number | null;
  /** Null when the URL names none: the page picks its first view. */
  sort: Sort<K> | null;
  page: number;
}

/** The sorts as the page offers them; the first direction is what a column header starts with. */
export const SORT_OPTIONS: { value: string; label: string; needsComparison?: true }[] = [
  { value: "change", label: "Dropped most", needsComparison: true },
  { value: "-change", label: "Rose most", needsComparison: true },
  { value: "-gap", label: "Furthest below median" },
  { value: "-listed", label: "Most listed" },
  { value: "listed", label: "Fewest listed" },
  { value: "price", label: "Lowest price, cheap first" },
  { value: "-price", label: "Lowest price, dear first" },
  { value: "median", label: "Median, cheap first" },
  { value: "-median", label: "Median, dear first" },
  { value: "name", label: "Name, A to Z" },
  { value: "-name", label: "Name, Z to A" },
];

export const DEAL_SORT_OPTIONS: { value: string; label: string }[] = [
  { value: "-gain", label: "Most to gain" },
  { value: "-off", label: "Furthest below its worth" },
  { value: "cost", label: "Cheapest to buy" },
  { value: "-cost", label: "Dearest to buy" },
  { value: "price", label: "Price, cheap first" },
  { value: "-price", label: "Price, dear first" },
  { value: "name", label: "Name, A to Z" },
  { value: "-name", label: "Name, Z to A" },
];

export const QUALITIES = [
  { id: 0, label: "Poor" },
  { id: 1, label: "Common" },
  { id: 2, label: "Uncommon" },
  { id: 3, label: "Rare" },
  { id: 4, label: "Epic" },
  { id: 5, label: "Legendary" },
] as const;

export type Params = Record<string, string | string[] | undefined>;

const one = (value: string | string[] | undefined): string => (typeof value === "string" ? value.trim() : "");

function whole(value: string | string[] | undefined, max: number): number | null {
  const text = one(value);
  return /^\d{1,9}$/.test(text) ? Math.min(max, Number(text)) : null;
}

/** As whole(), but 0 filters nothing, so it means "not set". */
const positive = (value: string | string[] | undefined, max: number): number | null => whole(value, max) || null;

function parseCategory(text: string): Category | null {
  if (text === "none") return "none";
  const match = /^(\d{1,3})(?:\.(\d{1,3}))?$/.exec(text);
  return match ? { classId: Number(match[1]), subclassId: match[2] === undefined ? null : Number(match[2]) } : null;
}

function parseSort<K extends string>(text: string, keys: readonly K[]): Sort<K> | null {
  const descending = text.startsWith("-");
  const by = (descending ? text.slice(1) : text) as K;
  return keys.includes(by) ? { by, descending } : null;
}

export const sortValue = (sort: Sort<string>): string => `${sort.descending ? "-" : ""}${sort.by}`;

export const categoryValue = (category: Category): string =>
  category === "none" ? "none" : category.subclassId === null ? `${category.classId}` : `${category.classId}.${category.subclassId}`;

export function parseView(params: Params): View;
export function parseView<K extends string>(params: Params, sorts: readonly K[]): View<K>;
export function parseView(params: Params, sorts: readonly string[] = SORT_KEYS): View<string> {
  // The form without script sends quality=2&quality=3; links use quality=2,3.
  const qualityText = Array.isArray(params.quality) ? params.quality.join(",") : (params.quality ?? "");
  const qualities = [...new Set(qualityText.split(",").filter((part) => /^\d$/.test(part.trim())).map(Number))].filter((id) => id <= 7).sort();
  return {
    q: one(params.q).replace(/\s+/g, " ").slice(0, 64),
    category: parseCategory(one(params.cat)),
    qualities,
    minLevel: positive(params.minlevel, 100),
    maxLevel: whole(params.maxlevel, 100),
    minPrice: parseMoney(one(params.minprice)) || null,
    maxPrice: parseMoney(one(params.maxprice)),
    minListed: positive(params.minlisted, 1_000_000),
    minChange: positive(params.minchange, 1000),
    kind: KINDS.find((kind) => kind.value === one(params.kind))?.value ?? null,
    minGain: parseMoney(one(params.mingain)) || null,
    maxCost: parseMoney(one(params.maxcost)) || null,
    sort: parseSort(one(params.sort), sorts),
    page: Math.max(1, whole(params.page, 1000) ?? 1),
  };
}

/** The query string of a view, "" for the plain page. Commas stay readable. */
export function viewQuery(view: View<string>, market?: string): string {
  const parts: string[] = [];
  const add = (key: string, value: string | number | null) => {
    if (value !== null && value !== "") parts.push(`${key}=${encodeURIComponent(value).replaceAll("%2C", ",")}`);
  };
  add("m", market ?? null);
  add("q", view.q);
  add("cat", view.category ? categoryValue(view.category) : null);
  add("quality", view.qualities.join(","));
  add("minlevel", view.minLevel);
  add("maxlevel", view.maxLevel);
  add("minprice", view.minPrice === null ? null : moneyInput(view.minPrice));
  add("maxprice", view.maxPrice === null ? null : moneyInput(view.maxPrice));
  add("minlisted", view.minListed);
  add("minchange", view.minChange);
  add("kind", view.kind);
  add("mingain", view.minGain === null ? null : moneyInput(view.minGain));
  add("maxcost", view.maxCost === null ? null : moneyInput(view.maxCost));
  add("sort", view.sort ? sortValue(view.sort) : null);
  if (view.page > 1) add("page", view.page);
  return parts.length ? `?${parts.join("&")}` : "";
}

/** Filters in the panel, without the search box. */
export function filterCount(view: View<string>): number {
  return [
    view.category,
    view.qualities.length || null,
    view.minLevel ?? view.maxLevel,
    view.minPrice ?? view.maxPrice,
    view.minListed,
    view.minChange,
    view.kind,
    view.minGain,
    view.maxCost,
  ].filter((v) => v !== null).length;
}

export const NO_FILTERS = {
  category: null,
  qualities: [],
  minLevel: null,
  maxLevel: null,
  minPrice: null,
  maxPrice: null,
  minListed: null,
  minChange: null,
  kind: null,
  minGain: null,
  maxCost: null,
} satisfies Partial<View>;

/** Which page numbers a pager shows: the ends, the current page and its neighbours; null is a gap. */
export function pagerNumbers(page: number, pages: number): (number | null)[] {
  const shown = [...new Set([1, page - 1, page, page + 1, pages])].filter((n) => n >= 1 && n <= pages).sort((a, b) => a - b);
  return shown.flatMap((n, i) => {
    const before = shown[i - 1];
    if (before === undefined || n - before === 1) return [n];
    return n - before === 2 ? [n - 1, n] : [null, n];
  });
}
