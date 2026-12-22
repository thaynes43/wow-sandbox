import { describe, expect, it } from "vitest";
import { evaluate, optimize, type CrateKind, type Problem, type Solution, type Supply, type Use } from "./optimize.js";

// Every number here is made up.

const supply = (levels: [unitPrice: number, quantity: number][], owned = 0): Supply => ({
  owned,
  levels: levels.map(([unitPrice, quantity]) => ({ unitPrice, quantity })),
});

const problem = (kinds: CrateKind[], supplies: [number, Supply][], target: number, extraPercent = 10): Problem => ({
  kinds,
  supplies: new Map(supplies),
  target,
  extraPercent,
});

/** Tries every combination of crates and bundles. */
function bruteForce(p: Problem): { cheapest: number | null; most: number; simplest: Solution | null } {
  const pairs = p.kinds.flatMap((kind, k) => kind.fills.map((_, f) => ({ kind: k, fill: f, favor: kind.favor })));
  const plans: Solution[] = [];
  let most = 0;
  const walk = (i: number, uses: Use[], favor: number): void => {
    const plan = evaluate(p, uses);
    if (plan.cost === Infinity) return;
    most = Math.max(most, favor);
    // Going on past the target only adds cost and parts.
    if (favor >= p.target) {
      plans.push(plan);
      return;
    }
    for (let next = i; next < pairs.length; next++) {
      const pair = pairs[next]!;
      const last = uses[uses.length - 1];
      const same = last && last.kind === pair.kind && last.fill === pair.fill;
      walk(
        next,
        same ? [...uses.slice(0, -1), { ...last, crates: last.crates + 1 }] : [...uses, { kind: pair.kind, fill: pair.fill, crates: 1 }],
        favor + pair.favor,
      );
    }
  };
  walk(0, [], 0);
  if (plans.length === 0) return { cheapest: null, most, simplest: null };
  const cheapest = Math.min(...plans.map((x) => x.cost));
  const limit = cheapest + Math.floor((cheapest / 100) * p.extraPercent);
  const simplest = plans.filter((x) => x.cost <= limit).sort((a, b) => a.parts - b.parts || a.cost - b.cost)[0]!;
  return { cheapest, most: Math.min(most, p.target), simplest };
}

/** Deterministic pseudo-random numbers (mulberry32). */
function prng(seed: number): (below: number) => number {
  let state = seed >>> 0;
  return (below) => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = Math.imul(state ^ (state >>> 15), state | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) % below;
  };
}

/** `pool` is how many materials all crates choose from; null gives each crate its own. */
function randomProblem(seed: number, pool: number | null): Problem {
  const r = prng(seed);
  const supplies = new Map<number, Supply>();
  const randomSupply = (most: number): Supply => ({
    owned: r(4) === 0 ? r(most) : 0,
    levels: Array.from({ length: r(4) }, () => ({ unitPrice: 1 + r(60), quantity: 1 + r(most) })),
  });
  const favors = [5, 10, 15, 20];
  const kinds = Array.from({ length: 1 + r(3) }, (_, k): CrateKind => {
    supplies.set(100 + k, randomSupply(4));
    const materials = new Set<number>();
    for (let i = 0; i <= r(3); i++) materials.add(pool === null ? 10 * (k + 1) + i : r(pool));
    return { item: 100 + k, favor: favors[r(4)]!, fills: [...materials].map((item) => ({ item, quantity: 1 + r(4) })) };
  });
  for (const fill of kinds.flatMap((k) => k.fills)) if (!supplies.has(fill.item)) supplies.set(fill.item, randomSupply(9));
  return { kinds, supplies, target: 1 + r(60), extraPercent: [0, 10, 25][r(3)]! };
}

function agreesWithBruteForce(p: Problem): void {
  const expected = bruteForce(p);
  const actual = optimize(p);
  expect(actual.reachable).toBe(expected.most);
  if (expected.cheapest === null) {
    // Not enough for the target: the plan is the best one for what can be reached.
    if (expected.most === 0) {
      expect(actual.cheapest).toBeNull();
      return;
    }
    agreesWithBruteForce({ ...p, target: expected.most });
    expect(actual.cheapest!.cost).toBe(bruteForce({ ...p, target: expected.most }).cheapest);
    return;
  }
  expect(actual.cheapest!.cost).toBe(expected.cheapest);
  expect(actual.cheapest!.favor).toBeGreaterThanOrEqual(p.target);
  expect(actual.simplest!.favor).toBeGreaterThanOrEqual(p.target);
  expect([actual.simplest!.parts, actual.simplest!.cost]).toEqual([expected.simplest!.parts, expected.simplest!.cost]);
  // What the plan says it costs is what buying its list costs.
  expect(evaluate(p, actual.simplest!.uses)).toEqual(actual.simplest);
  expect(actual.simplest!.purchases.reduce((sum, x) => sum + x.cost, 0)).toBe(actual.simplest!.cost);
}

describe("against brute force", () => {
  it("matches on small cases where each crate has its own materials", () => {
    for (let seed = 1; seed <= 400; seed++) agreesWithBruteForce(randomProblem(seed, null));
  });

  it("matches on small cases where crates share materials", () => {
    let shared = 0;
    for (const pool of [2, 4]) {
      for (let seed = 1; seed <= 600; seed++) {
        const p = randomProblem(pool * 10_000 + seed, pool);
        const items = p.kinds.flatMap((k) => k.fills.map((f) => f.item));
        if (new Set(items).size < items.length) shared++;
        agreesWithBruteForce(p);
      }
    }
    expect(shared).toBeGreaterThan(600);
  });
});

