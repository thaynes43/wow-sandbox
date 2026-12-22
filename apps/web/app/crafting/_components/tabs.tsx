import Link from "next/link";

/** The section's two pages. */
export function CraftingTabs({ current, market }: { current: "gold" | "recipes"; market: string | undefined }) {
  const query = market ? `?m=${encodeURIComponent(market)}` : "";
  const tab = (key: typeof current, href: string, label: string) => (
    <li>
      <Link
        href={`${href}${query}`}
        aria-current={current === key ? "page" : undefined}
        className={`-mb-px block border-b-2 px-1 pb-2 text-sm no-underline ${current === key ? "border-(--button) font-medium text-fg" : "border-transparent text-fg-2 hover:text-fg"}`}
      >
        {label}
      </Link>
    </li>
  );
  return (
    <nav aria-label="Crafting">
      <ul className="flex gap-5 border-b border-line">
        {tab("gold", "/crafting", "Make gold")}
        {tab("recipes", "/crafting/recipes", "All recipes")}
      </ul>
    </nav>
  );
}
