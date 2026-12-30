"use client";

import { useEffect, useMemo, useRef, useState, type KeyboardEvent } from "react";
import type { DailyItemHistory } from "@wow/auctions";
import { formatMoney } from "@wow/auctions/money";
import { calendar, scale, type Metric } from "../_lib/calendar";
import { Change } from "./change";
import { Money } from "./money";

const dateLabel = new Intl.DateTimeFormat("en-US", { timeZone: "UTC", month: "short", day: "numeric", year: "numeric" });
const month = new Intl.DateTimeFormat("en-US", { timeZone: "UTC", month: "short" });
const amount = (value: number) => value.toLocaleString("en-US");
const label = (day: string) => dateLabel.format(Date.parse(day));
const button = (active: boolean) => "cursor-pointer rounded-md px-2.5 py-1.5 text-xs font-medium " +
  (active ? "bg-surface text-fg shadow-sm" : "text-fg-2 hover:text-fg");
const group = "inline-flex rounded-lg bg-surface-2 p-0.5";

export function PriceCalendar({ history, today }: { history: DailyItemHistory; today: string }) {
  const [source, setSource] = useState<"blizzard" | "scans">(history.blizzard.length || !history.scans.length ? "blizzard" : "scans");
  const [metric, setMetric] = useState<Metric>("min");
  const year = source === "scans";
  return (
    <section aria-label="Daily asking prices" className="rounded-lg border border-line bg-surface p-4 sm:p-5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h2 className="text-base font-semibold">Daily asking prices</h2>
        <div className="flex flex-wrap gap-2">
          <div role="group" aria-label="History source" className={group}>
            <button type="button" aria-pressed={!year} className={button(!year)} onClick={() => setSource("blizzard")}>Blizzard · 30 days</button>
            <button type="button" aria-pressed={year} className={button(year)} onClick={() => setSource("scans")}>{history.sample ? "Sample scans" : "Scans"} · 1 year</button>
          </div>
          <div role="group" aria-label="Unit buyout" className={group}>
            {(["min", "median"] as const).map((key) => (
              <button key={key} type="button" aria-pressed={metric === key} className={button(metric === key)} onClick={() => setMetric(key)}>
                {key === "min" ? "Lowest" : "Median"}
              </button>
            ))}
          </div>
        </div>
      </div>
      <p className="mt-2 text-xs text-fg-3">
        {metric === "min" ? "Lowest" : "Median"} buyout per unit at the last observation each day, UTC.{" "}
        {year ? (history.sample ? "Sample data only." : "Complete uploads only.") : "Blizzard auction data."}
      </p>
      <CalendarView key={source + metric} points={history[source]} today={today} metric={metric} year={year} />
    </section>
  );
}

type View = ReturnType<typeof calendar>;
type Day = View["days"][number];