describe("pricing", () => {
  const kind: CrateKind = { item: 100, favor: 10, fills: [{ item: 1, quantity: 20 }] };

  it("walks up the listings for the whole quantity", () => {
    // 40 units: 25 at 2 and 15 at 10, not 40 at 2.
    const p = problem([kind], [[100, supply([[50, 5]])], [1, supply([[10, 100], [2, 25]])]], 20);
    const plan = optimize(p).cheapest!;
    expect(plan.cost).toBe(2 * 50 + 25 * 2 + 15 * 10);
    expect(plan.purchases.find((x) => x.item === 1)).toEqual({ item: 1, needed: 40, owned: 0, bought: 40, cost: 200, unitFrom: 2, unitTo: 10 });
  });

  it("prices a material two kinds of crate share as one purchase", () => {
    const kinds: CrateKind[] = [
      { item: 100, favor: 10, fills: [{ item: 1, quantity: 10 }] },
      { item: 101, favor: 10, fills: [{ item: 1, quantity: 10 }] },
    ];
    // One of each crate is listed, so both are needed, and the second ten units cost 9 each.
    const p = problem(kinds, [[100, supply([[1, 1]])], [101, supply([[1, 1]])], [1, supply([[2, 10], [9, 10]])]], 20);
    const plan = optimize(p).cheapest!;
    expect(plan.cost).toBe(1 + 1 + 20 + 90);
    expect(plan.purchases.filter((x) => x.item === 1)).toHaveLength(1);
  });

  it("uses what is owned first and buys only the rest", () => {
    const p = problem([kind], [[100, supply([[50, 5]], 1)], [1, supply([[3, 100]], 15)]], 20);
    const plan = optimize(p).cheapest!;
    expect(plan.cost).toBe(50 + 25 * 3);
    expect(plan.purchases).toEqual([
      { item: 100, needed: 2, owned: 1, bought: 1, cost: 50, unitFrom: 50, unitTo: 50 },
      { item: 1, needed: 40, owned: 15, bought: 25, cost: 75, unitFrom: 3, unitTo: 3 },
    ]);
  });

  it("never treats a missing price as free", () => {
    expect(optimize(problem([kind], [[1, supply([[1, 100]])]], 10))).toEqual({ reachable: 0, cheapest: null, simplest: null });
    expect(optimize(problem([kind], [[100, supply([[1, 100]])]], 10))).toEqual({ reachable: 0, cheapest: null, simplest: null });
  });

  it("says how far the listings reach when there are too few", () => {
    const outcome = optimize(problem([kind], [[100, supply([[1, 9]])], [1, supply([[1, 59]])]], 100));
    expect(outcome.reachable).toBe(20);
    expect(outcome.cheapest!.uses).toEqual([{ kind: 0, fill: 0, crates: 2 }]);
  });
});

describe("the simple plan", () => {
  // Two kinds of crate; the second is a little dearer.
  const kinds: CrateKind[] = [
    { item: 100, favor: 10, fills: [{ item: 1, quantity: 1 }] },
    { item: 101, favor: 10, fills: [{ item: 2, quantity: 1 }] },
  ];
  const supplies = (second: number): [number, Supply][] => [
    [100, supply([[0, 9]])],
    [101, supply([[0, 9]])],
    [1, supply([[100, 1], [second, 9]])],
    [2, supply([[100, 1], [999, 9]])],
  ];

  it("takes one kind of crate when that costs little more", () => {
    const { cheapest, simplest } = optimize(problem(kinds, supplies(120), 20));
    expect(cheapest).toMatchObject({ cost: 200, parts: 6 });
    expect(simplest).toMatchObject({ cost: 220, parts: 3, uses: [{ kind: 0, fill: 0, crates: 2 }] });
  });

  it("takes the cheapest when one kind costs too much more", () => {
    const { cheapest, simplest } = optimize(problem(kinds, supplies(121), 20));
    expect(simplest).toEqual(cheapest);
    expect(simplest!.uses).toHaveLength(2);
  });
});

it("answers a mount-sized target over thirty kinds quickly", () => {
  const r = prng(7);
  const supplies = new Map<number, Supply>();
  const levels = (count: number, price: number, quantity: number) =>
    Array.from({ length: count }, (_, i) => ({ unitPrice: price + i * (1 + r(20)), quantity: 1 + r(quantity) }));
  const kinds = Array.from({ length: 30 }, (_, k): CrateKind => {
    supplies.set(1000 + k, { owned: 0, levels: levels(60, 100 + r(3000), 20) });
    const fills = Array.from({ length: 2 + r(4) }, (_, f) => {
      supplies.set(k * 10 + f, { owned: r(3) === 0 ? r(50) : 0, levels: levels(120, 10 + r(900), 200) });
      return { item: k * 10 + f, quantity: [2, 10, 20, 40][r(4)]! };
    });
    return { item: 1000 + k, favor: [5, 10, 15, 20, 30, 40][k % 6]!, fills };
  });
  const started = performance.now();
  const { cheapest, simplest } = optimize({ kinds, supplies, target: 6000, extraPercent: 10 });
  const took = performance.now() - started;
  expect(simplest!.parts).toBeLessThanOrEqual(cheapest!.parts);
  expect(simplest!.cost).toBeLessThanOrEqual(cheapest!.cost * 1.1);
  // Generous, so a busy machine does not fail it; it takes well under a second alone.
  expect(took).toBeLessThan(5_000);
  console.log(`6,000 favor over 30 kinds: ${Math.round(took)} ms, ${cheapest!.parts} parts cheapest, ${simplest!.parts} simple`);
});
