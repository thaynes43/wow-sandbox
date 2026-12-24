import type { ReactNode } from "react";
import { EQUIPMENT_SLOTS, slotName, type GearCharacter, type GearPiece, type GearSpec, type WornGear } from "@wow/gear";
import { makeMain } from "../actions";
import { compareGear, type Cell } from "../_lib/compare";
import { missingText, placeText, talentsText } from "../_lib/words";
import { Ago } from "./ago";
import { GearSource } from "./gear-source";
import { ItemLine, Tag } from "./item-line";

// Main spec and off spec slot by slot. On a phone the slot's name moves above
// its two pieces, so they still stand side by side. That takes the rows out of
// the table layout, so the roles are spelled out for screen readers.

type Known = { spec: GearSpec; gear: WornGear };

export const specLabel = (c: GearCharacter, spec: GearSpec): string => (c.specs.length < 2 ? "Spec" : spec.role === "main" ? "Main spec" : "Off spec");

export function SpecGear({ character: c, specs }: { character: GearCharacter; specs: { spec: GearSpec; gear: WornGear | null }[] }) {
  const known = specs.filter((s): s is Known => s.gear !== null);
  return (
    <div className="space-y-4">
      {/* First, because below twenty slots nobody would find it. */}
      {specs.map(({ spec, gear }) => (gear ? null : <NotRecorded key={spec.group} character={c} spec={spec} />))}
      {known.length > 0 ? <SpecTable character={c} specs={known} /> : null}
    </div>
  );
}

function SpecTable({ character: c, specs }: { character: GearCharacter; specs: Known[] }) {
  const two = specs.length === 2;
  const { rows, alsoEmpty } = compareGear(specs.map((s) => s.gear), EQUIPMENT_SLOTS);
  const row = two ? "grid grid-cols-2 sm:table-row" : "";
  const th = `px-3 text-left align-top font-normal text-fg-3 sm:w-28 sm:py-2.5 ${two ? "col-span-2 pt-2 text-xs sm:table-cell sm:text-sm" : "w-24 py-2.5 text-sm"}`;
  const td = `min-w-0 px-3 align-top text-sm [overflow-wrap:anywhere] ${two ? "pb-2.5 pt-0.5 sm:table-cell sm:w-[calc(50%-3.5rem)] sm:py-2.5" : "py-2.5"}`;
  return (
    <div className="overflow-clip rounded-lg border border-line bg-surface">
      <table role="table" aria-label="Gear by slot" className={`w-full table-fixed ${two ? "block sm:table" : ""}`}>
        <thead role="rowgroup" className={`sticky top-0 z-10 bg-surface ${two ? "block sm:table-header-group" : ""}`}>
          <tr role="row" className={`${row} shadow-[inset_0_-1px_0_var(--border)]`}>
            <th role="columnheader" scope="col" className={two ? "sr-only sm:not-sr-only sm:w-28" : "w-24 sm:w-28"}>
              <span className="sr-only">Slot</span>
            </th>
            {specs.map(({ spec }) => (
              <th role="columnheader" scope="col" key={spec.group} className="min-w-0 px-3 py-2.5 text-left align-top text-sm font-normal">
                <SpecName character={c} spec={spec} />
              </th>
            ))}
          </tr>
        </thead>
        <tbody role="rowgroup" className={`divide-y divide-line ${two ? "block sm:table-row-group" : ""}`}>
          <tr role="row" className={row}>
            <th role="rowheader" scope="row" className={th}>
              Gear from
            </th>
            {specs.map(({ spec, gear }) => (
              <td role="cell" key={spec.group} className={td}>
                <Source character={c} spec={spec} gear={gear} />
              </td>
            ))}
          </tr>
          {rows.map(({ slot, cells, same }) => {
            const quiet = !same && cells.every((cell) => cell.kind !== "piece");
            return (
              <tr role="row" key={slot} className={row}>
                <th role="rowheader" scope="row" className={th}>
                  {slotName(slot)}
                </th>
                {same ? (
                  <>
                    <td role="cell" className={`${td} col-span-2`}>
                      <Piece character={c} piece={same} both />
                    </td>
                    {/* Off on a phone only: `td` brings sm:table-cell. */}
                    <td role="cell" className={`${td} hidden text-fg-3`}>
                      Same
                    </td>
                  </>
                ) : (
                  cells.map((cell, n) => (
                    <td role="cell" key={specs[n]!.spec.group} className={`${td} ${quiet ? "text-fg-3" : ""}`}>
                      <Slot character={c} cell={cell} />
                    </td>
                  ))
                )}
              </tr>
            );
          })}
        </tbody>
      </table>
      {alsoEmpty.length > 0 ? <p className="border-t border-line px-3 py-2 text-xs text-fg-3">Also empty: {alsoEmpty.map(slotName).join(", ")}</p> : null}
    </div>
  );
}

