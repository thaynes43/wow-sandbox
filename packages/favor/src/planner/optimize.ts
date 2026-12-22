// Chooses crates and bundles for a favor target. Pure and exact: no data, no
// database, no rounding. See ADR-004 for the rule and why this method.
//
// Why it can be exact and fast. Buying walks up the listings, so each further
// unit of an item costs at least as much as the last: the cost of n bundles is
// convex in n. Merging the cheapest next bundle among several materials keeps
// it convex. That leaves a knapsack over favor whose steps are convex curves,
// and combining a table with a convex curve needs O(n log n) work, not O(n²).
//
// Two plans come out: the cheapest one, and the one with the fewest parts that
// costs at most `extraPercent` more. A part is a kind of crate to handle or a
// thing to buy.

export interface PriceStep {
  /** Copper for one unit. */
  unitPrice: number;
  quantity: number;
}

export interface Supply {
  /** Units already owned; used first, at no cost. */
  owned: number;
  /** What is listed, in any order. */
  levels: readonly PriceStep[];
}

export interface CrateKind {
  /** The empty crate's item. */
  item: number;
  favor: number;
  /** Bundles that fill it; one per crate. */
  fills: readonly { item: number; quantity: number }[];
}

export interface Problem {
  kinds: readonly CrateKind[];
  supplies: ReadonlyMap<number, Supply>;
  /** Favor to earn; at least 1. */
  target: number;
  /** How much dearer than the cheapest plan the simple one may be, in percent. */
  extraPercent: number;
}

/** `crates` crates of one kind, all filled with the same bundle. Indexes into the problem. */
export interface Use {
  kind: number;
  fill: number;
  crates: number;
}

export interface Purchase {
  item: number;
  needed: number;
  owned: number;
  bought: number;
  cost: number;
  /** Cheapest and dearest unit bought; null when nothing is. */
  unitFrom: number | null;
  unitTo: number | null;
}

export interface Solution {
  uses: Use[];
  purchases: Purchase[];
  favor: number;
  cost: number;
  /** Kinds of crate plus different things to buy. */
  parts: number;
}

export interface Outcome {
  /** The target, or less when owned and listed goods cannot fill enough crates. */
  reachable: number;
  /** Both null when not one crate can be filled. */
  cheapest: Solution | null;
  simplest: Solution | null;
}

/** An asking price above a million gold for one unit is not an offer; it also keeps sums exact. */
export const MAX_UNIT_PRICE = 10_000_000_000;

// ---------------------------------------------------------------- supply

/** What q units of one item cost, buying the cheapest listings first. */
class Stock {
  readonly owned: number;
  readonly total: number;
  readonly #levels: PriceStep[];
  readonly #quantityTo: number[] = [];
  readonly #costTo: number[] = [];

  constructor(supply: Supply | undefined) {
    this.owned = Math.max(0, Math.trunc(supply?.owned ?? 0));
    this.#levels = (supply?.levels ?? [])
      .filter((l) => l.quantity > 0 && l.unitPrice >= 0 && l.unitPrice <= MAX_UNIT_PRICE)
      .sort((a, b) => a.unitPrice - b.unitPrice);
    let quantity = this.owned;
    let cost = 0;
    for (const level of this.#levels) {
      quantity += level.quantity;
      cost += level.quantity * level.unitPrice;
      this.#quantityTo.push(quantity);
      this.#costTo.push(cost);
    }
    this.total = quantity;
  }

  /** Infinity when that many do not exist: a missing price is never free. */
  cost(units: number): number {
    if (units <= this.owned) return 0;
    if (units > this.total) return Infinity;
    const i = this.#levelOf(units);
    return this.#costTo[i]! - (this.#quantityTo[i]! - units) * this.#levels[i]!.unitPrice;
  }

  unitPriceAt(unit: number): number | null {
    return unit <= this.owned || unit > this.total ? null : this.#levels[this.#levelOf(unit)]!.unitPrice;
  }

  /** The first level that reaches the given unit. */
  #levelOf(unit: number): number {
    let lo = 0;
    let hi = this.#quantityTo.length - 1;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (this.#quantityTo[mid]! >= unit) hi = mid;
      else lo = mid + 1;
    }
    return lo;
  }
}

