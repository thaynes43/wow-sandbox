"use client";

import { useRouter } from "next/navigation";
import { useId, useMemo, useOptimistic, useState, useTransition, type FormEvent, type ReactNode } from "react";
import { CRATES, MATERIALS, PLAN_LIMITS, PROFESSIONS, REWARDS, searchRewards, type Faction, type Reward } from "@wow/favor/data";
import { ItemName } from "../../auctions/_components/item-name";
import { ItemTip, tip, TipButton } from "../../auctions/_components/item-tip";
import { choiceQuery, type Choice, type Entry } from "../_lib/choice";
import { Unconfirmed } from "./unconfirmed";

// Rewards and the few things that change the plan. Every change goes to the
// URL, and the server answers with the new plan (the children). Ticks show at
// once; the plan dims until its answer is there.

type Group = "all" | (typeof PROFESSIONS)[number] | "none";
const GROUPS: { value: Group; label: string }[] = [
  { value: "all", label: "All" },
  ...PROFESSIONS.map((p) => ({ value: p, label: p })),
  { value: "none", label: "Other" },
];

const field = "rounded-md border border-line bg-surface px-3 py-2 text-base text-fg placeholder:text-fg-3 sm:text-sm";
const card = "rounded-lg border border-line bg-surface";
const DETAILS: Partial<Record<Reward["kind"], string>> = { title: "Title", tabard: "Tabard", toy: "Toy", pet: "Pet", mount: "Mount" };

/** "Plans: Guard's Boots" reads as "Guard's Boots" where the profession is already clear. */
const shortName = (name: string) => name.replace(/^(Recipe|Plans|Formula|Schematic|Pattern): /, "");
const nameFor = (reward: Reward, faction: Faction) => (faction === "horde" && reward.hordeName) || reward.name;
const idFor = (reward: Reward, faction: Faction) => (faction === "horde" && reward.hordeItemId) || reward.itemId;

/** What each reward does in one line, by item id; null when Blizzard has no record of it. */
type RewardLines = Readonly<Record<number, string | null>>;
const byId = new Map(REWARDS.map((r) => [r.itemId, r]));
const supplies = new Map([...CRATES, ...MATERIALS].map((i) => [i.itemId, i]));

function withQuantity(entries: Entry[], itemId: number, quantity: number): Entry[] {
  if (quantity < 1) return entries.filter((e) => e.itemId !== itemId);
  if (entries.some((e) => e.itemId === itemId)) return entries.map((e) => (e.itemId === itemId ? { itemId, quantity } : e));
  return [...entries, { itemId, quantity }];
}