const NOTHING: Record<Exclude<Cell["kind"], "piece">, string> = { empty: "Empty", two_handed: "Two-handed weapon", not_in_set: "Not in the set" };

function Slot({ character, cell }: { character: GearCharacter; cell: Cell }): ReactNode {
  if (cell.kind === "piece") return <Piece character={character} piece={cell.piece} />;
  return <span className="text-fg-3">{NOTHING[cell.kind]}</span>;
}

function Piece({ character: c, piece, both = false }: { character: GearCharacter; piece: GearPiece; both?: boolean }) {
  const { item, where } = piece;
  return (
    <ItemLine item={item}>
      {both ? <span className="sm:hidden"><Tag>Both specs</Tag></span> : null}
      {where?.place === "equipped" ? null : <Tag>{where ? placeText(where.place, [where.container]) : missingText(c)}</Tag>}
    </ItemLine>
  );
}

function SpecName({ character: c, spec }: { character: GearCharacter; spec: GearSpec }) {
  return (
    <>
      <span className="flex min-h-6 items-center justify-between gap-x-2">
        <span className="text-xs text-fg-3">{specLabel(c, spec)}</span>
        {spec.role === "off" ? (
          <form action={makeMain}>
            <input type="hidden" name="character" value={c.id} />
            <input type="hidden" name="group" value={spec.group} />
            <button type="submit" className="whitespace-nowrap rounded-md border border-line px-2 py-0.5 text-xs text-fg-2 hover:bg-surface-2">
              Make main
            </button>
          </form>
        ) : null}
      </span>
      <span className="mt-0.5 block font-semibold [overflow-wrap:anywhere]">{talentsText(spec)}</span>
    </>
  );
}

function Source({ character: c, spec, gear }: { character: GearCharacter; spec: GearSpec; gear: WornGear | null }) {
  const sets = c.sets?.names ?? [];
  const ago = gear ? <Ago at={gear.seenAt} /> : null;
  // A set that is gone from the game stays on offer until the person chooses something else.
  if (sets.length === 0 && spec.chosenSet === null) return gear ? <span className="text-fg-2">Last worn {ago}</span> : null;
  return (
    <>
      <GearSource
        character={c.id}
        group={spec.group}
        label={specLabel(c, spec)}
        chosen={spec.chosenSet}
        sets={sets}
        gone={spec.chosenSet !== null && !spec.chosenSetExists}
      />
      {gear ? <span className="mt-1 block text-xs text-fg-3">{gear.from === "last_worn" ? <>Worn {ago}</> : <>As of {ago}</>}</span> : null}
    </>
  );
}

/** A spec whose gear nobody has seen: what to do, and an equipment set in the meantime. */
function NotRecorded({ character: c, spec }: { character: GearCharacter; spec: GearSpec }) {
  return (
    <section aria-label={specLabel(c, spec)} className="space-y-3 rounded-lg border border-line bg-surface px-3 py-3 text-sm">
      <div>
        <SpecName character={c} spec={spec} />
      </div>
      <p className="text-fg-2">No gear recorded for this spec yet. Play it for two minutes without changing gear, log out, then upload again.</p>
      <Source character={c} spec={spec} gear={null} />
    </section>
  );
}