/** Prices a set of uses, each item's whole quantity at once however many crates share it. */
export function evaluate(problem: Problem, uses: readonly Use[]): Solution {
  return evaluateWith(problem, (item) => new Stock(problem.supplies.get(item)), uses);
}

function evaluateWith(problem: Problem, stock: (item: number) => Stock, uses: readonly Use[]): Solution {
  const needed = new Map<number, number>();
  const add = (item: number, quantity: number) => needed.set(item, (needed.get(item) ?? 0) + quantity);
  let favor = 0;
  const kinds = new Set<number>();
  for (const use of uses) {
    const kind = problem.kinds[use.kind]!;
    const fill = kind.fills[use.fill]!;
    favor += kind.favor * use.crates;
    kinds.add(use.kind);
    add(kind.item, use.crates);
    add(fill.item, fill.quantity * use.crates);
  }
  let cost = 0;
  let things = 0;
  const purchases: Purchase[] = [];
  for (const [item, quantity] of needed) {
    const s = stock(item);
    const itemCost = s.cost(quantity);
    const bought = Math.max(0, quantity - s.owned);
    cost += itemCost;
    if (bought > 0) things++;
    purchases.push({
      item,
      needed: quantity,
      owned: quantity - bought,
      bought,
      cost: itemCost,
      unitFrom: bought > 0 ? s.unitPriceAt(s.owned + 1) : null,
      unitTo: bought > 0 ? s.unitPriceAt(quantity) : null,
    });
  }
  return { uses: [...uses], purchases, favor, cost, parts: kinds.size + things };
}

// ---------------------------------------------------------------- curves

/**
 * One way to handle one kind of crate: which materials, and whether each thing
 * is bought or only taken from what is owned. `cost[m]` is the price of
 * `start + m` crates and is convex in m.
 */
interface Curve {
  parts: number;
  start: number;
  cost: Float64Array;
  /** picks[m] is the fill of the (m+1)th crate after `start`. */
  picks: Uint8Array;
}

/** Costs of the 1st, 2nd, … bundle of `quantity` units after `skip` units are gone. Never decreasing. */
function bundleCosts(stock: Stock, quantity: number, skip: number, max: number, ownedOnly: boolean): number[] {
  const costs: number[] = [];
  const limit = ownedOnly ? stock.owned : stock.total;
  let before = stock.cost(skip);
  for (let n = 1; n <= max && skip + quantity * n <= limit; n++) {
    const after = stock.cost(skip + quantity * n);
    costs.push(after - before);
    before = after;
  }
  return costs;
}

/** True when `a` is never worse than `b`: no more parts, and no dearer for any count b allows. */
function dominates(a: Curve, b: Curve): boolean {
  if (a.parts > b.parts || a.cost.length < b.cost.length) return false;
  for (let m = 0; m < b.cost.length; m++) if (a.cost[m]! > b.cost[m]!) return false;
  return true;
}

// ---------------------------------------------------------------- shared materials

/**
 * Two kinds of crate that take the same material draw on one supply, so their
 * costs are not independent. All but the last user of a shared material get a
 * fixed number of crates here, tried one after another; the last user then
 * starts further up the listings. With nothing shared (the game today) there is
 * exactly one, empty, assignment.
 */
interface Assignment {
  /** Crates fixed per kind and fill. */
  fixed: Map<number, Map<number, number>>;
  /** Units of a shared item the fixed crates use. */
  used: Map<number, number>;
}

class Planner {
  readonly #problem: Problem;
  readonly #stocks = new Map<number, Stock>();
  /** Favor is counted in units of the greatest common divisor of all kinds. */
  readonly #unit: number;
  readonly #goal: number;
  readonly #size: number;
  /** Fills that can be bought or are owned at least once; kinds without any are left out. */
  readonly #usable: { kind: number; fills: number[]; max: number }[] = [];
  /** For each shared item, its users except the last. */
  readonly #fixedUsers: { kind: number; fill: number; item: number; quantity: number; max: number }[] = [];
  readonly #shared = new Set<number>();

