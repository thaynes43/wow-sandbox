"use client";

import { useEffect } from "react";
import { unsubscribe } from "@/lib/push-device";

/** After signing out, this browser gets no more alerts: whoever uses it next may be someone else. */
export function ForgetDevice() {
  useEffect(() => {
    void unsubscribe().catch(() => {
      // The push service may be out of reach. The next person who opens a watchlist here ends it then.
    });
  }, []);
  return null;
}
