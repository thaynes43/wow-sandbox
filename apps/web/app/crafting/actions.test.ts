import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { sql } from "drizzle-orm";
import { getOwnCrafts, isAssumed, RECIPES } from "@wow/crafting";
import { users } from "@wow/db";
import { startTestPostgres, type TestPostgres } from "@wow/db/testing";

// The two forms on the crafting page, with a real Postgres: they change the
// signed-in person's professions and nobody else's, whatever the form says.
// Only the session is a stand-in; access.test.ts covers how one comes about.

let signedIn: string | null = null;
vi.mock("@/lib/session", () => ({
  requireViewer: async (next: string) => {
    if (!signedIn) throw new Error(`redirect to sign-in, then ${next}`);
    return { userId: signedIn };
  },
}));
vi.mock("next/cache", () => ({ revalidatePath: () => {} }));

let pg: TestPostgres;
let actions: typeof import("./actions");
let ada: string;
let bo: string;
const recipe = RECIPES.find((r) => r.learned.length > 0 && !isAssumed(r))!.id;

const form = (fields: Record<string, string>) => {
  const data = new FormData();
  for (const [name, value] of Object.entries(fields)) data.set(name, value);
  return data;
};
const tailor = { first: "Tailoring", firstSkill: "245", second: "Mining", secondSkill: "10", "skill-Cooking": "150" };
const save = (fields: Record<string, string>) => actions.saveProfessions({ error: null }, form(fields));

beforeAll(async () => {
  pg = await startTestPostgres();
  process.env.DATABASE_URL = pg.url;
  actions = await import("./actions");
});
afterAll(async () => pg?.stop());
beforeEach(async () => {
  await pg.db.execute(sql`TRUNCATE users CASCADE`);
  const made = await pg.db.insert(users).values([{ email: "ada@example.test" }, { email: "bo@example.test" }]).returning({ id: users.id });
  [ada, bo] = made.map((u) => u.id) as [string, string];
  signedIn = ada;
});

describe("saving professions", () => {
  it("saves the viewer's", async () => {
    expect(await save(tailor)).toEqual({ error: null });
    expect((await getOwnCrafts(pg.db, ada)).professions.map((p) => `${p.profession} ${p.skill}`)).toEqual(["Mining 10", "Tailoring 245", "Cooking 150"]);
  });

  it("says what is wrong and changes nothing", async () => {
    await save(tailor);
    expect((await save({ first: "Tailoring", firstSkill: "1", second: "Tailoring", secondSkill: "2" })).error).toMatch(/twice/);
    expect((await save({ first: "Mining", firstSkill: "301" })).error).toMatch(/1 to 300/);
    expect((await save({ first: "Mining", firstSkill: "abc" })).error).toMatch(/1 to 300/);
    expect((await getOwnCrafts(pg.db, ada)).professions).toHaveLength(3);
  });

  it("never touches someone else's, even when the form names them", async () => {
    await save(tailor);
    await actions.markRecipe(form({ recipe: String(recipe), known: "1" }));
    const before = await getOwnCrafts(pg.db, ada);

    signedIn = bo;
    await save({ ...tailor, first: "Alchemy", user: ada, userId: ada, user_id: ada });
    await actions.markRecipe(form({ recipe: String(recipe), known: "0", userId: ada, user_id: ada }));

    expect(await getOwnCrafts(pg.db, ada)).toEqual(before);
    expect((await getOwnCrafts(pg.db, bo)).professions.map((p) => p.profession)).toEqual(["Alchemy", "Mining", "Cooking"]);
  });

  it("does nothing for someone who is not signed in", async () => {
    signedIn = null;
    await expect(save(tailor)).rejects.toThrow(/sign-in, then \/crafting/);
    await expect(actions.markRecipe(form({ recipe: String(recipe), known: "1" }))).rejects.toThrow(/sign-in/);
    const rows = await pg.db.execute(sql`SELECT (SELECT count(*) FROM crafting.professions)::int + (SELECT count(*) FROM crafting.known_recipes)::int AS n`);
    expect(rows.rows[0]!.n).toBe(0);
  });
});

describe("marking a recipe", () => {
  it("adds and removes it, and shrugs at nonsense", async () => {
    await actions.markRecipe(form({ recipe: String(recipe), known: "1" }));
    expect((await getOwnCrafts(pg.db, ada)).recipes).toEqual([recipe]);
    for (const id of ["", "abc", "-1", "1", "1.5", "99999999999"]) {
      await actions.markRecipe(form({ recipe: id, known: "1" }));
      await actions.markRecipe(form({ recipe: id, known: "0" }));
    }
    expect((await getOwnCrafts(pg.db, ada)).recipes).toEqual([recipe]);
    await actions.markRecipe(form({ recipe: String(recipe), known: "0" }));
    expect((await getOwnCrafts(pg.db, ada)).recipes).toEqual([]);
  });
});
