"use client";

import { useRouter } from "next/navigation";
import { useEffect, useRef, useState, type FormEvent, type ReactNode } from "react";
import { moneyInput, parseMoney } from "@wow/auctions/money";
import { categoryValue, DEAL_SORT_KEYS, KINDS, parseView, QUALITIES, SORT_KEYS, sortValue, viewQuery, type Params, type Sort, type View } from "../_lib/browse";

// Search, filters and sort order in one GET form, for every item and for the
// deals. The URL is the only state:
// with script a change goes straight to the new URL (selects and boxes at once,
// typed fields on Enter or when left); without script Search submits the same.

const field =
  "w-full min-w-0 rounded-md border border-line bg-surface px-2.5 py-1.5 text-base text-fg placeholder:text-fg-3 aria-invalid:border-danger aria-invalid:text-danger sm:text-sm";
const legend = "mb-1 block text-xs text-fg-3";

export interface CategoryOption {
  value: string;
  label: string;
}

const LISTS = {
  items: { path: "/auctions", sorts: SORT_KEYS },
  deals: { path: "/auctions/deals", sorts: DEAL_SORT_KEYS },
} as const;

export interface BrowseFormProps {
  list?: keyof typeof LISTS;
  market: string;
  view: View<string>;
  /** The order in force, also when the URL names none. */
  sort: Sort<string>;
  sortOptions: { value: string; label: string }[];
  /** Empty while no item has a known category; the category and level filters are hidden then. */
  categories: CategoryOption[];
  canCompare: boolean;
  /** Filters set, shown on the phone's Filters button. */
  active: number;
}

