import { prerender } from "react-dom/static";
import type { ReactNode } from "react";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { sql } from "drizzle-orm";
import { users } from "@wow/db";
import { startTestPostgres, type TestPostgres } from "@wow/db/testing";
import { listGearCharacters, runGearUpload, saveGearChoices, startGearUpload, type GearCharacter } from "@wow/gear";
import { asBytes, fakeLedger, MADE_UP, type FakeLedger } from "@wow/gear/testing";

// The gear pages and their forms with a real Postgres: whose character someone
// gets to see and change, whatever the URL or the form says, and that a place
// nobody has looked into never passes for an empty one. Only the session, the
// cookie and the router are stand-ins.

let signedIn: string | null = null;
let remembered: string | undefined;
vi.mock("@/lib/session", () => ({
  requireViewer: async (next: string) => {
    if (!signedIn) throw new Error(`redirect to sign-in, then ${next}`);
    return { userId: signedIn };
  },
}));
vi.mock("next/cache", () => ({ revalidatePath: () => {} }));
vi.mock("next/headers", () => ({ cookies: async () => ({ get: (name: string) => (name === "wf_character" && remembered ? { value: remembered } : undefined) }) }));
vi.mock("next/navigation", async (original) => ({
  ...(await original<typeof import("next/navigation")>()),
  useRouter: () => ({ push: () => {}, refresh: () => {} }),
  usePathname: () => "/gear",
  useSearchParams: () => new URLSearchParams(),
}));

type Page = (props: { searchParams: Promise<Record<string, string | string[] | undefined>> }) => Promise<ReactNode>;

const NOW = Math.floor(Date.now() / 1000) - 60;
let pg: TestPostgres;
let pages: Record<"specs" | "items" | "upload", Page>;
let actions: typeof import("./actions");
let ann: string;
let ben: string;
/** Ann's characters by first name. */
let anns: Record<string, GearCharacter>;
let bens: GearCharacter;

const upload = async (user: string, ledger: FakeLedger) => {
  const { status } = await runGearUpload(pg.db, await startGearUpload(pg.db, user), asBytes(fakeLedger(ledger)));
  expect(status).toBe("stored");
};
const of = async (user: string) => Object.fromEntries((await listGearCharacters(pg.db, user)).map((c) => [c.name!, c]));