export function Chooser({
  choice: saved,
  market,
  faction,
  lines,
  children,
}: {
  choice: Choice;
  market: string | undefined;
  faction: Faction;
  lines: RewardLines;
  children: ReactNode;
}) {
  const router = useRouter();
  const [pending, startTransition] = useTransition();
  const [choice, setChoice] = useOptimistic(saved);
  // Someone opening a shared plan came for the plan, so the list starts closed.
  const [open, setOpen] = useState(saved.rewards.length === 0);

  function change(next: Partial<Choice>) {
    startTransition(() => {
      const updated = { ...choice, ...next };
      setChoice(updated);
      router.replace(`/favor${choiceQuery(updated, market)}`, { scroll: false });
    });
  }

  const chosen = choice.rewards.flatMap((entry) => {
    const reward = byId.get(entry.itemId);
    return reward ? [{ ...entry, reward }] : [];
  });
  const total = chosen.reduce((sum, c) => sum + c.reward.favor * c.quantity, 0);

  return (
    <div className="space-y-6">
      <form method="get" action="/favor" className="space-y-4" onSubmit={(e: FormEvent) => e.preventDefault()}>
        {market ? <input type="hidden" name="m" value={market} /> : null}

        <section aria-labelledby="rewards" className={card}>
          <h2 id="rewards">
            <button
              type="button"
              aria-expanded={open}
              aria-controls="reward-list"
              onClick={() => setOpen(!open)}
              className="flex w-full items-center gap-3 rounded-lg px-4 py-3 text-left text-base font-medium hover:bg-surface-2"
            >
              Rewards
              {chosen.length > 0 ? (
                <span className="text-sm font-normal text-fg-2">
                  {chosen.length} chosen · <span className="num">{total.toLocaleString("en-US")}</span> favor
                </span>
              ) : null}
              <svg aria-hidden viewBox="0 0 16 16" className={`ml-auto size-4 text-fg-3 ${open ? "rotate-180" : ""}`} fill="none" stroke="currentColor" strokeWidth="1.75">
                <path d="m3.5 6 4.5 4.5L12.5 6" strokeLinecap="round" strokeLinejoin="round" />
              </svg>
            </button>
          </h2>
          {open ? (
            <div id="reward-list" className="border-t border-line">
              <RewardList choice={choice} faction={faction} lines={lines} onPick={(rewards) => change({ rewards })} />
            </div>
          ) : null}
          {chosen.length > 0 ? (
            <div className="border-t border-line-strong">
              <h3 className="px-4 pt-3 text-xs text-fg-3" id="chosen">
                Chosen
              </h3>
              <ul className="divide-y divide-line" aria-labelledby="chosen">
                {chosen.map(({ reward, quantity }) => (
                <li key={reward.itemId} className="grid grid-cols-[minmax(0,1fr)_auto_auto] items-center gap-x-3 px-4 py-2 text-sm">
                  <span>
                    <ItemTip id={idFor(reward, faction)} name={shortName(nameFor(reward, faction))} quality={reward.quality} className="font-medium" />
                  </span>
                  <span className="flex items-center" role="group" aria-label={`Quantity of ${nameFor(reward, faction)}`}>
                    <Step label="One less" onClick={() => change({ rewards: withQuantity(choice.rewards, reward.itemId, quantity - 1) })}>
                      −
                    </Step>
                    <span className="num w-7 text-center">{quantity}</span>
                    <Step label="One more" disabled={quantity >= PLAN_LIMITS.rewardQuantity} onClick={() => change({ rewards: withQuantity(choice.rewards, reward.itemId, quantity + 1) })}>
                      +
                    </Step>
                  </span>
                  <span className="num w-20 text-right text-fg-2">{(reward.favor * quantity).toLocaleString("en-US")} favor</span>
                  <WhatItDoes line={lines[idFor(reward, faction)]} className="col-span-3" />
                </li>
              ))}
              </ul>
            </div>
          ) : null}
        </section>

        <Options choice={choice} onChange={change} />
        <noscript>
          <button type="submit" className="rounded-md bg-button px-4 py-2 text-sm font-medium text-button-fg">
            Show plan
          </button>
        </noscript>
      </form>

      <div aria-busy={pending} className={`transition-opacity ${pending ? "opacity-50" : ""}`}>
        {children}
      </div>
    </div>
  );
}

function Step({ label, disabled, onClick, children }: { label: string; disabled?: boolean; onClick: () => void; children: ReactNode }) {
  return (
    <button
      type="button"
      aria-label={label}
      disabled={disabled}
      onClick={onClick}
      className="flex size-8 items-center justify-center rounded-md border border-line text-base text-fg-2 hover:bg-surface-2 hover:text-fg disabled:opacity-40"
    >
      {children}
    </button>
  );
}

/** Blizzard's words, cut to two lines; the card has them all. */
function WhatItDoes({ line, className }: { line: string | null | undefined; className: string }) {
  if (line === undefined) return null;
  return <span className={`line-clamp-2 text-xs ${line ? "text-fg-2" : "text-fg-3"} ${className}`}>{line ?? "Blizzard has no record of this item."}</span>;
}