function CalendarView({ points, today, metric, year }: {
  points: DailyItemHistory["scans"]; today: string; metric: Metric; year: boolean;
}) {
  const view = useMemo(() => calendar(points, today, year ? 365 : 30, metric), [points, today, metric, year]);
  const { days, offset, latest, color, low, high } = view;
  const initial = latest?.index ?? days.findLastIndex((d) => d.point);
  const [selection, select] = useState<number | null>(null);
  const selected = selection ?? initial;
  const [hovered, hover] = useState<number | null>(null);
  const scroller = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const el = scroller.current;
    if (!el) return;
    const reveal = () => {
      const cell = el.querySelector<HTMLElement>(`[data-day="${selected}"]`);
      if (!cell) return;
      const box = el.getBoundingClientRect();
      const target = cell.getBoundingClientRect();
      if (target.right > box.right - 5) el.scrollLeft += target.right - box.right + 6;
      if (target.left < box.left + 42) el.scrollLeft -= box.left + 42 - target.left;
    };
    reveal();
    const observer = new ResizeObserver(reveal);
    observer.observe(el);
    return () => observer.disconnect();
  }, [selected]);
  const active = days[hovered ?? selected];
  const weeks = Math.ceil((offset + days.length) / 7);
  const focus = (event: KeyboardEvent<HTMLButtonElement>, index: number) => {
    const jumps: Record<string, number> = { ArrowLeft: -7, ArrowRight: 7, ArrowUp: -1, ArrowDown: 1, Home: -index, End: days.length - 1 - index };
    if (!Object.hasOwn(jumps, event.key)) return;
    const delta = jumps[event.key];
    if (delta === undefined) return;
    event.preventDefault();
    const target = Math.max(0, Math.min(days.length - 1, index + delta));
    scroller.current?.querySelector<HTMLButtonElement>(`[data-day="${target}"]`)?.focus();
  };
  if (!points.length) {
    return <p className="mt-4 rounded-md bg-surface-2 p-4 text-sm text-fg-2">
      {year ? "No complete scans for this variant in the past year." : "No Blizzard observations for this variant in the past 30 days."}
    </p>;
  }
  const split = year ? "" : "md:grid md:grid-cols-[16rem_minmax(0,1fr)] md:gap-8";
  return (
    <>
      <dl className="my-4 grid grid-cols-[repeat(auto-fit,minmax(min(100%,9rem),1fr))] gap-x-3 gap-y-4 border-y border-line py-4">
        <div><dt className="text-xs text-fg-3">Latest · {latest ? label(latest.day) : "no buyout"}</dt>
          <dd className="mt-1 text-sm font-semibold sm:text-base"><Money copper={latest?.price ?? null} pad={false} /></dd></div>
        <div><dt className="text-xs text-fg-3">7-day change</dt>
          <dd className="mt-1 font-semibold">{view.week === null ? <span className="text-sm font-normal text-fg-3">No comparison</span> : <Change percent={view.week} />}</dd></div>
        <div><dt className="text-xs text-fg-3">Period low</dt><dd className="mt-1 text-sm font-medium sm:text-base"><Money copper={low} pad={false} /></dd></div>
        <div><dt className="text-xs text-fg-3">Period high</dt><dd className="mt-1 text-sm font-medium sm:text-base"><Money copper={high} pad={false} /></dd></div>
      </dl>
      <div className={split}>
        <div className="min-w-0">
          <div className="mb-2 flex items-center justify-between gap-2 text-xs text-fg-2">
            <span className="font-medium">{view.coverage} of {days.length} days priced</span>
            {year ? <span>{label(days[0]!.day)} – {label(today)}</span> : null}
          </div>
          <div ref={scroller} className="overflow-x-auto p-1" onPointerLeave={() => hover(null)}>
            <div className="grid gap-[3px] text-xs text-fg-3 [--cell-w:24px] [--cell-h:24px] md:pointer-fine:[--cell-w:12px] md:pointer-fine:[--cell-h:16px]" style={{
              gridTemplateColumns: `2.25rem repeat(${weeks}, minmax(${year ? "var(--cell-w)" : "24px"}, 1fr))`,
              gridTemplateRows: `1.1rem repeat(7, ${year ? "var(--cell-h)" : "26px"})`,
              minWidth: year ? `calc(${weeks} * (var(--cell-w) + 3px) + 38px)` : 0,
              maxWidth: year ? undefined : 284,
            }}>
              {days.map(({ day, index }) => {
                const week = Math.floor((index + offset) / 7);
                if (year) {
                  if (index === 0 ? Number(day.slice(-2)) > 12 : day.slice(-2) !== "01" || week > weeks - 2) return null;
                } else if (index !== 0 && (index + offset !== 21 || weeks < 5)) return null;
                const first = Date.parse(day);
                return <span key={day} className="whitespace-nowrap" style={{ gridRow: 1, gridColumn: week + 2 }}>
                  {year ? month.format(first) : month.format(first) + " " + Number(day.slice(-2))}
                </span>;
              })}
              {["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"].map((name, i) => (
                <span key={name} className="sticky -left-1 z-10 flex h-full items-center bg-surface" style={{ gridColumn: 1, gridRow: i + 2 }}>{i % 2 && year ? "" : name}</span>
              ))}
              {days.map((day) => (
                <button key={day.day} type="button" data-day={day.index}
                  className="cursor-pointer rounded-[3px] border border-black/5 focus-visible:z-10"
                  tabIndex={day.index === selected ? 0 : -1}
                  aria-label={describe(day)} aria-pressed={day.index === selected}
                  style={{
                    gridColumn: 2 + Math.floor((day.index + offset) / 7), gridRow: 2 + (day.index + offset) % 7,
                    backgroundColor: color(day.price),
                    outline: active === day ? "2px solid var(--text)" : undefined,
                    outlineOffset: 1,
                  }}
                  onFocus={() => { hover(null); select(day.index); }}
                  onClick={() => { hover(null); select(day.index); }}
                  onPointerEnter={(e) => { if (e.pointerType !== "touch") hover(day.index); }}
                  onKeyDown={(e) => focus(e, day.index)}
                />
              ))}
            </div>
          </div>
          <div className="mt-3 flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-fg-3">
            <span className="flex items-center gap-1"><i className="size-3 rounded-sm border border-line bg-surface-2" />No price</span>
            {low !== null && (low === high ?
              <span className="flex items-center gap-1"><i className="size-3 rounded-sm" style={{ backgroundColor: color(low) }} />One price</span>
              : <span className="flex items-center gap-1">Low <span className="flex gap-px">{scale.map((c) => <i key={c} className="h-3 w-2.5 rounded-[2px]" style={{ backgroundColor: c }} />)}</span> High</span>)}
          </div>
        </div>
        <div className={year ? "mt-5" : "mt-5 min-w-0 md:mt-0"}>
          <DailyChart view={view} active={active} hover={hover} select={select} />
        </div>
      </div>
      <div role="status" aria-live="polite" className="num mt-4 flex flex-wrap items-baseline gap-x-4 gap-y-1 rounded-md bg-surface-2 px-3 py-2.5 text-sm text-fg-2">
        {active && <>
          <span className="font-medium text-fg">{label(active.day)} {active.point ? active.point.at.slice(11, 16) + " UTC" : ""}</span>
          {active.point ? <>
            <span>Lowest <Money copper={active.point.min} pad={false} className="text-fg" /></span>
            <span>Median <Money copper={active.point.median} pad={false} className="text-fg" /></span>
            <span>{amount(active.point.quantity)} listed in {amount(active.point.auctions)} {active.point.auctions === 1 ? "auction" : "auctions"}</span>
          </> : "No observation"}
        </>}
      </div>
    </>
  );
}

