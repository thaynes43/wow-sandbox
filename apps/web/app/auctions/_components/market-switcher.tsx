"use client";

import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { useId } from "react";

export const MARKET_COOKIE = "wf_market";

// Picks the market for every page that shows prices. The choice rides in ?m= and is
// remembered in a cookie for the next visit. Without script, the Go button
// submits the same choice.
export function MarketSwitcher({ markets, current }: { markets: { slug: string; label: string }[]; current: string }) {
  const id = useId();
  const router = useRouter();
  const pathname = usePathname();
  const searchParams = useSearchParams();

  function choose(slug: string) {
    document.cookie = `${MARKET_COOKIE}=${encodeURIComponent(slug)}; Path=/; Max-Age=31536000; SameSite=Lax`;
    // Older visits left one for /auctions only, which would win there.
    document.cookie = `${MARKET_COOKIE}=; Path=/auctions; Max-Age=0; SameSite=Lax`;
    const params = new URLSearchParams(searchParams.toString());
    params.set("m", slug);
    router.push(`${pathname}?${params.toString()}`);
  }

  return (
    <form method="get" className="flex items-center gap-2" onSubmit={(e) => e.preventDefault()}>
      <label htmlFor={id} className="text-sm text-fg-2">
        Market
      </label>
      <select
        id={id}
        name="m"
        defaultValue={current}
        onChange={(e) => choose(e.target.value)}
        className="rounded-md border border-line bg-surface px-2 py-1.5 text-sm text-fg"
      >
        {markets.map((m) => (
          <option key={m.slug} value={m.slug}>
            {m.label}
          </option>
        ))}
      </select>
      <noscript>
        <button type="submit" className="rounded-md border border-line px-2 py-1.5 text-sm">
          Go
        </button>
      </noscript>
    </form>
  );
}
