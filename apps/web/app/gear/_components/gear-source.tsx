"use client";

import { useOptimistic, useState, useTransition } from "react";
import { saveSpecGear } from "../actions";

/** What counts as a spec's gear: what was last worn in it, or one of the game's equipment sets. Saved at once. */
export function GearSource({ character, group, label, chosen, sets, gone }: { character: string; group: number; label: string; chosen: string | null; sets: string[]; gone: boolean }) {
  const [shown, setShown] = useOptimistic(chosen ?? "");
  const [error, setError] = useState<string | null>(null);
  const [pending, startTransition] = useTransition();

  function choose(set: string) {
    const form = new FormData();
    form.set("character", character);
    form.set("group", String(group));
    form.set("set", set);
    startTransition(async () => {
      setShown(set);
      setError((await saveSpecGear(form)).error);
    });
  }

  return (
    <>
      <select
        aria-label={`Gear of the ${label.toLowerCase()}`}
        aria-busy={pending}
        value={shown}
        onChange={(e) => choose(e.target.value)}
        className="w-full max-w-56 truncate rounded-md border border-line bg-surface py-1.5 pl-2 pr-1 text-base text-fg sm:text-sm"
      >
        <option value="">Last worn</option>
        {sets.length > 0 ? (
          <optgroup label="Equipment sets">
            {sets.map((name) => (
              <option key={name} value={name}>
                {name}
              </option>
            ))}
          </optgroup>
        ) : null}
        {gone && chosen ? <option value={chosen}>{chosen} (gone)</option> : null}
      </select>
      {gone && shown === chosen ? <span className="mt-1 block text-xs text-fg-2">The game no longer has this set, so this is the gear last worn.</span> : null}
      {error ? (
        <span role="alert" className="mt-1 block text-xs text-danger">
          {error}
        </span>
      ) : null}
    </>
  );
}
