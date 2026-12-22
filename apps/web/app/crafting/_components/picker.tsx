"use client";

import { useRouter } from "next/navigation";
import { useRef, useTransition, type FormEvent, type ReactNode } from "react";
import { PROFESSIONS, SKILL_MAX } from "@wow/crafting/types";
import { choiceQuery, parseChoice, professionSlug, type Choice } from "../_lib/choice";

// Profession, skill and who makes the materials. The choice goes to the URL and
// the server answers with the recipes (the children). Works as a plain form
// without script.

const field = "h-10 rounded-md border border-line bg-surface px-3 text-base text-fg sm:h-9 sm:text-sm";

export function Picker({ choice, market, children }: { choice: Choice; market: string; children: ReactNode }) {
  const router = useRouter();
  const form = useRef<HTMLFormElement>(null);
  const [pending, startTransition] = useTransition();

  function show(event?: FormEvent) {
    event?.preventDefault();
    const data = new FormData(form.current!);
    const text = (name: string) => (typeof data.get(name) === "string" ? (data.get(name) as string) : undefined);
    const next = parseChoice({ p: text("p"), skill: text("skill"), own: text("own"), sort: choice.sort });
    startTransition(() => router.push(`/crafting/recipes${choiceQuery(next, market)}`, { scroll: false }));
  }

  return (
    <div className="space-y-4">
      {/* A new choice from a link redraws the fields, so their defaults follow the URL. */}
      <form key={`${choice.profession}:${choice.skill}:${choice.ownOnly}`} ref={form} method="get" action="/crafting/recipes" onSubmit={show} className="flex flex-wrap items-end gap-x-3 gap-y-3">
        <input type="hidden" name="m" value={market} />
        {choice.sort !== "margin" ? <input type="hidden" name="sort" value={choice.sort} /> : null}
        <label className="flex min-w-0 flex-1 flex-col gap-1 text-sm text-fg-2 sm:flex-none">
          Profession
          <select name="p" defaultValue={choice.profession ? professionSlug(choice.profession) : ""} onChange={() => show()} className={`${field} sm:w-48`}>
            <option value="" disabled>
              Choose
            </option>
            {PROFESSIONS.map((p) => (
              <option key={p} value={professionSlug(p)}>
                {p}
              </option>
            ))}
          </select>
        </label>
        <label className="flex flex-col gap-1 text-sm text-fg-2">
          Skill
          <input name="skill" type="number" inputMode="numeric" min={1} max={SKILL_MAX} defaultValue={choice.skill} className={`${field} num w-20`} />
        </label>
        <button type="submit" className="h-10 rounded-md bg-button px-4 text-base font-medium text-button-fg hover:opacity-90 sm:h-9 sm:text-sm">
          Show
        </button>
        <label className="flex w-full items-center gap-2 py-1 text-sm text-fg-2 sm:w-auto sm:py-2">
          <input type="checkbox" name="own" value="1" defaultChecked={choice.ownOnly} onChange={() => show()} className="size-4 accent-(--button)" />
          Make materials with this profession only
        </label>
      </form>
      <div aria-busy={pending} className={`transition-opacity ${pending ? "opacity-50" : ""}`}>
        {children}
      </div>
    </div>
  );
}
