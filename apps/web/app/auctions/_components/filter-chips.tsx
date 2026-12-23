import Link from "next/link";
import { formatMoney, type AuctionCategory } from "@wow/auctions";
import { formatCount } from "@/lib/format";
import { KINDS, NO_FILTERS, QUALITIES, type View } from "../_lib/browse";

type Filters = Partial<Omit<View, "sort">>;

/** The filters in force, each a link that removes it. On a phone the panel is closed, so this is how they show. */
export function FilterChips({
  view,
  categories,
  link,
  price = "Price",
}: {
  view: View<string>;
  categories: AuctionCategory[];
  link: (next: Filters) => string;
  /** What the list calls its price filter. */
  price?: string;
}) {
  const chips: { label: string; without: Filters }[] = [];
  if (view.q) chips.push({ label: `“${view.q}”`, without: { q: "" } });
  if (view.category) chips.push({ label: categoryLabel(view.category, categories), without: { category: null } });
  for (const id of view.qualities) {
    chips.push({ label: QUALITIES.find((q) => q.id === id)?.label ?? `Quality ${id}`, without: { qualities: view.qualities.filter((q) => q !== id) } });
  }
  const span = (name: string, from: string | null, to: string | null) =>
    from && to ? `${name} ${from} to ${to}` : from ? `${name} from ${from}` : `${name} up to ${to}`;
  if (view.minLevel !== null || view.maxLevel !== null) {
    chips.push({ label: span("Level", view.minLevel?.toString() ?? null, view.maxLevel?.toString() ?? null), without: { minLevel: null, maxLevel: null } });
  }
  const money = (copper: number | null) => (copper === null ? null : formatMoney(copper).replace(/( 0s)?( 0c)$/, ""));
  if (view.minPrice !== null || view.maxPrice !== null) {
    chips.push({ label: span(price, money(view.minPrice), money(view.maxPrice)), without: { minPrice: null, maxPrice: null } });
  }
  if (view.minListed !== null) chips.push({ label: `${formatCount(view.minListed)} or more listed`, without: { minListed: null } });
  if (view.minChange !== null) chips.push({ label: `Changed by ${view.minChange}% or more`, without: { minChange: null } });
  if (view.kind) chips.push({ label: KINDS.find((k) => k.value === view.kind)!.label, without: { kind: null } });
  if (view.minGain !== null) chips.push({ label: `Gain ${money(view.minGain)} or more`, without: { minGain: null } });
  if (view.maxCost !== null) chips.push({ label: `Costs ${money(view.maxCost)} or less`, without: { maxCost: null } });
  if (chips.length === 0) return null;
  return (
    <ul aria-label="Filters in force" className="flex flex-wrap items-center gap-1.5 text-sm">
      {chips.map((chip) => (
        <li key={chip.label}>
          <Link
            href={link(chip.without)}
            scroll={false}
            className="inline-flex items-center gap-1.5 rounded-md border border-line bg-surface px-2 py-1 text-fg-2 no-underline hover:bg-surface-2"
          >
            {chip.label}
            <span aria-hidden className="text-fg-3">
              ×
            </span>
            <span className="sr-only">, remove</span>
          </Link>
        </li>
      ))}
      {chips.length > 1 ? (
        <li>
          <Link href={link({ q: "", ...NO_FILTERS })} scroll={false} className="px-1.5 py-1">
            Clear all
          </Link>
        </li>
      ) : null}
    </ul>
  );
}

function categoryLabel(category: NonNullable<View["category"]>, categories: AuctionCategory[]): string {
  if (category === "none") return "No category";
  const group = categories.find((c) => c.classId === category.classId);
  const name = group?.name ?? `Category ${category.classId}`;
  if (category.subclassId === null) return name;
  return `${name}: ${group?.subcategories.find((s) => s.subclassId === category.subclassId)?.name ?? category.subclassId}`;
}
