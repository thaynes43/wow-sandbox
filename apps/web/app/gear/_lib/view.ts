import { PLACES, SLOT_FILTERS, type Place, type SlotFilter } from "@wow/gear/slots";
import { categoryValue, parseView, type Category, type Params } from "../../auctions/_lib/browse";

// Which of the viewer's items someone looks at, kept in the URL:
//   c=<id>         the character, on every page of the section
//   place=bank     equipped, bags, bank or account_bank
//   q=ring         search, by name or item id
//   slot=finger    what fits an equipment slot
//   cat=7 | 7.9    item class, class and subclass, or "none"; as on the auction pages
//   page=2
// Anything malformed is dropped, never an error page. No server imports: the
// form uses this in the browser.

export interface ItemsView {
  place: Place | null;
  q: string;
  slot: SlotFilter | null;
  category: Category | null;
  page: number;
}

export function parseItemsView(params: Params): ItemsView {
  const { q, category, page } = parseView(params);
  return {
    place: PLACES.find((p) => p === params.place) ?? null,
    q,
    slot: SLOT_FILTERS.find((s) => s === params.slot) ?? null,
    category,
    page,
  };
}

/** The query string of a view, "" for the plain page. */
export function itemsQuery(view: ItemsView, character?: string): string {
  const all: [string, string | null | undefined][] = [
    ["c", character],
    ["place", view.place],
    ["q", view.q],
    ["slot", view.slot],
    ["cat", view.category && categoryValue(view.category)],
    ["page", view.page > 1 ? String(view.page) : null],
  ];
  const parts = all.flatMap(([key, value]) => (value ? [`${key}=${encodeURIComponent(value)}`] : []));
  return parts.length > 0 ? `?${parts.join("&")}` : "";
}
