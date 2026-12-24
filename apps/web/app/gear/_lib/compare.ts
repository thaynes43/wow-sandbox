import type { GearPiece, WornGear } from "@wow/gear";

// The gear of a character's specs side by side: which slots to list, and where
// both specs use the same piece. No server code here.

export type Cell =
  | { kind: "piece"; piece: GearPiece }
  | { kind: "empty" }
  /** The off hand of a two-handed weapon. */
  | { kind: "two_handed" }
  /** An equipment set leaves this slot as it is. */
  | { kind: "not_in_set" };

export interface SlotRow {
  slot: number;
  /** One per gear, in the order given. */
  cells: Cell[];
  /** Set when both use this one piece: as it was seen last. */
  same: GearPiece | null;
}

/** The game's equipment slots in the character window's order, as @wow/gear lists them. */
type Slots = readonly (readonly [slot: number, name: string])[];

/** Shirt, tabard and ammo: nobody misses these, so without anything in them they get no row. */
const MINOR = new Set([4, 19, 0]);
/** Which of the two a ring or a trinket is in makes no difference. */
const PAIRS = [
  [11, 12],
  [13, 14],
] as const;

/** The same copy; or, for two that are in no place that was seen, two nobody could tell apart. */
export function samePiece(a: GearPiece, b: GearPiece): boolean {
  if (a.where && b.where) return a.where.place === b.where.place && a.where.container === b.where.container && a.where.slot === b.where.slot;
  return !a.where && !b.where && looks(a) === looks(b);
}
const looks = ({ item: i }: GearPiece) => JSON.stringify([i.itemId, i.enchant?.id, i.gems.map((g) => g.id), i.bonusIds]);

type BySlot = ReadonlyMap<number, GearPiece>;
const bySlot = (gear: WornGear): BySlot => new Map(gear.pieces.map((p) => [p.slot, p]));

/** The slots of `off` to show beside those of `main`: a pair of rings or trinkets changes places when more of it is then beside itself. */
function besides(main: BySlot, off: BySlot): (slot: number) => number {
  const same = (a: number, b: number) => {
    const [one, other] = [main.get(a), off.get(b)];
    return one && other && samePiece(one, other) ? 1 : 0;
  };
  const turned = PAIRS.filter(([a, b]) => same(a, b) + same(b, a) > same(a, a) + same(b, b));
  return (slot) => {
    const pair = turned.find((p) => (p as readonly number[]).includes(slot));
    return pair ? pair[0] + pair[1] - slot : slot;
  };
}

function cellOf(gear: WornGear, pieces: BySlot, slot: number): Cell {
  const piece = pieces.get(slot);
  if (piece) return { kind: "piece", piece };
  if (gear.ignored.includes(slot)) return { kind: "not_in_set" };
  return { kind: gear.empty.includes(slot) ? "empty" : "two_handed" };
}

/** One gear, or the main spec's and the off spec's. `alsoEmpty` are the minor slots that got no row. */
export function compareGear(gears: readonly WornGear[], slots: Slots): { rows: SlotRow[]; alsoEmpty: number[] } {
  const [main, off] = gears;
  const pieces = gears.map(bySlot);
  const beside = off ? besides(pieces[0]!, pieces[1]!) : (slot: number) => slot;
  const all = slots.map(([slot]): SlotRow => {
    const cells = gears.map((gear, n) => cellOf(gear, pieces[n]!, n === 0 ? slot : beside(slot)));
    const [a, b] = cells;
    const same = a?.kind === "piece" && b?.kind === "piece" && samePiece(a.piece, b.piece);
    return { slot, cells, same: same ? (main!.seenAt >= off!.seenAt ? a.piece : b.piece) : null };
  });
  const bare = (row: SlotRow) => MINOR.has(row.slot) && row.cells.every((c) => c.kind !== "piece");
  return { rows: all.filter((r) => !bare(r)), alsoEmpty: all.filter(bare).map((r) => r.slot) };
}
