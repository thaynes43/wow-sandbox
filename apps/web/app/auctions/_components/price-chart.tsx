"use client";

import { useEffect, useMemo, useRef, useState, type KeyboardEvent, type PointerEvent } from "react";
import { formatMoney } from "@wow/auctions/money";

// Price history as two lines on one axis: the lowest and the median per-unit
// buyout of each scan. Asking prices, not sales. Hover or arrow keys show a
// scan; the scans table below the chart is the same data as text.
//
// Marks follow the dataviz reference: 2px lines, 8px end dots with a surface
// ring, hairline grid, a legend always shown, and a line break where scans are
// more than two days apart (no invented values across a gap).

export interface ChartPoint {
  t: number;
  min: number | null;
  median: number | null;
  quantity: number;
}

const HEIGHT = 240;
const MARGIN = { top: 12, bottom: 28, left: 60 };
// Room for direct end labels on wider charts; phones rely on the legend.
const rightMargin = (width: number) => (width >= 560 ? 72 : 16);
const GAP_MS = 48 * 60 * 60 * 1000;

const DAY_LABEL = new Intl.DateTimeFormat("en-US", { month: "short", day: "numeric", timeZone: "UTC" });
const TIP_LABEL = new Intl.DateTimeFormat("en-US", {
  month: "short",
  day: "numeric",
  hour: "2-digit",
  minute: "2-digit",
  hourCycle: "h23",
  timeZone: "UTC",
});

/** Short axis money: "45g", "1g 50s", "35s", "14c". Ticks are chosen so these are exact. */
export function axisMoney(copper: number): string {
  if (copper >= 100_000) return `${Math.round(copper / 10_000).toLocaleString("en-US")}g`;
  if (copper >= 10_000) {
    const g = Math.floor(copper / 10_000);
    const s = Math.round((copper % 10_000) / 100);
    return s ? `${g}g ${s}s` : `${g}g`;
  }
  if (copper >= 100) {
    const s = Math.floor(copper / 100);
    const c = copper % 100;
    return c ? `${s}s ${c}c` : `${s}s`;
  }
  return `${copper}c`;
}

/** About `count` round tick values covering [lo, hi], in whole copper. */
export function niceTicks(lo: number, hi: number, count = 4): number[] {
  if (!(hi > lo)) {
    const v = Math.max(1, Math.round(hi));
    return [Math.max(0, v - 1), v, v + 1];
  }
  const raw = (hi - lo) / count;
  const magnitude = 10 ** Math.floor(Math.log10(raw));
  const multipliers = magnitude >= 10 ? [1, 2, 2.5, 5, 10] : [1, 2, 5, 10];
  const step = Math.max(1, (multipliers.find((m) => m * magnitude >= raw) ?? 10) * magnitude);
  const start = Math.floor(lo / step) * step;
  const ticks: number[] = [];
  // The last tick is the first one at or above hi, so the lines never leave the grid.
  for (let v = start; ticks.length < 50; v += step) {
    ticks.push(Math.round(v));
    if (v >= hi) break;
  }
  return ticks;
}

/**
 * One series as SVG path data, broken wherever scans are more than GAP_MS apart
 * or the value is missing. A scan with no neighbour on either side has no line
 * to sit on, so it comes back separately to be drawn as a dot.
 */
export function seriesGeometry(
  points: ChartPoint[],
  key: "min" | "median",
  x: (t: number) => number,
  y: (v: number) => number,
): { d: string; dots: { cx: number; cy: number }[] } {
  const runs: ChartPoint[][] = [];
  let run: ChartPoint[] = [];
  let previous: ChartPoint | null = null;
  for (const p of points) {
    if (p[key] === null) {
      if (run.length) runs.push(run);
      run = [];
      previous = null;
      continue;
    }
    if (previous && p.t - previous.t > GAP_MS) {
      runs.push(run);
      run = [];
    }
    run.push(p);
    previous = p;
  }
  if (run.length) runs.push(run);

  let d = "";
  const dots: { cx: number; cy: number }[] = [];
  for (const r of runs) {
    if (r.length === 1) {
      dots.push({ cx: x(r[0]!.t), cy: y(r[0]![key]!) });
      continue;
    }
    r.forEach((p, i) => {
      d += `${i === 0 ? "M" : "L"}${x(p.t).toFixed(1)},${y(p[key]!).toFixed(1)}`;
    });
  }
  return { d, dots };
}

