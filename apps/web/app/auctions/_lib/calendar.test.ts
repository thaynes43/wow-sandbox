import { describe, expect, it } from "vitest";
import { calendar, scale } from "./calendar";

const point = (day: string, min: number | null, median = min) => ({
  day, min, median, at: day + "T18:00:00Z", auctions: 10, quantity: 40,
});

describe("daily price calendar", () => {
  it("lays out consecutive UTC days from Monday across leap day and the year boundary", () => {
    const year = calendar([], "2025-01-01", 365, "min");
    expect(year.days[0]?.day).toBe("2024-01-03");
    expect(year.offset).toBe(2);
    expect(year.days[57]?.day).toBe("2024-02-29");
    expect(year.days.at(-1)?.day).toBe("2025-01-01");
    expect(year).toMatchObject({ coverage: 0, low: null, high: null, week: null });
  });

  it("prices the selected metric only, from blue to red, with an exact 7-day comparison", () => {
    const points = [point("2026-12-20", 50, 120), point("2026-12-27", 75, 90), point("2026-12-29", null)];
    const view = calendar(points, "2026-12-30", 30, "min");
    expect(view).toMatchObject({ coverage: 2, low: 50, high: 75, week: 50 });
    expect(view.color(50)).toBe(scale[0]);
    expect(view.color(75)).toBe(scale.at(-1));
    expect(view.days.at(-2)?.point?.quantity).toBe(40);
    expect(view.days.at(-1)?.point).toBeUndefined();
    expect(calendar(points, "2026-12-30", 30, "median").week).toBe(-25);
  });

  it("does not invent a price or a change across gaps", () => {
    const view = calendar([point("2026-04-01", 10), point("2026-04-09", 10)], "2026-04-10", 30, "min");
    expect(view.week).toBeNull();
    expect(view.color(10)).toBe(scale[4]);
    expect(view.color(null)).not.toBe(view.color(10));
  });
});
