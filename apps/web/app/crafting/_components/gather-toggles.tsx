"use client";

import { useRouter } from "next/navigation";
import { useOptimistic, useTransition } from "react";
import type { GatherKind } from "@wow/crafting/types";
import { planQuery, type PlanChoice } from "../_lib/plan-choice";
import { GATHERS } from "./labels";

/** What the player goes out for. Unticking one buys it instead, or drops what needs it. */
export function GatherToggles({ kinds, choice, market }: { kinds: GatherKind[]; choice: PlanChoice; market: string }) {
  const router = useRouter();
  const [pending, startTransition] = useTransition();
  const [without, setWithout] = useOptimistic(choice.without);

  function toggle(kind: GatherKind, on: boolean) {
    const next = on ? without.filter((k) => k !== kind) : [...without, kind];
    startTransition(() => {
      setWithout(next);
      router.replace(`/crafting${planQuery({ ...choice, without: next }, market)}`, { scroll: false });
    });
  }

  return (
    <fieldset aria-busy={pending} className="flex flex-wrap items-center gap-x-4 gap-y-1 text-sm">
      <legend className="float-left mr-4 py-1 text-fg-2">You gather</legend>
      {kinds.map((kind) => (
        <label key={kind} className="flex items-center gap-1.5 py-1">
          <input type="checkbox" checked={!without.includes(kind)} onChange={(e) => toggle(kind, e.target.checked)} className="size-4 accent-(--button)" />
          {GATHERS[kind]}
        </label>
      ))}
    </fieldset>
  );
}