export function PriceChart({
  points,
  label,
  emptyText = "No scans in this range.",
}: {
  points: ChartPoint[];
  label: string;
  emptyText?: string;
}) {
  const wrapRef = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(720);
  const [active, setActive] = useState<number | null>(null);

  useEffect(() => {
    const el = wrapRef.current;
    if (!el) return;
    const observer = new ResizeObserver(([entry]) => {
      if (entry) setWidth(Math.max(280, Math.round(entry.contentRect.width)));
    });
    observer.observe(el);
    return () => observer.disconnect();
  }, []);

  const geometry = useMemo(() => {
    const values = points.flatMap((p) => [p.min, p.median]).filter((v): v is number => v !== null);
    if (points.length === 0 || values.length === 0) return null;
    const lo = Math.min(...values);
    const hi = Math.max(...values);
    const pad = (hi - lo) * 0.08 || hi * 0.05 || 1;
    const ticks = niceTicks(Math.max(0, lo - pad), hi + pad);
    const yMin = ticks[0]!;
    const yMax = ticks[ticks.length - 1]!;
    const t0 = points[0]!.t;
    const t1 = points[points.length - 1]!.t;
    const right = rightMargin(width);
    const plotW = width - MARGIN.left - right;
    const plotH = HEIGHT - MARGIN.top - MARGIN.bottom;
    const x = (t: number) => MARGIN.left + (t1 === t0 ? plotW / 2 : ((t - t0) / (t1 - t0)) * plotW);
    const y = (v: number) => MARGIN.top + plotH - ((v - yMin) / (yMax - yMin || 1)) * plotH;

    // Day ticks: about one per 110px, on UTC midnights.
    const dayMs = 86_400_000;
    const days = Math.max(1, Math.ceil((t1 - t0) / dayMs));
    const every = Math.max(1, Math.ceil(days / Math.max(2, Math.floor(plotW / 110))));
    const xTicks: number[] = [];
    for (let d = Math.ceil(t0 / dayMs) * dayMs; d <= t1; d += every * dayMs) xTicks.push(d);

    return { ticks, x, y, xTicks, plotW, plotH, right };
  }, [points, width]);

  if (!geometry) {
    return <p className="py-10 text-center text-sm text-fg-2">{emptyText}</p>;
  }
  const { ticks, x, y, xTicks, plotH, right } = geometry;
  const last = points[points.length - 1]!;
  const activePoint = active === null ? null : points[active] ?? null;

  function nearest(clientX: number, rect: DOMRect): number {
    const px = ((clientX - rect.left) / rect.width) * width;
    let best = 0;
    let bestDistance = Infinity;
    points.forEach((p, i) => {
      const distance = Math.abs(x(p.t) - px);
      if (distance < bestDistance) {
        bestDistance = distance;
        best = i;
      }
    });
    return best;
  }

  function onPointer(e: PointerEvent<SVGRectElement>) {
    const svg = e.currentTarget.ownerSVGElement;
    if (svg) setActive(nearest(e.clientX, svg.getBoundingClientRect()));
  }

  function onKey(e: KeyboardEvent<HTMLDivElement>) {
    if (e.key === "ArrowLeft" || e.key === "ArrowRight") {
      e.preventDefault();
      const step = e.key === "ArrowLeft" ? -1 : 1;
      setActive((i) => Math.min(points.length - 1, Math.max(0, (i ?? points.length - 1) + (i === null ? 0 : step))));
    } else if (e.key === "Escape") {
      setActive(null);
    }
  }

  // Direct end labels, only when there is room and they do not collide.
  const endLabels =
    right > 16 && last.min !== null && last.median !== null && Math.abs(y(last.min) - y(last.median)) >= 14
      ? [
          { key: "median", text: "Median", y: y(last.median) },
          { key: "min", text: "Lowest", y: y(last.min) },
        ]
      : [];

  const tipLeft = activePoint ? x(activePoint.t) : 0;
  const tipOnRight = tipLeft < width / 2;

  return (
    <div>
      <ul className="mb-2 flex flex-wrap gap-x-4 gap-y-1 text-xs text-fg-2" aria-hidden>
        <li className="flex items-center gap-1.5">
          <span className="inline-block h-0.5 w-4 rounded" style={{ background: "var(--series-1)" }} />
          Lowest buyout
        </li>
        <li className="flex items-center gap-1.5">
          <span className="inline-block h-0.5 w-4 rounded" style={{ background: "var(--series-2)" }} />
          Median buyout
        </li>
      </ul>
      <div
        ref={wrapRef}
        className="relative outline-none"
        tabIndex={0}
        role="img"
        aria-label={label}
        onKeyDown={onKey}
        onBlur={() => setActive(null)}
      >
        <svg width="100%" height={HEIGHT} viewBox={`0 0 ${width} ${HEIGHT}`} className="block overflow-visible">
          {ticks.map((v) => (
            <g key={v}>
              <line x1={MARGIN.left} x2={width - right} y1={y(v)} y2={y(v)} stroke="var(--grid)" strokeWidth={1} />
              <text x={MARGIN.left - 8} y={y(v)} dy="0.32em" textAnchor="end" fontSize={11} fill="var(--text-3)" className="num">
                {axisMoney(v)}
              </text>
            </g>
          ))}
          {xTicks.map((t) => (
            <text key={t} x={x(t)} y={MARGIN.top + plotH + 18} textAnchor="middle" fontSize={11} fill="var(--text-3)">
              {DAY_LABEL.format(t)}
            </text>
          ))}
          {(["median", "min"] as const).map((key) => {
            const color = key === "min" ? "var(--series-1)" : "var(--series-2)";
            const { d, dots } = seriesGeometry(points, key, x, y);
            return (
              <g key={key}>
                <path d={d} fill="none" stroke={color} strokeWidth={2} strokeLinejoin="round" strokeLinecap="round" />
                {dots.map((dot) => (
                  <circle key={`${dot.cx}`} cx={dot.cx} cy={dot.cy} r={3.5} fill={color} stroke="var(--surface)" strokeWidth={1.5} />
                ))}
              </g>
            );
          })}
          {last.median !== null ? (
            <circle cx={x(last.t)} cy={y(last.median)} r={4} fill="var(--series-2)" stroke="var(--surface)" strokeWidth={2} />
          ) : null}
          {last.min !== null ? (
            <circle cx={x(last.t)} cy={y(last.min)} r={4} fill="var(--series-1)" stroke="var(--surface)" strokeWidth={2} />
          ) : null}
          {endLabels.map((l) => (
            <text key={l.key} x={x(last.t) + 10} y={l.y} dy="0.32em" fontSize={11} fill="var(--text-2)">
              {l.text}
            </text>
          ))}
          {activePoint ? (
            <g pointerEvents="none">
              <line x1={x(activePoint.t)} x2={x(activePoint.t)} y1={MARGIN.top} y2={MARGIN.top + plotH} stroke="var(--text-3)" strokeWidth={1} />
              {activePoint.median !== null ? (
                <circle cx={x(activePoint.t)} cy={y(activePoint.median)} r={4} fill="var(--series-2)" stroke="var(--surface)" strokeWidth={2} />
              ) : null}
              {activePoint.min !== null ? (
                <circle cx={x(activePoint.t)} cy={y(activePoint.min)} r={4} fill="var(--series-1)" stroke="var(--surface)" strokeWidth={2} />
              ) : null}
            </g>
          ) : null}
          <rect
            x={MARGIN.left}
            y={MARGIN.top}
            width={Math.max(0, width - MARGIN.left - right)}
            height={plotH}
            fill="transparent"
            onPointerMove={onPointer}
            onPointerDown={onPointer}
            onPointerLeave={() => setActive(null)}
          />
        </svg>
        {activePoint ? (
          <div
            className="pointer-events-none absolute top-2 z-10 min-w-40 rounded-md border border-line bg-surface px-3 py-2 text-xs shadow-sm"
            style={
              tipOnRight
                ? { left: `${(tipLeft / width) * 100}%`, transform: "translateX(12px)" }
                : { right: `${100 - (tipLeft / width) * 100}%`, transform: "translateX(-12px)" }
            }
            role="status"
          >
            <div className="font-medium text-fg">{TIP_LABEL.format(activePoint.t)} UTC</div>
            <dl className="mt-1 grid grid-cols-[auto_auto] gap-x-3 gap-y-0.5 text-fg-2">
              <dt className="flex items-center gap-1.5">
                <span className="inline-block size-2 rounded-full" style={{ background: "var(--series-1)" }} />
                Lowest
              </dt>
              <dd className="num text-right text-fg">{activePoint.min === null ? "—" : formatMoney(activePoint.min)}</dd>
              <dt className="flex items-center gap-1.5">
                <span className="inline-block size-2 rounded-full" style={{ background: "var(--series-2)" }} />
                Median
              </dt>
              <dd className="num text-right text-fg">{activePoint.median === null ? "—" : formatMoney(activePoint.median)}</dd>
              <dt>Listed</dt>
              <dd className="num text-right text-fg">{activePoint.quantity.toLocaleString("en-US")}</dd>
            </dl>
          </div>
        ) : null}
      </div>
    </div>
  );
}