function RewardList({
  choice,
  faction,
  lines,
  onPick,
}: {
  choice: Choice;
  faction: Faction;
  lines: RewardLines;
  onPick: (rewards: Entry[]) => void;
}) {
  const searchId = useId();
  const [group, setGroup] = useState<Group>("all");
  const [query, setQuery] = useState("");
  const shown = useMemo(() => searchRewards({ profession: group === "all" ? undefined : group, query, lines }), [group, query, lines]);
  const picked = new Set(choice.rewards.map((r) => r.itemId));

  return (
    <>
      <div className="space-y-3 px-4 py-3">
        <label htmlFor={searchId} className="sr-only">
          Search rewards
        </label>
        <input
          id={searchId}
          type="search"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          placeholder="Search rewards"
          autoComplete="off"
          maxLength={64}
          className={`w-full ${field}`}
        />
        <div role="group" aria-label="Profession" className="-mx-4 flex gap-1.5 overflow-x-auto px-4 pb-1 sm:flex-wrap sm:overflow-visible">
          {GROUPS.map((g) => (
            <button
              key={g.value}
              type="button"
              aria-pressed={group === g.value}
              onClick={() => setGroup(g.value)}
              className={`whitespace-nowrap rounded-md border px-2.5 py-1 text-sm ${
                group === g.value ? "border-line-strong bg-surface-2 font-medium text-fg" : "border-line text-fg-2 hover:bg-surface-2"
              }`}
            >
              {g.label}
            </button>
          ))}
        </div>
      </div>
      {shown.length === 0 ? (
        <p className="border-t border-line px-4 py-6 text-sm text-fg-2">No rewards match.</p>
      ) : (
        <ul className="max-h-96 divide-y divide-line overflow-y-auto overscroll-contain border-t border-line" tabIndex={0} aria-label="Rewards">
          {shown.map((reward) => (
            <li key={reward.itemId} className="relative">
              <label className="grid cursor-pointer grid-cols-[auto_minmax(0,1fr)_auto] gap-x-3 px-4 py-2.5 text-sm hover:bg-surface-2 has-[:checked]:bg-surface-2">
                <input
                  type="checkbox"
                  name="r"
                  value={reward.itemId}
                  checked={picked.has(reward.itemId)}
                  onChange={(e) => onPick(withQuantity(choice.rewards, reward.itemId, e.target.checked ? 1 : 0))}
                  className="mt-0.5 size-4 shrink-0 accent-(--button)"
                  {...tip(idFor(reward, faction))}
                />
                <span>
                  <ItemName name={shortName(nameFor(reward, faction))} quality={reward.quality} tip={idFor(reward, faction)} className="font-medium" />
                </span>
                <span className="num text-right text-fg-2 any-pointer-coarse:mr-7">
                  {reward.favor.toLocaleString("en-US")} favor
                  {reward.copper ? <span className="text-xs text-fg-3"> + {reward.copper / 10_000}g</span> : null}
                </span>
                <WhatItDoes line={lines[idFor(reward, faction)]} className="col-span-2 col-start-2" />
                <span className="col-span-2 col-start-2 text-xs text-fg-3">
                  {[
                    group === "all" && reward.kind === "recipe" ? reward.profession : DETAILS[reward.kind],
                    reward.skill ? `skill ${reward.skill}` : null,
                    reward.standing,
                  ]
                    .filter(Boolean)
                    .join(" · ")}
                  {reward.status === "unconfirmed" ? (
                    <>
                      {" "}
                      <Unconfirmed title={reward.note} />
                    </>
                  ) : null}
                  {reward.note && reward.status === "confirmed" ? <span className="block">{reward.note}</span> : null}
                </span>
              </label>
              <TipButton id={idFor(reward, faction)} name={nameFor(reward, faction)} className="absolute right-2 top-1" />
            </li>
          ))}
        </ul>
      )}
    </>
  );
}

