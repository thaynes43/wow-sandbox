"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { useCallback, useEffect, useState } from "react";
import type { Mark, MarkCount } from "../sections";

/** A page that changed what a mark counts dispatches this on window. */
export const MARK_CHANGED = "header-mark-changed";

const EVERY_MS = 10 * 60 * 1000;

/**
 * A star with how many things hold right now, filled while some are new to the
 * person. It asks when it appears, when the person moves on, after a change,
 * when they come back to the tab, and every ten minutes while it is in front.
 * Until it has an answer, and for someone who does not use it, there is none.
 */
export function HeaderMark({ mark: { href, label, countHref }, renderedAt }: { mark: Mark; renderedAt: number }) {
  const pathname = usePathname();
  const [state, setState] = useState<MarkCount | null>(null);

  const ask = useCallback(async () => {
    if (document.visibilityState !== "visible") return;
    try {
      const res = await fetch(countHref);
      if (res.ok) setState((await res.json()) as MarkCount);
    } catch {
      // Offline: the last count stays.
    }
  }, [countHref]);

  useEffect(() => {
    void ask();
  }, [ask, pathname, renderedAt]);

  useEffect(() => {
    const now = () => void ask();
    const timer = setInterval(now, EVERY_MS);
    document.addEventListener("visibilitychange", now);
    window.addEventListener(MARK_CHANGED, now);
    return () => {
      clearInterval(timer);
      document.removeEventListener("visibilitychange", now);
      window.removeEventListener(MARK_CHANGED, now);
    };
  }, [ask]);

  if (!state?.inUse) return null;
  const { count, fresh } = state;
  const spoken = count === 0 ? `${label}: nothing right now` : `${label}: ${count} right now${fresh > 0 ? `, ${fresh} new` : ""}`;
  return (
    <Link
      href={href}
      aria-label={spoken}
      title={spoken}
      className={`flex h-8 items-center gap-1.5 rounded-md border px-2 text-sm no-underline ${
        fresh > 0 ? "border-transparent bg-button font-medium text-button-fg" : "border-line text-fg-2 hover:bg-surface-2 hover:text-fg"
      }`}
    >
      <svg aria-hidden viewBox="0 0 16 16" className="size-4" fill={fresh > 0 ? "currentColor" : "none"} stroke="currentColor" strokeWidth="1.25" strokeLinejoin="round">
        <path d="m8 1.75 1.93 3.92 4.32.63-3.13 3.04.74 4.3L8 11.6l-3.86 2.03.74-4.3L1.75 6.3l4.32-.63L8 1.75Z" />
      </svg>
      {count > 0 ? <span className="num">{count}</span> : null}
    </Link>
  );
}
