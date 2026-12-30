import type { DailyItemPoint } from "@wow/auctions";

const DAY = 86_400_000;
export type Metric = "min" | "median";
export const scale = ["#2268da", "#4689ed", "#77acf5", "#a4c6f4", "#baafcf", "#f4b2ad", "#f78780", "#ef5458", "#d72944"];

// Keep every UTC date, including dates without an observation. A day without
// a buyout can still have stock, so it is distinct from a missing day.
export function calendar(points: DailyItemPoint[], today: string, count: number, metric: Metric) {
  const first = Date.parse(today) - (count - 1) * DAY;
  const byDay = new Map(points.map((p) => [p.day, p]));
  const offset = (new Date(first).getUTCDay() + 6) % 7;
  const days = Array.from({ length: count }, (_, index) => {
    const date = new Date(first + index * DAY);
    const day = date.toISOString().slice(0, 10);
    const point = byDay.get(day);
    return { day, point, price: point?.[metric] ?? null, index };
  });
  const priced = days.filter((d) => d.price !== null);
  const prices = priced.map((d) => d.price!);
  const low = prices.length ? Math.min(...prices) : null;
  const high = prices.length ? Math.max(...prices) : null;
  const latest = priced.at(-1);
  const last = latest?.price ?? null;
  const previous = latest ? days[latest.index - 7]?.price : null;
  const week = previous && last !== null ? Math.round(((last - previous) / previous) * 1000) / 10 : null;
  const color = (price: number | null) => {
    if (price === null || low === null || high === null) return "var(--surface-2)";
    const fraction = high === low ? 0.5 : (price - low) / (high - low);
    return scale[Math.round(fraction * (scale.length - 1))]!;
  };
  return { days, offset, low, high, week, latest, color, coverage: priced.length };
}