  constructor(problem: Problem) {
    this.#problem = problem;
    this.#unit = problem.kinds.reduce((a, k) => gcd(a, k.favor), 0) || 1;
    this.#goal = Math.max(1, Math.ceil(problem.target / this.#unit));
    const largest = problem.kinds.reduce((a, k) => Math.max(a, k.favor / this.#unit), 1);
    // A plan that could drop a crate and still reach the goal is never needed,
    // so no plan needs to earn more than goal + largest - 1.
    this.#size = this.#goal + largest;

    const users = new Map<number, { kind: number; fill: number; item: number; quantity: number; max: number }[]>();
    problem.kinds.forEach((kind, k) => {
      const most = Math.min(Math.floor((this.#size - 1) / (kind.favor / this.#unit)), this.stock(kind.item).total);
      const fills: number[] = [];
      let fillable = 0;
      kind.fills.forEach((fill, f) => {
        const max = Math.min(most, Math.floor(this.stock(fill.item).total / fill.quantity));
        if (max < 1) return;
        fills.push(f);
        fillable += max;
        const list = users.get(fill.item) ?? [];
        list.push({ kind: k, fill: f, item: fill.item, quantity: fill.quantity, max });
        users.set(fill.item, list);
      });
      if (fills.length > 0) this.#usable.push({ kind: k, fills, max: Math.min(most, fillable) });
    });
    for (const [item, list] of users) {
      if (list.length < 2) continue;
      this.#shared.add(item);
      this.#fixedUsers.push(...list.slice(0, -1));
    }
  }

  stock(item: number): Stock {
    let stock = this.#stocks.get(item);
    if (!stock) {
      stock = new Stock(this.#problem.supplies.get(item));
      this.#stocks.set(item, stock);
    }
    return stock;
  }

  evaluate(uses: readonly Use[]): Solution {
    return evaluateWith(this.#problem, (item) => this.stock(item), uses);
  }

  *#assignments(index = 0, current: Assignment = { fixed: new Map(), used: new Map() }): Generator<Assignment> {
    const user = this.#fixedUsers[index];
    if (!user) {
      yield current;
      return;
    }
    for (let n = 0; n <= user.max; n++) {
      const used = (current.used.get(user.item) ?? 0) + n * user.quantity;
      if (used > this.stock(user.item).total) break;
      const fixed = new Map(current.fixed);
      if (n > 0) fixed.set(user.kind, new Map(fixed.get(user.kind)).set(user.fill, n));
      yield* this.#assignments(index + 1, { fixed, used: new Map(current.used).set(user.item, used) });
    }
  }

  /**
   * Every sensible way to handle one kind. With `maxParts` null, only the
   * cheapest way for each count, parts ignored.
   */
  #curves(usable: { kind: number; fills: number[]; max: number }, a: Assignment, maxParts: number | null): Curve[] {
    const kind = this.#problem.kinds[usable.kind]!;
    const fixed = a.fixed.get(usable.kind);
    const start = fixed ? [...fixed.values()].reduce((x, y) => x + y, 0) : 0;
    const crate = this.stock(kind.item);
    if (start > crate.total) return [];
    const room = Math.min(usable.max, crate.total) - start;
    const free = usable.fills.filter(
      (f) => !this.#fixedUsers.some((u) => u.kind === usable.kind && u.fill === f),
    );

    // The ways to take each material: not at all, from what is owned, or buying.
    const ways = free.map((f) => {
      const { item, quantity } = kind.fills[f]!;
      const skip = a.used.get(item) ?? 0;
      const stock = this.stock(item);
      const buying = { fill: f, parts: skip > stock.owned ? 0 : 1, costs: bundleCosts(stock, quantity, skip, room, false) };
      const owned = { fill: f, parts: 0, costs: bundleCosts(stock, quantity, skip, room, true) };
      if (maxParts === null) return [buying];
      return skip <= stock.owned && owned.costs.length > 0 ? [owned, buying] : [buying];
    });

    let selections: { fill: number; parts: number; costs: number[] }[][] = [[]];
    for (const options of ways) {
      selections =
        maxParts === null
          ? selections.map((s) => [...s, ...options])
          : selections.flatMap((s) => [s, ...options.map((o) => [...s, o])]);
    }

    const curves: Curve[] = [];
    for (const ownedCrates of maxParts !== null && crate.owned > 0 && crate.owned >= start ? [true, false] : [false]) {
      const crateCosts = bundleCosts(crate, 1, start, room, ownedCrates);
      for (const selection of selections) {
        const parts =
          maxParts === null ? 0 : 1 + (ownedCrates ? 0 : 1) + selection.reduce((sum, s) => sum + s.parts, 0);
        if (maxParts !== null && parts > maxParts) continue;
        if (selection.length === 0 && start === 0) continue;
        curves.push(mergeCurve(parts, start, crate.cost(start), crateCosts, selection));
      }
    }
    if (maxParts === null) return curves;
    curves.sort((x, y) => x.parts - y.parts || y.cost.length - x.cost.length);
    const kept: Curve[] = [];
    for (const curve of curves) if (!kept.some((k) => dominates(k, curve))) kept.push(curve);
    return kept;
  }

  /**
   * The best plan for one limit on parts (null for none): fewest parts among
   * those costing at most `limit`, then cheapest. Also the most favor any plan
   * can earn, up to the size of the table.
   */
  search(maxParts: number | null, limit: number): { best: Use[] | null; most: number } {
    let best: { parts: number; cost: number; uses: Use[] } | null = null;
    let most = 0;
    for (const a of this.#assignments()) {
      let base = 0;
      let baseParts = 0;
      for (const [item, used] of a.used) {
        base += this.stock(item).cost(used);
        if (maxParts !== null && used > this.stock(item).owned) baseParts++;
      }
      if (base > limit || (maxParts !== null && baseParts > maxParts)) continue;
      const steps: Step[] = this.#usable.map((u) => ({
        kind: u.kind,
        favor: this.#problem.kinds[u.kind]!.favor / this.#unit,
        required: a.fixed.has(u.kind),
        fixed: a.fixed.get(u.kind),
        curves: this.#curves(u, a, maxParts),
      }));
      const table = fillTable(steps, this.#size, (maxParts ?? 0) - baseParts);

      let found: { layer: number; favor: number; cost: number } | null = null;
      table.costs.forEach((row, layer) => {
        for (let favor = 0; favor < row.length; favor++) {
          const cost = row[favor]! + base;
          if (cost === Infinity) continue;
          most = Math.max(most, favor);
          if (favor < this.#goal || cost > limit) continue;
          if (!found || layer < found.layer || (layer === found.layer && cost < found.cost)) found = { layer, favor, cost };
        }
      });
      // The compiler does not see the assignments inside forEach.
      const hit = found as { layer: number; favor: number; cost: number } | null;
      if (!hit) continue;
      const parts = hit.layer + baseParts;
      if (!best || parts < best.parts || (parts === best.parts && hit.cost < best.cost)) {
        best = { parts, cost: hit.cost, uses: traceBack(steps, table.choices, hit.layer, hit.favor) };
      }
    }
    return { best: best?.uses ?? null, most: Math.min(most, this.#goal) * this.#unit };
  }
}

function mergeCurve(
  parts: number,
  start: number,
  startCost: number,
  crateCosts: number[],
  materials: { fill: number; costs: number[] }[],
): Curve {
  const length = Math.min(crateCosts.length, materials.reduce((n, m) => n + m.costs.length, 0));
  const cost = new Float64Array(length + 1);
  const picks = new Uint8Array(length);
  const next = materials.map(() => 0);
  cost[0] = startCost;
  for (let m = 0; m < length; m++) {
    let pick = -1;
    let price = Infinity;
    for (let i = 0; i < materials.length; i++) {
      const candidate = materials[i]!.costs[next[i]!];
      if (candidate !== undefined && candidate < price) {
        price = candidate;
        pick = i;
      }
    }
    next[pick]!++;
    picks[m] = materials[pick]!.fill;
    cost[m + 1] = cost[m]! + crateCosts[m]! + price;
  }
  return { parts, start, cost, picks };
}

// ---------------------------------------------------------------- table

interface Step {
  kind: number;
  /** In favor units. */
  favor: number;
  /** Fixed crates make a kind part of every plan. */
  required: boolean;
  fixed: Map<number, number> | undefined;
  curves: Curve[];
}

interface Table {
  /** costs[p][f]: cheapest way to earn exactly f units with p parts. */
  costs: Float64Array[];
  /** choices[step][p][f]: -1 for none of that kind, else curve * 65536 + count. */
  choices: Int32Array[][];
}

function fillTable(steps: Step[], size: number, maxParts: number): Table {
  const layers = Math.max(0, maxParts) + 1;
  const empty = () => Array.from({ length: layers }, () => new Float64Array(size).fill(Infinity));
  let costs = empty();
  costs[0]![0] = 0;
  const choices: Int32Array[][] = [];
  for (const step of steps) {
    const next = step.required ? empty() : costs.map((row) => row.slice());
    const choice = Array.from({ length: layers }, () => new Int32Array(size).fill(-1));
    step.curves.forEach((curve, index) => {
      for (let p = 0; p + curve.parts < layers; p++) {
        combine(costs[p]!, curve, step.favor, next[p + curve.parts]!, choice[p + curve.parts]!, index);
      }
    });
    costs = next;
    choices.push(choice);
  }
  return { costs, choices };
}

/**
 * to[f] = min over m of from[f - favor * (start + m)] + curve.cost[m], keeping
 * what `to` already has when that is cheaper. The curve is convex, so the best
 * starting point only moves forward as f grows, and divide and conquer finds
 * them all in O(n log n). A row nothing reaches splits the range instead: rows
 * before it can only start earlier than its window, rows after it only later.
 */
function combine(from: Float64Array, curve: Curve, favor: number, to: Float64Array, choice: Int32Array, index: number): void {
  if (!from.some((c) => c !== Infinity)) return;
  const last = curve.cost.length - 1;
  for (let residue = 0; residue < favor; residue++) {
    const rows = Math.floor((from.length - 1 - residue) / favor) + 1 - curve.start;
    const solve = (lo: number, hi: number, colLo: number, colHi: number): void => {
      if (lo > hi || colLo > colHi) return;
      const row = (lo + hi) >> 1;
      let best = Infinity;
      let at = -1;
      for (let col = Math.max(colLo, row - last); col <= Math.min(colHi, row); col++) {
        const cost = from[residue + favor * col]! + curve.cost[row - col]!;
        if (cost < best) {
          best = cost;
          at = col;
        }
      }
      if (at < 0) {
        solve(lo, row - 1, colLo, Math.min(colHi, row - last - 1));
        solve(row + 1, hi, Math.max(colLo, row + 1), colHi);
        return;
      }
      const f = residue + favor * (row + curve.start);
      if (best < to[f]!) {
        to[f] = best;
        choice[f] = index * 65_536 + (row - at);
      }
      solve(lo, row - 1, colLo, at);
      solve(row + 1, hi, at, colHi);
    };
    solve(0, rows - 1, 0, rows - 1);
  }
}

function traceBack(steps: Step[], choices: Int32Array[][], parts: number, favor: number): Use[] {
  const uses: Use[] = [];
  for (let s = steps.length - 1; s >= 0; s--) {
    const choice = choices[s]![parts]![favor]!;
    if (choice < 0) continue;
    const step = steps[s]!;
    const curve = step.curves[Math.floor(choice / 65_536)]!;
    const count = choice % 65_536;
    const crates = new Map(step.fixed);
    for (let m = 0; m < count; m++) crates.set(curve.picks[m]!, (crates.get(curve.picks[m]!) ?? 0) + 1);
    for (const [fill, n] of crates) uses.push({ kind: step.kind, fill, crates: n });
    parts -= curve.parts;
    favor -= step.favor * (curve.start + count);
  }
  return uses.sort((a, b) => a.kind - b.kind || a.fill - b.fill);
}

// ---------------------------------------------------------------- entry

function gcd(a: number, b: number): number {
  return b === 0 ? a : gcd(b, a % b);
}

export function optimize(problem: Problem): Outcome {
  const planner = new Planner(problem);
  const { best, most } = planner.search(null, Infinity);
  if (!best) {
    if (most <= 0) return { reachable: 0, cheapest: null, simplest: null };
    return { ...optimize({ ...problem, target: most }), reachable: most };
  }
  const cheapest = planner.evaluate(best);
  const limit = cheapest.cost + Math.floor((cheapest.cost / 100) * problem.extraPercent);
  // Few parts are usually enough and cost least to search, so start small. The
  // cheapest plan itself is within the limit, so its own count always succeeds.
  for (let maxParts = 3; ; maxParts += maxParts < 6 ? 1 : 2) {
    const uses = planner.search(Math.min(maxParts, cheapest.parts), limit).best;
    if (uses) return { reachable: problem.target, cheapest, simplest: planner.evaluate(uses) };
    if (maxParts >= cheapest.parts) return { reachable: problem.target, cheapest, simplest: cheapest };
  }
}
