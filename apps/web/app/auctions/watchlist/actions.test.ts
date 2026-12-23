import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { sql } from "drizzle-orm";
import { countWatches, listWatches, shownWatches } from "@wow/auctions";
import { writeListings } from "@wow/auctions/testing/market";
import { users } from "@wow/db";
import { startTestPostgres, type TestPostgres } from "@wow/db/testing";

// The watchlist's forms and its star, with a real Postgres: they change the
// signed-in person's own, whatever a form says. Only the session is a stand-in;
// access.test.ts covers how one comes about, and the count in the header.

let signedIn: string | null = null;
vi.mock("@/lib/session", () => ({
  requireViewer: async (next: string) => {
    if (!signedIn) throw new Error(`redirect to sign-in, then ${next}`);
    return { userId: signedIn };
  },
}));
vi.mock("next/cache", () => ({ revalidatePath: () => {} }));

const BLADE = 900_001;
const RING = 900_002;
const MARKET = "us-normal-alliance";

let pg: TestPostgres;
let actions: typeof import("./actions");
let ada: string;
let ben: string;

const form = (fields: Record<string, string>) => {
  const data = new FormData();
  for (const [name, value] of Object.entries({ m: MARKET, item: String(BLADE), suffix: "", ...fields })) data.set(name, value);
  return data;
};
const save = (fields: Record<string, string> = {}) => actions.saveOwnWatch({ error: null }, form(fields));
const watches = async (userId: string) => (await listWatches(pg.db, { userId })).map((w) => [w.itemId, w.suffixId, w.target]);
const mark = async (userId: string) => {
  const { watching, qualifying, fresh } = await countWatches(pg.db, userId);
  return [watching > 0, qualifying, fresh];
};

beforeAll(async () => {
  pg = await startTestPostgres();
  process.env.DATABASE_URL = pg.url;
  actions = await import("./actions");
  await writeListings(pg.db, { at: new Date(Date.now() - 60_000), listings: [[BLADE, [500, 900]], [RING, [700], 7001]] });
});
afterAll(async () => pg?.stop());
beforeEach(async () => {
  await pg.db.execute(sql`TRUNCATE users CASCADE`);
  const made = await pg.db.insert(users).values([{ email: "ada@example.test" }, { email: "ben@example.test" }]).returning({ id: users.id });
  [ada, ben] = made.map((u) => u.id) as [string, string];
  signedIn = ada;
});

describe("saving a watch", () => {
  it("takes a price as players write it, and nothing as any deal", async () => {
    expect(await save()).toEqual({ error: null });
    expect(await watches(ada)).toEqual([[BLADE, null, null]]);
    expect(await save({ target: "1g 50s" })).toEqual({ error: null });
    expect(await save({ item: String(RING), suffix: "7001", target: " " })).toEqual({ error: null });
    expect(await watches(ada)).toEqual([[BLADE, null, 15_000], [RING, 7001, null]]);
  });

  it("says what is wrong and changes nothing", async () => {
    await save({ target: "2g" });
    for (const target of ["cheap", "-1g", "0"]) expect((await save({ target })).error).toMatch(/price like/);
    const wrongs: Record<string, string>[] = [{ item: "1" }, { item: "x" }, { suffix: "12" }, { suffix: "a" }, { m: "nowhere" }];
    for (const wrong of wrongs) expect((await save(wrong)).error).toMatch(/Nobody has seen/);
    expect(await watches(ada)).toEqual([[BLADE, null, 20_000]]);
  });

  it("never touches someone else's, even when the form names them", async () => {
    await save({ target: "5s" });
    const theirs = shownWatches(await listWatches(pg.db, { userId: ada }));
    const before = await mark(ada);
    expect(before).toEqual([true, 1, 1]);

    signedIn = ben;
    await save({ target: "9g", userId: ada, user_id: ada });
    await actions.toggleOwnWatch(form({ on: "0", userId: ada, user_id: ada }));
    await actions.markOwnWatchesSeen(theirs);
    expect(await watches(ben)).toEqual([]);
    expect(await watches(ada)).toEqual([[BLADE, null, 500]]);
    expect(await mark(ada)).toEqual(before);
  });

  it("does nothing for someone who is not signed in", async () => {
    signedIn = null;
    await expect(save()).rejects.toThrow(/sign-in/);
    await expect(actions.toggleOwnWatch(form({ on: "1" }))).rejects.toThrow(/sign-in/);
    await expect(actions.markOwnWatchesSeen([])).rejects.toThrow(/sign-in/);
  });
});

describe("the star and what is new", () => {
  it("watches for a deal and stops again", async () => {
    await actions.toggleOwnWatch(form({ on: "1" }));
    expect(await watches(ada)).toEqual([[BLADE, null, null]]);
    await actions.toggleOwnWatch(form({ on: "0" }));
    expect(await watches(ada)).toEqual([]);
    await actions.toggleOwnWatch(form({ on: "1", item: "nothing" }));
    expect(await watches(ada)).toEqual([]);
  });

  it("keeps new what the open page did not show: a target raised in another tab", async () => {
    await save({ target: "5s" });
    await save({ item: String(RING), target: "6s" });
    const page = shownWatches(await listWatches(pg.db, { userId: ada }));
    await save({ item: String(RING), target: "7s" });
    expect(await mark(ada)).toEqual([true, 2, 2]);
    await actions.markOwnWatchesSeen(page);
    expect(await mark(ada)).toEqual([true, 2, 1]);
    expect((await listWatches(pg.db, { userId: ada })).filter((w) => w.isNew).map((w) => w.itemId)).toEqual([RING]);
  });

  it("is new until the list was shown", async () => {
    expect(await mark(ada)).toEqual([false, 0, 0]);
    await save({ target: "4s" });
    expect(await mark(ada)).toEqual([true, 0, 0]);
    await save({ target: "5s" });
    expect(await mark(ada)).toEqual([true, 1, 1]);
    await actions.markOwnWatchesSeen(shownWatches(await listWatches(pg.db, { userId: ada })));
    expect(await mark(ada)).toEqual([true, 1, 0]);
    for (const junk of [null, "x", [null], [{ watchId: 1 }], [{ watchId: "a", hits: [null] }]]) await actions.markOwnWatchesSeen(junk as never);
    expect(await mark(ada)).toEqual([true, 1, 0]);
  });
});
