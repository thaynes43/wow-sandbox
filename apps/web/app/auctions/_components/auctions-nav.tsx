import Link from "next/link";

const PAGES = [
  { key: "browse", label: "Browse", href: "/auctions" },
  { key: "deals", label: "Deals", href: "/auctions/deals" },
  { key: "watchlist", label: "Watchlist", href: "/auctions/watchlist" },
] as const;

/** The auction section's pages. */
export function AuctionsNav({ current, market }: { current: (typeof PAGES)[number]["key"]; market: string }) {
  return (
    <nav aria-label="Auctions" className="border-b border-line">
      <ul className="-mb-px flex gap-4 text-sm">
        {PAGES.map((page) => (
          <li key={page.key}>
            <Link
              href={`${page.href}?m=${market}`}
              aria-current={page.key === current ? "page" : undefined}
              className={`block border-b-2 px-0.5 py-2 no-underline ${
                page.key === current ? "border-(--link) font-medium text-fg" : "border-transparent text-fg-2 hover:border-line-strong hover:text-fg"
              }`}
            >
              {page.label}
            </Link>
          </li>
        ))}
      </ul>
    </nav>
  );
}
