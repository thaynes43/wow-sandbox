import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { users } from "@wow/db";
import { startTestPostgres, type TestPostgres } from "@wow/db/testing";
import { listGearCharacters, type GearCharacter } from "./characters.js";
import { listOwnedCategories, listOwnedItems } from "./owned.js";
import { getSpecGear } from "./spec-gear.js";
import { asBytes, fakeLedger, MADE_UP } from "./testing/index.js";
import { runGearUpload, startGearUpload } from "./uploads.js";

// What the gear pages ask, over the made-up characters and the game's own item
// lists: the categories to filter by, and which copy a piece is.

const NOW = Math.floor(Date.now() / 1000) - 60;
let pg: TestPostgres;
let ann: string;
let ben: string;
let of: Record<string, GearCharacter>;

beforeAll(async () => {
  pg = await startTestPostgres({ reference: true });
  const made = await pg.db.insert(users).values([{ email: "ann@example.test" }, { email: "ben@example.test" }]).returning({ id: users.id });
  [ann, ben] = made.map((u) => u.id) as [string, string];
  for (const [user, name] of [[ann, "account"], [ann, "newAccount"], [ben, "example"]] as const) {
    // Nothing of the made-up files may be left out, or the pages would be tried with less than they say.
    expect(await runGearUpload(pg.db, await startGearUpload(pg.db, user), asBytes(fakeLedger(MADE_UP[name](NOW))))).toMatchObject({ status: "stored", skipped: 0 });
  }
  of = Object.fromEntries((await listGearCharacters(pg.db, ann)).map((c) => [c.name!, c]));
});
afterAll(() => pg?.stop());

describe("the categories of what someone owns", () => {
  const names = async (userId: string, ...characters: GearCharacter[]) => (await listOwnedCategories(pg.db, { userId, characters })).categories.map((c) => c.name);

  it("are those of the character's own items, bank and account bank included", async () => {
    // Worn: weapons, armor and arrows. In the bags: a quiver in use and a hearthstone.
    expect((await names(ann, of.Bankless!)).sort()).toEqual(["Armor", "Miscellaneous", "Projectile", "Quiver", "Weapon"]);
    // Next to nothing but trade goods is in the bank of its account.
    expect(await names(ann, of.Justmade!)).toEqual(["Armor", "Trade Goods"]);
    expect((await names(ann, of.Madeup!)).length).toBeGreaterThan(6);
  });

  it("add up to the items the filter then finds", async () => {
    const mine = { userId: ann, characters: [of.Keepsake!] };
    const { categories, uncategorized } = await listOwnedCategories(pg.db, mine);
    const all = await listOwnedItems(pg.db, mine);
    expect(categories.reduce((n, c) => n + c.items, uncategorized)).toBe(all.total);
    for (const c of categories) {
      expect((await listOwnedItems(pg.db, { ...mine, filters: { category: { classId: c.classId, subclassId: null } } })).total, c.name).toBe(c.items);
    }
  });

  it("are nobody else's", async () => {
    expect(await listOwnedCategories(pg.db, { userId: ben, characters: [of.Madeup!] })).toEqual({ categories: [], uncategorized: 0 });
  });
});

it("a piece says which copy it is, so that two specs can be compared", async () => {
  const [main, off] = (await getSpecGear(pg.db, ann, of.Madeup!)).map((s) => new Map(s.gear!.pieces.map((p) => [p.slot, p.where])));
  // The rings changed places; the gloves were enchanted anew since.
  expect([main!.get(11), off!.get(12)]).toEqual([{ place: "equipped", container: 0, slot: 11 }, { place: "equipped", container: 0, slot: 11 }]);
  expect(off!.get(10)).toEqual(main!.get(10));
  expect(off!.get(1)).toEqual({ place: "bank", container: 6, slot: 2 });
  expect(off!.get(14)).toBeNull();
});