async function html(page: keyof typeof pages, params: Record<string, string | string[]> = {}): Promise<string> {
  const { prelude } = await prerender(await pages[page]({ searchParams: Promise.resolve(params) }));
  return (await new Response(prelude).text()).replaceAll("<!-- -->", "");
}
/** What a reader sees. */
const text = async (...args: Parameters<typeof html>) =>
  (await html(...args)).replace(/<[^>]+>/g, " ").replace(/&#x27;/g, "'").replace(/\s+/g, " ").replace(/ ([.,:])/g, "$1");
/** How Next answers: "not_found", "to /gear", or "ok". */
const outcome = (work: Promise<unknown>) =>
  work.then(
    () => "ok",
    (e: { digest?: string }) => (e.digest === "NEXT_HTTP_ERROR_FALLBACK;404" ? "not_found" : e.digest?.startsWith("NEXT_REDIRECT") ? `to ${e.digest.split(";")[2]}` : Promise.reject(e)),
  );
const form = (fields: Record<string, string>) => {
  const data = new FormData();
  for (const [name, value] of Object.entries(fields)) data.set(name, value);
  return data;
};

beforeAll(async () => {
  pg = await startTestPostgres({ reference: true });
  process.env.DATABASE_URL = pg.url;
  pages = {
    specs: (await import("./page")).default,
    items: (await import("./items/page")).default,
    upload: (await import("./upload/page")).default,
  };
  actions = await import("./actions");
});
afterAll(() => pg?.stop());
beforeEach(async () => {
  await pg.db.execute(sql`TRUNCATE users CASCADE`);
  const made = await pg.db.insert(users).values([{ email: "ann@example.test" }, { email: "ben@example.test" }]).returning({ id: users.id });
  [ann, ben] = made.map((u) => u.id) as [string, string];
  await upload(ann, MADE_UP.account(NOW));
  await upload(ann, MADE_UP.newAccount(NOW));
  await upload(ben, MADE_UP.example(NOW));
  anns = await of(ann);
  bens = (await listGearCharacters(pg.db, ben))[0]!;
  signedIn = ann;
  remembered = undefined;
});

describe("someone else's character", () => {
  it("is not found on any page, like one that does not exist", async () => {
    for (const page of ["specs", "items", "upload"] as const) {
      for (const c of [bens.id, "00000000-0000-4000-8000-000000000000", "nonsense", ""]) expect(await outcome(html(page, { c })), `${page} ${c}`).toBe("not_found");
      expect(await outcome(html(page, { c: [anns.Madeup!.id, bens.id] }))).toBe("not_found");
      expect(await outcome(html(page, { c: anns.Madeup!.id }))).toBe("ok");
    }
  });

  it("is not found in a form either, and stays as it is", async () => {
    const theirs = { character: bens.id, user: ben, userId: ben, user_id: ben };
    expect(await outcome(actions.makeMain(form({ ...theirs, group: "2" })))).toBe("not_found");
    expect(await outcome(actions.saveSpecGear(form({ ...theirs, group: "1", set: "Tank" })))).toBe("not_found");
    expect(await outcome(actions.removeCharacter(form(theirs)))).toBe("not_found");
    expect(await outcome(actions.removeCharacter(form({ character: "' OR 1=1" })))).toBe("not_found");
    expect((await listGearCharacters(pg.db, ben))[0]).toEqual(bens);
    expect(Object.keys(await of(ann))).toHaveLength(5);
  });

  it("is not remembered: a cookie of another person's character counts for nothing", async () => {
    remembered = bens.id;
    expect(await text("specs")).toMatch(/Level 60 Paladin, played/);
    remembered = anns.Bankless!.id;
    expect(await text("specs")).toMatch(/Level 23 Hunter, played/);
  });

  it("nor is anything there for someone who is not signed in", async () => {
    signedIn = null;
    await expect(html("items", { c: anns.Madeup!.id, place: "bank" })).rejects.toThrow(/sign-in, then \/gear\/items\?c=.*&place=bank/);
    await expect(actions.removeCharacter(form({ character: anns.Madeup!.id }))).rejects.toThrow(/sign-in/);
    expect(Object.keys(await of(ann))).toHaveLength(5);
  });
});

describe("a bank nobody opened", () => {
  it("says so and what to do, on both pages, and never that it is empty", async () => {
    const c = anns.Bankless!.id;
    expect(await text("specs", { c })).toMatch(/Bank and account bank: not seen yet\. Open the bank once in the game, log out, then upload again\./);
    expect(await text("items", { c })).toMatch(/Bank and account bank: not seen yet\./);
    const bank = await text("items", { c, place: "bank" });
    expect(bank).toMatch(/Bank: not seen yet\. Open the bank once in the game/);
    expect(bank).not.toMatch(/0 items|Nothing/);
  });

  it("is not the same as one that is empty", async () => {
    const bank = await text("items", { c: anns.Wherewithall!.id, place: "bank" });
    expect(bank).toMatch(/0 of 24 slots.*0 items Nothing in it\./);
    expect(bank).not.toMatch(/not seen yet/i);
  });
});

describe("the specs", () => {
  it("stand side by side, with where a piece is that is not equipped", async () => {
    const page = await text("specs");
    expect(page).toMatch(/Main spec Holy 31, Protection 20/);
    expect(page).toMatch(/Off spec Make main Retribution 40, Protection 11/);
    expect(page).toMatch(/Bank: 1 day ago|Bank: 2 days ago/);
    expect(page).toMatch(/Head .*Faceguard .*Lionheart Helm Item level 61 Bank, tab 1 Neck/);
    expect(page).toMatch(/Wrist .*Commander's Vambraces of the Eagle Item level 59 \+9 Strength Bag 1/);
    expect(page).toMatch(/Finger 1 Signet Ring of the Bronze Dragonflight Item level 60 Both specs Same Finger 2/);
    expect(page).toMatch(/Adaptive Combat Assistant Item level 65 Not in bags or bank/);
    expect(page).toMatch(/Off Hand Burrow Barricade Item level 58 Two-handed weapon/);
  });

  it("without gear on record say what to do, and without equipment sets offer none", async () => {
    const page = await html("specs", { c: anns.Wherewithall!.id });
    expect(page).toMatch(/No gear recorded for this spec yet\. Play it for two minutes/);
    expect(page).not.toMatch(/Equipment sets/);
    expect(await html("specs")).toMatch(/Equipment sets/);
  });

  it("change places, and take one of the game's sets for their gear", async () => {
    const { id } = anns.Madeup!;
    await actions.makeMain(form({ character: id, group: "2" }));
    expect(await text("specs")).toMatch(/Main spec Retribution 40, Protection 11 Off spec Make main Holy 31/);
    // The set goes to the spec the form is about, which is the off spec now.
    expect(await actions.saveSpecGear(form({ character: id, group: "1", set: "Tank" }))).toEqual({ error: null });
    expect((await of(ann)).Madeup!.specs).toMatchObject([{ group: 2, chosenSet: null }, { group: 1, chosenSet: "Tank" }]);
    expect((await actions.saveSpecGear(form({ character: id, group: "1", set: "No such set" }))).error).toMatch(/That set is gone/);
    expect(await actions.saveSpecGear(form({ character: id, group: "1", set: "" }))).toEqual({ error: null });
    expect((await of(ann)).Madeup!.specs[1]!.chosenSet).toBeNull();
    for (const group of ["0", "3", "", "x"]) expect(await outcome(actions.makeMain(form({ character: id, group })))).toBe("not_found");
  });

  it("say when a chosen set is gone from the game", async () => {
    await saveGearChoices(pg.db, { userId: ben, characterId: bens.id, choices: { mainSet: "Tank" } });
    const later = MADE_UP.example(NOW + 30);
    later.characters[0]!.sets = { at: NOW + 30, list: [] };
    await upload(ben, later);
    signedIn = ben;
    expect(await text("specs")).toMatch(/Tank \(gone\) The game no longer has this set, so this is the gear last worn\./);
  });
});

describe("the items", () => {
  it("say how many, where, whether bound and for which spec", async () => {
    const page = await text("items", { q: "runecloth" });
    expect(page).toMatch(/Runecloth × 259 259 27 × Backpack, Bag 1 20 × Bank, tab 3 212 × Account bank, tab 1, tab 2/);
    expect(page).toMatch(/Runecloth Bag Item level 52 1 In use as a bag/);
    expect(await text("items", { slot: "head", q: "lionheart" })).toMatch(/1 item .*Lionheart Helm Item level 61 Off spec 1 Bank, tab 1 bound Off spec/);
    expect(await text("items", { q: "zzz" })).toMatch(/0 items Clear filters Nothing here matches\./);
  });

  it("are paged, and the pages keep the filters and the character", async () => {
    const c = anns.Madeup!.id;
    const page = await html("items", { c, place: "bank" });
    expect(page).toContain(`href="/gear/items?c=${c}&amp;place=bank&amp;page=2"`);
    expect(page).toContain(`href="/gear?c=${c}"`);
  });
});

describe("without characters", () => {
  it("the way leads to the upload, which says how to start", async () => {
    await pg.db.execute(sql`DELETE FROM gear.accounts WHERE user_id = ${ben}`);
    signedIn = ben;
    expect(await outcome(html("specs"))).toBe("to /gear/upload");
    expect(await outcome(html("items", { place: "bank" }))).toBe("to /gear/upload");
    const page = await html("upload");
    expect(page).toContain("https://github.com/thaynes43/wow-sandbox/tree/main/addons/GearLedger");
    expect(page.match(/<li>/g)).toHaveLength(4);
    expect(page).toMatch(/The game writes the file only then/);
  });
});

it("a removed character is gone, and back with the next file that has it", async () => {
  expect(await outcome(actions.removeCharacter(form({ character: anns.Bankless!.id })))).toBe("to /gear");
  expect((await of(ann)).Bankless).toBeUndefined();
  expect(await outcome(html("specs", { c: anns.Bankless!.id }))).toBe("not_found");
  await upload(ann, MADE_UP.newAccount(NOW));
  expect((await of(ann)).Bankless).toBeDefined();
});

it("names are text, whatever is in them", async () => {
  const at = NOW + 30;
  await upload(ben, { characters: [{ name: "<b>Bold</b>", surname: "&amp;", seenAt: at, specs: {}, sets: { at, list: [{ id: 0, name: "<i>Set</i>", items: { 1: 250597 } }] } }] });
  signedIn = ben;
  const page = await html("specs");
  expect(page).toContain("&lt;b&gt;Bold&lt;/b&gt; &amp;amp;");
  expect(page).toContain("&lt;i&gt;Set&lt;/i&gt;");
  expect(page).not.toMatch(/<b>|<i>/);
});