function describe({ day, point, price }: Day) {
  if (!point) return label(day) + ", no observation";
  return [label(day), price === null ? "no buyout" : formatMoney(price), amount(point.quantity) + " listed", amount(point.auctions) + " auctions"].join(", ");
}

function DailyChart({ view, active, hover, select }: {
  view: View; active?: Day; hover: (index: number | null) => void; select: (index: number) => void;
}) {
  const { low, high, color } = view;
  // Keep the calendar complete, but use the observed span for the chart.
  // Pad a short series so the columns stay legible and leave gaps intact.
  const from = view.days.findIndex((d) => d.point);
  const to = view.days.findLastIndex((d) => d.point);
  const start = Math.max(0, Math.min(from, to - 13));
  const days = view.days.slice(start, Math.max(to + 1, start + 14));
  const stock = Math.max(...days.map((d) => d.point?.quantity ?? 0));
  const gutter = Math.max(62, 9 + 7 * Math.max(amount(stock).length, ...[low, high].map((v) => v === null ? 0 : formatMoney(v).length)));
  const step = 600 / days.length;
  const x = (index: number) => (index - start + 0.5) * step;
  const y = (value: number) => low === high || low === null || high === null ? 61 : 108 - 94 * (value - low) / (high - low);
  const path = days.map(({ price, index }) => price === null ? "" :
    (view.days[index - 1]?.price == null ? "M" : "L") + x(index) + " " + y(price)).join(" ");
  const pick = (clientX: number, el: SVGSVGElement) => {
    const box = el.getBoundingClientRect();
    return start + Math.max(0, Math.min(days.length - 1, Math.floor((clientX - box.left) * days.length / box.width)));
  };
  return (
    <div>
      <div className="mb-2 flex items-center justify-between text-xs text-fg-2">
        <span className="flex items-center gap-1.5"><i className="h-0.5 w-4 bg-(--series-1)" />Unit price</span>
        <span className="flex items-center gap-1.5"><i className="size-2.5 rounded-sm bg-(--text-3)" />Units listed · peak {amount(stock)}</span>
      </div>
      <div className="relative" style={{ paddingLeft: gutter }}>
        <div aria-hidden className="num absolute left-0 top-0 text-[11px] text-fg-3">
          {high !== null && <span className="absolute whitespace-nowrap" style={{ top: y(high) - 8 }}>{formatMoney(high)}</span>}
          {low !== null && low !== high && <span className="absolute top-[100px] whitespace-nowrap">{formatMoney(low)}</span>}
          <span className="absolute top-[134px]">{amount(stock)}</span>
          <span className="absolute top-[178px]">0</span>
        </div>
        <svg viewBox="0 0 600 190" preserveAspectRatio="none" className="block h-[190px] w-full cursor-crosshair overflow-visible"
          aria-hidden onPointerMove={(e) => { if (e.pointerType !== "touch") hover(pick(e.clientX, e.currentTarget)); }}
          onPointerLeave={() => hover(null)} onClick={(e) => select(pick(e.clientX, e.currentTarget))}>
          {[14, 61, 108, 133, 189].map((line) => <path key={line} d={`M0 ${line}H600`} stroke="var(--grid)" vectorEffect="non-scaling-stroke" />)}
          {active && active.index >= start && active.index < start + days.length && <rect x={x(active.index) - Math.max(2, step / 2)} width={Math.max(4, step)} height="190" fill="var(--series-1)" opacity=".1" />}
          <path d={path} stroke="var(--series-1)" strokeWidth="2.3" fill="none" strokeLinejoin="round" vectorEffect="non-scaling-stroke" />
          {days.map((d) => {
            if (!d.point) return null;
            const height = stock ? d.point.quantity / stock * 52 : 0;
            return <g key={d.day}>
              {d.price !== null && <circle cx={x(d.index)} cy={y(d.price)} r={d === active ? 5 : days.length > 30 ? 2 : 3.8}
                fill={color(d.price)} stroke="var(--surface)" strokeWidth="1" />}
              <rect x={x(d.index) - step * 0.39} width={step * 0.78} y={189 - height} height={height} rx={Math.min(step / 6, 2)}
                fill={active === d ? "var(--series-1)" : "var(--text-3)"} opacity={active === d ? 1 : 0.5} />
            </g>;
          })}
        </svg>
        {low === null && <p className="absolute inset-x-0 top-10 text-center text-xs text-fg-3">No buyout prices</p>}
      </div>
      <div className="mt-1 flex flex-wrap justify-between gap-1 text-xs text-fg-3" style={{ paddingLeft: gutter }}><span>{label(days[0]!.day)}</span><span>{label(days.at(-1)!.day)}</span></div>
    </div>
  );
}
