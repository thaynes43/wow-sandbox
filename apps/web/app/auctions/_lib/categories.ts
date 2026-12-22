import type { AuctionCategory } from "@wow/auctions";
import { formatCount } from "@/lib/format";
import type { CategoryOption } from "../_components/browse-form";

/** The category filter's options, with how many listed items each has unless `counts` is false. */
export function categoryOptions(categories: AuctionCategory[], uncategorized: number, counts = true): CategoryOption[] {
  if (categories.length === 0) return [];
  const label = (name: string, items: number) => (counts ? `${name} (${formatCount(items)})` : name);
  return [
    ...categories.flatMap((c) => [
      { value: `${c.classId}`, label: label(c.name, c.items) },
      ...(c.subcategories.length > 1
        ? c.subcategories.map((s) => ({ value: `${c.classId}.${s.subclassId}`, label: ` ${label(s.name, s.items)}` }))
        : []),
    ]),
    ...(uncategorized > 0 ? [{ value: "none", label: label("No category", uncategorized) }] : []),
  ];
}