export function BrowseForm({ list = "items", market, view, sort, sortOptions, categories, canCompare, active }: BrowseFormProps) {
  const { path, sorts } = LISTS[list];
  const router = useRouter();
  const form = useRef<HTMLFormElement>(null);
  const [open, setOpen] = useState(false);
  const state = viewQuery({ ...view, page: 1 });
  /** The view last asked for, so leaving a field right after Enter does not ask again. */
  const asked = useRef(state);

  // The fields keep their own text while someone types. When the URL changes
  // (back button, a removed filter) they follow it.
  useEffect(() => {
    asked.current = state;
    const elements = form.current?.elements;
    if (!elements) return;
    for (const element of elements) {
      if (element instanceof HTMLInputElement) {
        element.ariaInvalid = null;
        if (element.type === "checkbox") element.checked = element.defaultChecked;
        else if (element.type !== "hidden" && element !== document.activeElement) element.value = element.defaultValue;
      } else if (element instanceof HTMLSelectElement) {
        element.value = element.dataset.value ?? "";
      }
    }
  }, [state]);

  function go() {
    if (!form.current) return;
    const data = new FormData(form.current);
    const params: Params = {};
    for (const key of new Set(data.keys())) params[key] = data.getAll(key).map(String);
    for (const [key, value] of Object.entries(params)) if (key !== "quality" && Array.isArray(value)) params[key] = value[0];
    const next = parseView<string>(params, sorts);
    // A typed value that means nothing is marked, not silently dropped.
    const mark = (name: string, ok: boolean) => {
      const input = form.current?.elements.namedItem(name);
      if (input instanceof HTMLInputElement) input.ariaInvalid = ok || !input.value.trim() ? null : "true";
    };
    for (const name of ["minprice", "maxprice", "mingain", "maxcost"]) mark(name, parseMoney(String(params[name] ?? "")) !== null);
    for (const name of ["minlevel", "maxlevel", "minlisted", "minchange"]) mark(name, /^\s*\d+\s*$/.test(String(params[name] ?? "")));
    // Leave the first view's own order out of the URL.
    if (view.sort === null && next.sort && sortValue(next.sort) === sortValue(sort)) next.sort = null;
    const query = viewQuery(next);
    if (query === asked.current) return;
    asked.current = query;
    router.push(`${path}${viewQuery(next, market)}`, { scroll: false });
  }

  function submit(event: FormEvent) {
    event.preventDefault();
    go();
  }

  const typed = { onBlur: go, autoComplete: "off", className: field } as const;

  return (
    <form ref={form} method="get" action={path} role="search" onSubmit={submit} className="space-y-3">
      <input type="hidden" name="m" value={market} />
      <div className="flex flex-wrap items-center gap-2">
        <div className="flex w-full gap-2 sm:w-auto sm:flex-1">
          <label htmlFor="q" className="sr-only">
            Item name or id
          </label>
          <input
            id="q"
            name="q"
            type="search"
            defaultValue={view.q}
            placeholder="Item name or id"
            autoComplete="off"
            maxLength={64}
            className="min-w-0 flex-1 rounded-md border border-line bg-surface px-3 py-2 text-base text-fg placeholder:text-fg-3 sm:text-sm"
          />
          <button type="submit" className="rounded-md bg-button px-4 py-2 text-sm font-medium text-button-fg hover:opacity-90">
            Search
          </button>
        </div>
        <button
          type="button"
          aria-expanded={open}
          aria-controls="filters"
          onClick={() => setOpen(!open)}
          className="shrink-0 rounded-md border border-line bg-surface px-3 py-2 text-sm text-fg sm:hidden"
        >
          Filters{active > 0 ? ` (${active})` : ""}
        </button>
        <div className="ml-auto flex min-w-0 items-center gap-2 sm:ml-2">
          <label htmlFor="sort" className="text-sm text-fg-2">
            Sort
          </label>
          <select
            id="sort"
            name="sort"
            defaultValue={sortValue(sort)}
            data-value={sortValue(sort)}
            onChange={go}
            className="min-w-0 rounded-md border border-line bg-surface px-2 py-2 text-sm text-fg"
          >
            {sortOptions.map((option) => (
              <option key={option.value} value={option.value}>
                {option.label}
              </option>
            ))}
          </select>
        </div>
      </div>

      <div id="filters" className={`${open ? "grid" : "hidden"} grid-cols-2 gap-3 sm:flex sm:flex-wrap sm:items-end`} data-filters>
        {categories.length > 0 ? (
          <Field label="Category" htmlFor="cat" className={`col-span-2 ${list === "deals" ? "sm:w-48" : "sm:w-60"}`}>
            <select
              id="cat"
              name="cat"
              defaultValue={view.category ? categoryValue(view.category) : ""}
              data-value={view.category ? categoryValue(view.category) : ""}
              onChange={go}
              className={field}
            >
              <option value="">All</option>
              {categories.map((c) => (
                <option key={c.value} value={c.value}>
                  {c.label}
                </option>
              ))}
            </select>
          </Field>
        ) : null}
        {list === "deals" ? (
          <Field label="Kind" htmlFor="kind" className="col-span-2 sm:w-48">
            <select id="kind" name="kind" defaultValue={view.kind ?? ""} data-value={view.kind ?? ""} onChange={go} className={field}>
              <option value="">All</option>
              {KINDS.map((kind) => (
                <option key={kind.value} value={kind.value}>
                  {kind.label}
                </option>
              ))}
            </select>
          </Field>
        ) : null}
        <fieldset className="col-span-2 min-w-0 sm:w-48">
          <legend className={legend}>{list === "deals" ? "Price each" : "Lowest price"}</legend>
          <Range>
            <input name="minprice" aria-label="Price from" placeholder="50s" defaultValue={view.minPrice === null ? "" : moneyInput(view.minPrice)} maxLength={20} {...typed} />
            <input name="maxprice" aria-label="Price to" placeholder="5g" defaultValue={view.maxPrice === null ? "" : moneyInput(view.maxPrice)} maxLength={20} {...typed} />
          </Range>
        </fieldset>
        {categories.length > 0 ? (
          <fieldset className="min-w-0 sm:w-36">
            <legend className={legend}>Level</legend>
            <Range>
              <input name="minlevel" aria-label="Required level from" inputMode="numeric" defaultValue={view.minLevel ?? ""} maxLength={3} {...typed} />
              <input name="maxlevel" aria-label="Required level to" inputMode="numeric" defaultValue={view.maxLevel ?? ""} maxLength={3} {...typed} />
            </Range>
          </fieldset>
        ) : null}
        {list === "deals" ? (
          <>
            <Field label="Gain, at least" htmlFor="mingain" className="sm:w-28">
              <input id="mingain" name="mingain" placeholder="5g" defaultValue={view.minGain === null ? "" : moneyInput(view.minGain)} maxLength={20} {...typed} />
            </Field>
            <Field label="Costs, at most" htmlFor="maxcost" className="sm:w-24">
              <input id="maxcost" name="maxcost" placeholder="20g" defaultValue={view.maxCost === null ? "" : moneyInput(view.maxCost)} maxLength={20} {...typed} />
            </Field>
          </>
        ) : (
          <Field label="Listed, at least" htmlFor="minlisted" className="sm:w-28">
            <input id="minlisted" name="minlisted" inputMode="numeric" defaultValue={view.minListed ?? ""} maxLength={7} {...typed} />
          </Field>
        )}
        {canCompare ? (
          <Field label="Changed, at least %" htmlFor="minchange" className="sm:w-32">
            <input id="minchange" name="minchange" inputMode="numeric" defaultValue={view.minChange ?? ""} maxLength={4} {...typed} />
          </Field>
        ) : null}
        <fieldset className="col-span-2 min-w-0 sm:w-full">
          <legend className="sr-only">Quality</legend>
          <div className="flex flex-wrap gap-1.5">
            {QUALITIES.map((quality) => (
              <label
                key={quality.id}
                className={`q${quality.id} cursor-pointer rounded-md border border-line px-2.5 py-1 text-sm hover:bg-surface-2 has-checked:border-line-strong has-checked:bg-surface-2 has-checked:font-medium has-focus-visible:outline-2 has-focus-visible:outline-offset-2 has-focus-visible:outline-(--focus)`}
              >
                <input type="checkbox" name="quality" value={quality.id} defaultChecked={view.qualities.includes(quality.id)} onChange={go} className="sr-only" />
                {quality.label}
              </label>
            ))}
          </div>
        </fieldset>
      </div>
      <noscript>
        <style>{"[data-filters]{display:grid!important}"}</style>
      </noscript>
    </form>
  );
}

function Field({ label, htmlFor, className, children }: { label: string; htmlFor: string; className: string; children: ReactNode }) {
  return (
    <div className={`min-w-0 ${className}`}>
      <label htmlFor={htmlFor} className={legend}>
        {label}
      </label>
      {children}
    </div>
  );
}

function Range({ children }: { children: [ReactNode, ReactNode] }) {
  return (
    <div className="flex items-center gap-1.5">
      {children[0]}
      <span aria-hidden className="text-fg-3">
        –
      </span>
      {children[1]}
    </div>
  );
}
