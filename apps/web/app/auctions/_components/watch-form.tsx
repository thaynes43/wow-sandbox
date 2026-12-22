"use client";

import { useActionState, useId } from "react";
import { moneyInput } from "@wow/auctions/money";
import { saveOwnWatch, toggleOwnWatch } from "../watchlist/actions";
import { StarIcon } from "./watch-star";

export interface WatchFormProps {
  market: string;
  itemId: number;
  /** Null watches the item in any variant. */
  suffixId: number | null;
  /** The watch that is there, or null. A null target means "when it is a deal". */
  watch: { target: number | null } | null;
  /** The button's words while nothing is watched. */
  label?: string;
}

const button = "rounded-md border border-line px-2.5 py-1.5 text-sm text-fg-2 hover:bg-surface-2 hover:text-fg disabled:opacity-60";

/** One button to watch an item; once watched, its target price and a way out. */
export function WatchForm({ market, itemId, suffixId, watch, label = "Watch" }: WatchFormProps) {
  const id = useId();
  const [state, save, saving] = useActionState(saveOwnWatch, { error: null });
  const key = (
    <>
      <input type="hidden" name="m" value={market} />
      <input type="hidden" name="item" value={itemId} />
      <input type="hidden" name="suffix" value={suffixId ?? ""} />
    </>
  );
  const error = state.error ? (
    <p role="alert" id={`${id}-error`} className="text-sm text-danger">
      {state.error}
    </p>
  ) : null;

  if (!watch) {
    return (
      <form action={save} className="space-y-1">
        {key}
        <button type="submit" disabled={saving} className={`${button} inline-flex items-center gap-1.5`}>
          <StarIcon filled={false} />
          {label}
        </button>
        {error}
      </form>
    );
  }
  return (
    <form action={save} className="space-y-1">
      {key}
      <div className="flex flex-wrap items-center gap-2">
        <label htmlFor={id} className="text-sm text-fg-2">
          Target price
        </label>
        <input
          // A saved target replaces what was typed.
          key={watch.target}
          id={id}
          name="target"
          defaultValue={watch.target === null ? "" : moneyInput(watch.target)}
          placeholder="any deal"
          autoComplete="off"
          maxLength={20}
          aria-invalid={state.error ? true : undefined}
          aria-describedby={state.error ? `${id}-error` : undefined}
          className="w-28 rounded-md border border-line bg-surface px-2.5 py-1.5 text-base text-fg placeholder:text-fg-3 aria-invalid:border-danger sm:text-sm"
        />
        <button type="submit" disabled={saving} className={button}>
          Save
        </button>
        <button type="submit" formAction={toggleOwnWatch} formNoValidate className={button}>
          Stop watching
        </button>
      </div>
      {error}
    </form>
  );
}
