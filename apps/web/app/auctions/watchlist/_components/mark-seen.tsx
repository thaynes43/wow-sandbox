"use client";

import { useEffect } from "react";
import type { ShownWatch } from "@wow/auctions";
import { MARK_CHANGED } from "../../../_components/header-mark";
import { markOwnWatchesSeen } from "../actions";

/**
 * Remembers that the person has seen this list. It runs in the browser once the
 * list is on screen, so a page that was only fetched ahead marks nothing. The
 * list keeps its "New" marks until the next visit; the header's goes at once.
 */
export function MarkSeen({ shown }: { shown: ShownWatch[] }) {
  const state = JSON.stringify(shown);
  useEffect(() => {
    void markOwnWatchesSeen(JSON.parse(state) as ShownWatch[])
      .then(() => window.dispatchEvent(new Event(MARK_CHANGED)))
      .catch(() => {
        // Not saved: it is new again next time, which does no harm.
      });
  }, [state]);
  return null;
}
