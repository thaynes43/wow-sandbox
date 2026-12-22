"use client";

import { useActionState } from "react";
import type { OwnProfession } from "@wow/crafting";
import { PROFESSIONS, SECONDARY_PROFESSIONS, SKILL_MAX, type Profession } from "@wow/crafting/types";
import { markRecipe, saveProfessions } from "../actions";

// The viewer's own professions: one line once they are saved, a form to change
// them. Skill goes up all the time, so saving again has to be quick.

const field = "h-10 rounded-md border border-line bg-surface px-3 text-base text-fg sm:h-9 sm:text-sm";
const secondary = SECONDARY_PROFESSIONS as readonly Profession[];
const PRIMARY = PROFESSIONS.filter((p) => !secondary.includes(p));

export function Professions({ saved, recipes }: { saved: OwnProfession[]; recipes: { id: number; name: string }[] }) {
  const has = saved.length > 0;
  return (
    <details open={!has} className="group rounded-lg border border-line bg-surface">
      <summary className="flex cursor-pointer list-none items-center gap-3 rounded-lg px-4 py-3 text-sm hover:bg-surface-2 [&::-webkit-details-marker]:hidden">
        <h2 className="min-w-0 flex-1">
          <span className={has ? "sr-only" : "text-base font-medium"}>Your professions</span>
          {has ? (
            <span className="flex flex-wrap gap-x-3 gap-y-0.5">
              {saved.map((p) => (
                <span key={p.profession} className="whitespace-nowrap">
                  {p.profession} <span className="num text-fg-2">{p.skill}</span>
                </span>
              ))}
            </span>
          ) : null}
        </h2>
        {has ? <span className="shrink-0 text-link group-open:hidden">Change</span> : null}
      </summary>
      <div className="space-y-4 border-t border-line p-4">
        <Form saved={saved} />
        {recipes.length > 0 ? <Marked recipes={recipes} /> : null}
      </div>
    </details>
  );
}

function Form({ saved }: { saved: OwnProfession[] }) {
  const [result, save, pending] = useActionState(saveProfessions, { error: null });
  const primary = saved.filter((p) => !secondary.includes(p.profession));
  const fields: Record<string, string | number | undefined> = result.sent ?? {
    first: primary[0]?.profession,
    firstSkill: primary[0]?.skill,
    second: primary[1]?.profession,
    secondSkill: primary[1]?.skill,
    ...Object.fromEntries(saved.map((p) => [`skill-${p.profession}`, p.skill])),
  };
  return (
    // React empties a form after its action; a new key draws it again with what was sent.
    <form key={result.tries} action={save} className="flex flex-wrap items-end gap-x-6 gap-y-4">
      {(["first", "second"] as const).map((slot, i) => (
        <fieldset key={slot} className="flex w-full items-end gap-2 sm:w-auto">
          <legend className="sr-only">{i === 0 ? "First profession" : "Second profession"}</legend>
          <label className="flex min-w-0 flex-1 flex-col gap-1 text-sm text-fg-2">
            {i === 0 ? "Profession" : "Second profession"}
            <select name={slot} defaultValue={fields[slot] ?? ""} className={`${field} sm:w-44`}>
              <option value="">None</option>
              {PRIMARY.map((p) => (
                <option key={p} value={p}>
                  {p}
                </option>
              ))}
            </select>
          </label>
          <Skill label="Skill" name={`${slot}Skill`} value={fields[`${slot}Skill`]} />
        </fieldset>
      ))}
      <div className="flex gap-2">
        {SECONDARY_PROFESSIONS.map((p) => (
          <Skill key={p} label={p} name={`skill-${p}`} value={fields[`skill-${p}`]} />
        ))}
      </div>
      <button type="submit" disabled={pending} className="h-10 rounded-md bg-button px-4 text-base font-medium text-button-fg hover:opacity-90 disabled:opacity-60 sm:h-9 sm:text-sm">
        Save
      </button>
      {result.error ? (
        <p role="alert" className="w-full text-sm text-danger">
          {result.error}
        </p>
      ) : null}
    </form>
  );
}

function Skill({ label, name, value }: { label: string; name: string; value: string | number | undefined }) {
  return (
    <label className="flex flex-col gap-1 text-sm text-fg-2">
      {label}
      <input name={name} type="number" inputMode="numeric" min={1} max={SKILL_MAX} defaultValue={value} placeholder="–" className={`${field} num w-20`} />
    </label>
  );
}

/** Recipes the viewer marked as theirs, each with a way to take that back. */
function Marked({ recipes }: { recipes: { id: number; name: string }[] }) {
  return (
    <div>
      <h3 className="text-sm text-fg-2">Recipes you have, besides the trainers&apos;</h3>
      <ul className="mt-1.5 flex flex-wrap gap-1.5">
        {recipes.map((r) => (
          <li key={r.id}>
            <form action={markRecipe}>
              <input type="hidden" name="recipe" value={r.id} />
              <button type="submit" name="known" value="0" aria-label={`Remove ${r.name}`} className="flex items-center gap-1.5 rounded-md border border-line px-2.5 py-1 text-sm hover:bg-surface-2">
                {r.name}
                <span aria-hidden className="text-fg-3">
                  ×
                </span>
              </button>
            </form>
          </li>
        ))}
      </ul>
    </div>
  );
}
