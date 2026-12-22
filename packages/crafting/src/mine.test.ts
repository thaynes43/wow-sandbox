import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { sql } from "drizzle-orm";
import { users } from "@wow/db";
import { startTestPostgres, type TestPostgres } from "@wow/db/testing";
import { RECIPES } from "./data/index.js";
import { getOwnCrafts, professionsProblem, ProfessionsRefused, setKnownRecipes, setOwnProfessions } from "./mine.js";
import { isAssumed, type OwnProfession } from "./recommend.js";

// Someone's saved professions, and that they stay theirs.

let pg: TestPostgres;
let ada: string;
let bo: string;

const TAILOR: OwnProfession[] = [
  { profession: "Tailoring", skill: 245 },
  { profession: "Enchanting", skill: 210 },
  { profession: "Cooking", skill: 150 },
];
const dropped = RECIPES.filter((r) => r.learned.length > 0 && !isAssumed(r)).slice(0, 3).map((r) => r.id);
const trainer = RECIPES.find(isAssumed)!.id;
const unlearnable = RECIPES.find((r) => r.learned.length === 0)!.id;

beforeAll(async () => {
  pg = await startTestPostgres();
});
afterAll(async () => pg?.stop());
beforeEach(async () => {
  await pg.db.execute(sql`TRUNCATE users CASCADE`);
  const made = await pg.db.insert(users).values([{ email: "ada@example.test" }, { email: "bo@example.test" }]).returning({ id: users.id });
  [ada, bo] = made.map((u) => u.id) as [string, string];
});

describe("someone's professions", () => {
  it("are saved once and read back, the primary ones first", async () => {
    expect(await getOwnCrafts(pg.db, ada)).toEqual({ professions: [], recipes: [] });
    await setOwnProfessions(pg.db, ada, TAILOR);
    expect((await getOwnCrafts(pg.db, ada)).professions).toEqual([
      { profession: "Enchanting", skill: 210 },
      { profession: "Tailoring", skill: 245 },
      { profession: "Cooking", skill: 150 },
    ]);
  });

  it("are replaced as a whole, and can be cleared", async () => {
    await setOwnProfessions(pg.db, ada, TAILOR);
    await setOwnProfessions(pg.db, ada, [{ profession: "Mining", skill: 1 }]);
    expect((await getOwnCrafts(pg.db, ada)).professions).toEqual([{ profession: "Mining", skill: 1 }]);
    await setOwnProfessions(pg.db, ada, []);
    expect((await getOwnCrafts(pg.db, ada)).professions).toEqual([]);
  });

  it("allow two primary professions and every secondary one", () => {
    const all: OwnProfession[] = [...TAILOR, { profession: "Fishing", skill: 300 }, { profession: "First Aid", skill: 1 }];
    expect(professionsProblem(all)).toBeNull();
    expect(professionsProblem([...all, { profession: "Mining", skill: 1 }])).toBe("A character has at most 2 primary professions, plus Cooking, First Aid and Fishing.");
    expect(professionsProblem([TAILOR[0]!, TAILOR[0]!])).toMatch(/twice/);
    expect(professionsProblem([{ profession: "Poisons" as never, skill: 1 }])).toMatch(/Unknown/);
    for (const skill of [0, 301, 1.5, NaN]) expect(professionsProblem([{ profession: "Mining", skill }]), String(skill)).toMatch(/1 to 300/);
  });

  it("stay as they were when a change is refused", async () => {
    await setOwnProfessions(pg.db, ada, TAILOR);
    await expect(setOwnProfessions(pg.db, ada, [{ profession: "Mining", skill: 999 }])).rejects.toThrow(ProfessionsRefused);
    expect((await getOwnCrafts(pg.db, ada)).professions).toHaveLength(3);
  });

  it("never mix when two saves happen at once", async () => {
    const other: OwnProfession[] = [{ profession: "Alchemy", skill: 300 }, { profession: "Herbalism", skill: 300 }];
    await Promise.all([setOwnProfessions(pg.db, ada, TAILOR), setOwnProfessions(pg.db, ada, other)]);
    const saved = (await getOwnCrafts(pg.db, ada)).professions;
    expect(professionsProblem(saved)).toBeNull();
    expect([2, 3]).toContain(saved.length);
  });
});

describe("recipes someone has", () => {
  it("are marked and unmarked; a trainer's recipe needs no mark", async () => {
    await setKnownRecipes(pg.db, ada, [...dropped, dropped[0]!, trainer], true);
    await setKnownRecipes(pg.db, ada, [dropped[0]!], true);
    expect((await getOwnCrafts(pg.db, ada)).recipes).toEqual([...dropped].sort((a, b) => a - b));
    await setKnownRecipes(pg.db, ada, dropped.slice(1), false);
    expect((await getOwnCrafts(pg.db, ada)).recipes).toEqual([dropped[0]]);
  });

  it("have to exist and be learnable", async () => {
    for (const id of [1, unlearnable]) await expect(setKnownRecipes(pg.db, ada, [dropped[0]!, id], true)).rejects.toThrow("Unknown recipe.");
    expect((await getOwnCrafts(pg.db, ada)).recipes).toEqual([]);
  });

  it("outlive a change of professions, and ids the data no longer has are ignored", async () => {
    await setKnownRecipes(pg.db, ada, dropped, true);
    await setOwnProfessions(pg.db, ada, []);
    await pg.db.execute(sql`INSERT INTO crafting.known_recipes (user_id, recipe_id) VALUES (${ada}, 1)`);
    expect((await getOwnCrafts(pg.db, ada)).recipes).toHaveLength(dropped.length);
  });
});

describe("privacy", () => {
  it("nothing one person does reads or changes another's", async () => {
    await setOwnProfessions(pg.db, ada, TAILOR);
    await setKnownRecipes(pg.db, ada, dropped, true);
    const before = await getOwnCrafts(pg.db, ada);

    expect(await getOwnCrafts(pg.db, bo)).toEqual({ professions: [], recipes: [] });
    await setOwnProfessions(pg.db, bo, [{ profession: "Tailoring", skill: 1 }]);
    await setKnownRecipes(pg.db, bo, dropped, false);
    await setKnownRecipes(pg.db, bo, [dropped[1]!], true);
    await setOwnProfessions(pg.db, bo, []);

    expect(await getOwnCrafts(pg.db, ada)).toEqual(before);
    expect(await getOwnCrafts(pg.db, bo)).toEqual({ professions: [], recipes: [dropped[1]] });
  });

  it("someone who does not exist cannot save anything, and a deleted person's data goes with them", async () => {
    await expect(setOwnProfessions(pg.db, "00000000-0000-4000-8000-000000000000", TAILOR)).rejects.toThrow();
    await setOwnProfessions(pg.db, ada, TAILOR);
    await setKnownRecipes(pg.db, ada, dropped, true);
    await pg.db.execute(sql`DELETE FROM users WHERE id = ${ada}`);
    const left = await pg.db.execute(sql`SELECT (SELECT count(*) FROM crafting.professions)::int + (SELECT count(*) FROM crafting.known_recipes)::int AS n`);
    expect(left.rows[0]!.n).toBe(0);
  });
});
