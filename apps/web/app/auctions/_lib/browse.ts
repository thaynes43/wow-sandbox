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
// Anything malformed is dropped, never an error page. No server imports: the
// form uses this in the browser.

export const SORT_KEYS = ["name", "price", "median", "listed", "change", "gap"] as const;
export type SortKey = (typeof SORT_KEYS)[number];
export interface Sort {
  by: SortKey;
  descending: boolean;
}

export type Category = { classId: number; subclassId: number | null } | "none";

export interface View {
  q: string;
  category: Category | null;
  qualities: number[];
  minLevel: number | null;
  maxLevel: number | null;
  minPrice: number | null;
  maxPrice: number | null;
  minListed: number | null;
  minChange: number | null;
  /** Null when the URL names none: the page picks its first view. */
  sort: Sort | null;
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

export function parseSort(text: string): Sort | null {
  const descending = text.startsWith("-");
  const by = (descending ? text.slice(1) : text) as SortKey;
  return SORT_KEYS.includes(by) ? { by, descending } : null;
}

export const sortValue = (sort: Sort): string => `${sort.descending ? "-" : ""}${sort.by}`;

export const categoryValue = (category: Category): string =>
  category === "none" ? "none" : category.subclassId === null ? `${category.classId}` : `${category.classId}.${category.subclassId}`;

export function parseView(params: Params): View {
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
    sort: parseSort(one(params.sort)),
    page: Math.max(1, whole(params.page, 1000) ?? 1),
  };
}

/** The query string of a view, "" for the plain page. Commas stay readable. */
export function viewQuery(view: View, market?: string): string {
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
  add("sort", view.sort ? sortValue(view.sort) : null);
  if (view.page > 1) add("page", view.page);
  return parts.length ? `?${parts.join("&")}` : "";
}

/** Filters in the panel, without the search box. */
export function filterCount(view: View): number {
  return [
    view.category,
    view.qualities.length || null,
    view.minLevel ?? view.maxLevel,
    view.minPrice ?? view.maxPrice,
    view.minListed,
    view.minChange,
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
