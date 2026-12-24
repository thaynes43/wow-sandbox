import { describe, expect, it } from "vitest";
import { formatAge, formatAgeInWords, formatDateTime, isStale } from "./format";
import { safeNext } from "./safe-next";

describe("safeNext", () => {
  it("keeps same-site paths and drops everything else", () => {
    expect(safeNext("/auctions/items/2589?m=us-normal-horde")).toBe("/auctions/items/2589?m=us-normal-horde");
    for (const bad of ["https://evil.example", "//evil.example", "/\\evil.example", "auctions", "", null, "/a\nb"]) {
      expect(safeNext(bad)).toBe("/");
    }
  });
});

describe("formatAge", () => {
  const now = Date.parse("2026-12-22T12:00:00Z");
  it("reads naturally", () => {
    expect(formatAge(new Date(now - 10_000), now)).toBe("just now");
    expect(formatAge(new Date(now - 12 * 60_000), now)).toBe("12 min ago");
    expect(formatAge(new Date(now - 3 * 3_600_000), now)).toBe("3 h ago");
    expect(formatAge(new Date(now - 30 * 3_600_000), now)).toBe("30 h ago");
    expect(formatAge(new Date(now - 5 * 86_400_000), now)).toBe("5 d ago");
    const words = [10_000, 60_000, 12 * 60_000, 3_600_000, 23 * 3_600_000, 30 * 3_600_000, 2 * 86_400_000].map((ms) => formatAgeInWords(new Date(now - ms), now));
    expect(words).toEqual(["just now", "1 minute ago", "12 minutes ago", "1 hour ago", "23 hours ago", "1 day ago", "2 days ago"]);
    expect(isStale(new Date(now - 25 * 3_600_000), now)).toBe(true);
    expect(isStale(new Date(now - 2 * 3_600_000), now)).toBe(false);
    expect(formatDateTime(new Date(now))).toBe("Dec 22, 12:00 UTC");
  });
});