function Options({ choice, onChange }: { choice: Choice; onChange: (next: Partial<Choice>) => void }) {
  const id = useId();
  const [item, setItem] = useState("");
  const [quantity, setQuantity] = useState("");
  const owned = choice.owned.flatMap((o) => {
    const found = supplies.get(o.itemId);
    return found ? [{ ...o, item: found }] : [];
  });

  function add() {
    const count = Math.min(PLAN_LIMITS.ownedQuantity, Math.trunc(Number(quantity)));
    if (!item || !(count > 0)) return;
    onChange({ owned: withQuantity(choice.owned, Number(item), count) });
    setItem("");
    setQuantity("");
  }

  return (
    <section aria-label="Your character" className={`${card} space-y-4 p-4`}>
      <div className="grid grid-cols-2 gap-x-4 gap-y-3 sm:flex sm:flex-wrap sm:items-end">
        {choice.rewards.length === 0 ? (
          <NumberField label="Or a favor amount" name="f" value={choice.favor ?? 0} min={0} max={PLAN_LIMITS.amount} onCommit={(favor) => onChange({ favor: favor || null })} />
        ) : null}
        <NumberField label="Favor you have" name="have" value={choice.held} min={0} max={PLAN_LIMITS.amount} onCommit={(held) => onChange({ held })} />
        <NumberField label="Your level" name="lvl" value={choice.level} min={PLAN_LIMITS.levelMin} max={PLAN_LIMITS.levelMax} onCommit={(level) => onChange({ level })} />
        <label className="col-span-2 flex items-start gap-2.5 py-2 text-sm sm:ml-2">
          <input
            type="checkbox"
            name="new"
            value="1"
            checked={choice.firstCrates}
            onChange={(e) => onChange({ firstCrates: e.target.checked })}
            className="mt-0.5 size-4 shrink-0 accent-(--button)"
          />
          <span>
            Never handed in a crate <span className="text-fg-3">(50 favor extra from the first)</span>
          </span>
        </label>
      </div>

      <details open={owned.length > 0 || undefined}>
        <summary className="w-fit cursor-pointer text-sm text-fg-2" id={`${id}-owned`}>
          Crates and materials you have
        </summary>
        {owned.length > 0 ? (
          <ul className="mt-2 flex flex-wrap gap-1.5" aria-labelledby={`${id}-owned`}>
            {owned.map((o) => (
              <li key={o.itemId}>
                <button
                  type="button"
                  onClick={() => onChange({ owned: withQuantity(choice.owned, o.itemId, 0) })}
                  aria-label={`Remove ${o.quantity} ${o.item.name}`}
                  {...tip(o.itemId)}
                  className="flex items-center gap-1.5 rounded-md border border-line px-2.5 py-1 text-sm hover:bg-surface-2"
                >
                  <span className="num">{o.quantity.toLocaleString("en-US")}</span> {o.item.name}
                  <span aria-hidden className="text-fg-3">
                    ×
                  </span>
                </button>
              </li>
            ))}
          </ul>
        ) : null}
        <div className="mt-2 flex gap-2">
          <select aria-label="Crate or material" value={item} onChange={(e) => setItem(e.target.value)} className={`min-w-0 flex-1 sm:max-w-72 ${field}`}>
            <option value="">Choose one</option>
            <optgroup label="Crates">
              {CRATES.map((c) => (
                <option key={c.itemId} value={c.itemId}>
                  {c.name.replace("Waylaid Crate: ", "")}
                </option>
              ))}
            </optgroup>
            <optgroup label="Materials">
              {[...MATERIALS]
                .sort((a, b) => a.name.localeCompare(b.name))
                .map((m) => (
                  <option key={m.itemId} value={m.itemId}>
                    {m.name}
                  </option>
                ))}
            </optgroup>
          </select>
          <input
            type="number"
            inputMode="numeric"
            min={1}
            max={PLAN_LIMITS.ownedQuantity}
            value={quantity}
            onChange={(e) => setQuantity(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter") {
                e.preventDefault();
                add();
              }
            }}
            placeholder="How many"
            aria-label="How many"
            className={`w-28 ${field}`}
          />
          <button type="button" onClick={add} className="rounded-md border border-line px-3 py-2 text-sm font-medium hover:bg-surface-2">
            Add
          </button>
        </div>
      </details>
    </section>
  );
}

/** A number that takes effect when the field is left or Enter is pressed. */
function NumberField({
  label,
  name,
  value,
  min,
  max,
  onCommit,
}: {
  label: string;
  name: string;
  value: number;
  min: number;
  max: number;
  onCommit: (value: number) => void;
}) {
  const id = useId();
  function commit(input: HTMLInputElement) {
    const next = Math.min(max, Math.max(min, Math.trunc(Number(input.value)) || min));
    if (next !== value) onCommit(next);
    else input.value = next === 0 ? "" : String(next);
  }
  return (
    <div>
      <label htmlFor={id} className="block text-xs text-fg-3">
        {label}
      </label>
      <input
        // A new value from outside (the URL) replaces what is in the field.
        key={value}
        id={id}
        name={name}
        type="number"
        inputMode="numeric"
        min={min}
        max={max}
        defaultValue={value === 0 ? "" : value}
        placeholder="0"
        onBlur={(e) => commit(e.currentTarget)}
        onKeyDown={(e) => {
          if (e.key === "Enter") {
            e.preventDefault();
            commit(e.currentTarget);
          }
        }}
        className={`mt-1 w-full sm:w-32 ${field}`}
      />
    </div>
  );
}
