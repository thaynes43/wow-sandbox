"use client";

import { useFormStatus } from "react-dom";
import { toggleOwnWatch } from "../watchlist/actions";

export interface WatchStarProps {
  market: string;
  itemId: number;
  /** Null watches the item in any variant. */
  suffixId: number | null;
  name: string;
  watched: boolean;
}

/** Watches an item with one tap, for when it is a deal; a second tap stops it. */
export function WatchStar({ market, itemId, suffixId, name, watched }: WatchStarProps) {
  return (
    <form action={toggleOwnWatch}>
      <input type="hidden" name="m" value={market} />
      <input type="hidden" name="item" value={itemId} />
      <input type="hidden" name="suffix" value={suffixId ?? ""} />
      <input type="hidden" name="on" value={watched ? "0" : "1"} />
      <Star name={name} watched={watched} />
    </form>
  );
}

function Star({ name, watched }: { name: string; watched: boolean }) {
  // The star turns at once; the list follows when the change is saved.
  const { pending } = useFormStatus();
  const on = pending ? !watched : watched;
  return (
    <button
      type="submit"
      disabled={pending}
      aria-pressed={on}
      aria-label={`Watch ${name}`}
      title={on ? "Stop watching" : "Watch"}
      className={`flex size-8 items-center justify-center rounded-md hover:bg-surface-2 ${on ? "text-(--gold)" : "text-fg-3"}`}
    >
      <StarIcon filled={on} />
    </button>
  );
}

export function StarIcon({ filled }: { filled: boolean }) {
  return (
    <svg aria-hidden viewBox="0 0 16 16" className="size-4 shrink-0" fill={filled ? "currentColor" : "none"} stroke="currentColor" strokeWidth="1.25" strokeLinejoin="round">
      <path d="m8 1.75 1.93 3.92 4.32.63-3.13 3.04.74 4.3L8 11.6l-3.86 2.03.74-4.3L1.75 6.3l4.32-.63L8 1.75Z" />
    </svg>
  );
}
