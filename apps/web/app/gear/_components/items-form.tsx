"use client";

import { useRouter } from "next/navigation";
import { useEffect, useRef, type FormEvent } from "react";
import { SLOT_FILTERS } from "@wow/gear/slots";
import type { CategoryOption } from "../../auctions/_components/browse-form";
import { categoryValue } from "../../auctions/_lib/browse";
import { itemsQuery, parseItemsView, type ItemsView } from "../_lib/view";

// Search and filters in one GET form, as in the auction browser: the URL is the
// only state, a select applies at once, and without script Search sends the same.

const field = "w-full min-w-0 rounded-md border border-line bg-surface px-2.5 py-1.5 text-base text-fg sm:text-sm";

/** "main_hand" is "Main hand". */
const words = (slot: string): string => slot.charAt(0).toUpperCase() + slot.slice(1).replace("_", " ");

export function ItemsForm({ view, character, categories }: { view: ItemsView; character: string | undefined; categories: CategoryOption[] }) {
  const router = useRouter();
  const form = useRef<HTMLFormElement>(null);
  const state = itemsQuery({ ...view, page: 1 }, character);
  const category = view.category ? categoryValue(view.category) : "";

  // The fields follow the URL: the back button, or "Clear filters".
  useEffect(() => {
    for (const element of form.current?.elements ?? []) {
      if (element instanceof HTMLSelectElement) element.value = element.dataset.value ?? "";
      else if (element instanceof HTMLInputElement && element.type === "search" && element !== document.activeElement) element.value = element.defaultValue;
    }
  }, [state]);

  function go(event?: FormEvent) {
    event?.preventDefault();
    const data = Object.fromEntries([...new FormData(form.current!)].map(([key, value]) => [key, String(value)]));
    const next = itemsQuery(parseItemsView(data), character);
    if (next !== state) router.push(`/gear/items${next}`, { scroll: false });
  }

  return (
    <form ref={form} method="get" action="/gear/items" role="search" onSubmit={go} className="grid grid-cols-2 gap-2 sm:flex sm:gap-3">
      {character ? <input type="hidden" name="c" value={character} /> : null}
      {view.place ? <input type="hidden" name="place" value={view.place} /> : null}
      <div className="col-span-2 flex min-w-0 gap-2 sm:flex-1">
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
          className="min-w-0 flex-1 rounded-md border border-line bg-surface px-3 py-2 text-base text-fg placeholder:text-fg-3 sm:py-1.5 sm:text-sm"
        />
        <button type="submit" className="rounded-md bg-button px-4 py-2 text-sm font-medium text-button-fg hover:opacity-90 sm:py-1.5">
          Search
        </button>
      </div>
      <div className="min-w-0 sm:w-36">
        <label htmlFor="slot" className="sr-only">
          Slot
        </label>
        <select id="slot" name="slot" defaultValue={view.slot ?? ""} data-value={view.slot ?? ""} onChange={() => go()} className={field}>
          <option value="">Any slot</option>
          {SLOT_FILTERS.map((slot) => (
            <option key={slot} value={slot}>
              {words(slot)}
            </option>
          ))}
        </select>
      </div>
      {categories.length > 0 ? (
        <div className="min-w-0 sm:w-52">
          <label htmlFor="cat" className="sr-only">
            Category
          </label>
          <select id="cat" name="cat" defaultValue={category} data-value={category} onChange={() => go()} className={field}>
            <option value="">Any category</option>
            {categories.map((c) => (
              <option key={c.value} value={c.value}>
                {c.label}
              </option>
            ))}
          </select>
        </div>
      ) : null}
    </form>
  );
}
