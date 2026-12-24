import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { sql } from "drizzle-orm";
import { users } from "@wow/db";
import { startTestPostgres, type TestPostgres } from "@wow/db/testing";
import { UploadNotStarted } from "@wow/uploads";
import { ChoiceRefused, listGearCharacters, matchCharacters, removeGearCharacter, saveGearChoices } from "./characters.js";
import { GEAR_LIMITS } from "./limits.js";
import { getGearItemIds, listOwnedItems } from "./owned.js";
import { getSpecGear } from "./spec-gear.js";
import { asBytes, exampleLedger, fakeLedger, type FakeCharacter, type FakeLedger } from "./testing/ledger-file.js";
import { claimGearUploadLink, createGearUploadLink, findGearUploadLink, forgetOldGearUploads, getGearUpload, listGearUploads, runGearUpload, startGearUpload, takeGearUploadSlot } from "./uploads.js";

// Uploads against a real Postgres: what is kept of a file, whose it is, and
// that nothing older or somebody else's gets in the way.

const HOUR = 3600;
const NOW = Math.floor(Date.now() / 1000);
let pg: TestPostgres;
let ann: string;
let ben: string;
const logged: string[] = [];

beforeAll(async () => {
  pg = await startTestPostgres();
  const made = await pg.db.insert(users).values([{ email: "ann@example.test" }, { email: "ben@example.test" }]).returning({ id: users.id });
  [ann, ben] = made.map((u) => u.id) as [string, string];
});
afterAll(() => pg?.stop());
beforeEach(async () => {
  logged.length = 0;
  await pg.db.execute(sql`TRUNCATE gear.accounts, gear.uploads CASCADE`);
});

const A = "Player-1-0000000A";
const B = "Player-1-0000000B";
const C = "Player-1-0000000C";

async function send(text: string, options: { user?: string; now?: number } = {}) {
  const started = await startGearUpload(pg.db, options.user ?? ann);
  return runGearUpload(pg.db, started, asBytes(text), { log: (event, fields) => logged.push(JSON.stringify({ event, ...fields })), now: () => (options.now ?? NOW) * 1000 });
}
const file = (characters: FakeCharacter[], rest: Partial<FakeLedger> = {}, options: { user?: string; now?: number } = {}) => send(fakeLedger({ characters, ...rest }), options);
const tab = (...ids: number[]) => ({ 6: { slots: 28, items: Object.fromEntries(ids.map((id, i) => [i + 1, id])) } });
const vault = (...ids: number[]) => ({ 15: { slots: 98, items: Object.fromEntries(ids.map((id, i) => [i + 1, id])) } });
/** What a person has by the site: item ids and where. */
async function owned(user: string): Promise<string[]> {
  const { rows } = await listOwnedItems(pg.db, { userId: user, characters: await listGearCharacters(pg.db, user) });
  return rows.flatMap((r) => r.places.map((p) => `${r.item.itemId} ${p.place}`)).sort();
}
const count = async (table: string) => Number((await pg.db.execute(sql.raw(`SELECT count(*) AS n FROM gear.${table}`))).rows[0]!.n);

describe("an upload", () => {
  it("stores what the file has and says how much that was", async () => {
    expect(await send(fakeLedger(exampleLedger(NOW - HOUR)))).toMatchObject({ status: "stored", message: null, reason: null, via: "site", characters: 1, parts: 8, items: 32, skipped: 0, savedAt: new Date((NOW - HOUR) * 1000) });
    const [c] = await listGearCharacters(pg.db, ann);
    expect(c).toMatchObject({
      name: "Madeup", class: "PALADIN", level: 60, money: 1_234_567, specCount: 2, activeSpec: 1, mainChosen: false,
      lastPlayed: new Date((NOW - HOUR) * 1000),
      places: { equipped: { items: 8, slots: null }, bags: { items: 4, slots: 32 }, bank: { items: 2, slots: 98 }, account_bank: { items: 1, slots: 98 } },
      sets: { names: ["Tank"] },
      specs: [{ group: 1, role: "main", trees: [{ name: "Holy", points: 31 }, {}, {}], chosenSet: null }, { group: 2, role: "off", wornAt: new Date((NOW - 73 * HOUR) * 1000) }],
    });
  });

  it("logs and keeps no name of a character in its own record, and stores nothing the format does not name", async () => {
    await file([{ guid: A, name: "Zyxwv", surname: "Madeupsson", seenAt: NOW - HOUR }], { extra: { realm: "Qqrealm" } });
    await send(fakeLedger({ characters: [{ guid: A, name: "Zyxwv", seenAt: NOW - HOUR }] }).slice(0, -20));
    expect(logged.map((l) => JSON.parse(l))).toEqual([
      { event: "upload.done", section: "gear", upload: expect.any(String), status: "stored", characters: 1, parts: 1, items: 0, skipped: 0, ms: expect.any(Number), longestSliceMs: expect.any(Number) },
      { event: "upload.failed", section: "gear", upload: expect.any(String), status: "refused", reason: "cut_short" },
    ]);
    expect(logged.join()).not.toMatch(/Zyxwv|Madeupsson|Qqrealm|Player-/);
    const tables = await pg.db.execute(sql`
      SELECT table_schema || '.' || table_name AS name FROM information_schema.tables WHERE table_schema IN ('gear', 'auctions', 'public') AND table_type = 'BASE TABLE'`);
    const hits: string[] = [];
    for (const { name } of tables.rows) {
      const found = await pg.db.execute(sql.raw(`SELECT string_agg(t::text, '') ~ 'Zyxwv|Madeupsson' AS name, string_agg(t::text, '') ~ 'Qqrealm' AS realm FROM ${String(name)} t`));
      if (found.rows[0]!.name) hits.push(String(name));
      expect(found.rows[0]!.realm, String(name)).not.toBe(true);
    }
    expect(hits).toEqual(["gear.characters"]);
  });

  it("keeps nothing of a refused file but the reason", async () => {
    const cut = await send(fakeLedger(exampleLedger(NOW - HOUR)).slice(0, 900));
    expect(cut).toMatchObject({ status: "refused", reason: "cut_short", message: expect.stringMatching(/cut short/), characters: null });
    expect(await send("AuctionatorDB = {}")).toMatchObject({ status: "refused", reason: "wrong_file" });
    expect([await count("accounts"), await count("characters"), await count("parts")]).toEqual([0, 0, 0]);
  });

  it("says how many entries it could not read", async () => {
    const result = await send(fakeLedger({ characters: [{ guid: A, seenAt: NOW - HOUR, bank: { at: NOW - HOUR, containers: tab(900_001, 900_002) } }] }).replace("item:900002", "item:x"));
    expect(result).toMatchObject({ status: "stored", items: 1, skipped: 1, message: "1 entry could not be read and was left out." });
  });
});

describe("a part", () => {
  const with_ = (bagsAt: number, bankAt: number, id: number, over: Partial<FakeCharacter> = {}): FakeCharacter => ({
    guid: A, seenAt: bagsAt, bags: { at: bagsAt, containers: { 0: { items: { 1: id } } } }, bank: { at: bankAt, containers: tab(id + 1) }, ...over,
  });

  it("replaces the stored one only when it was seen later, each on its own", async () => {
    await file([with_(NOW - 5 * HOUR, NOW - 5 * HOUR, 900_010)]);
    // Bags are newer, the bank was not opened since.
    expect(await file([with_(NOW - 4 * HOUR, NOW - 5 * HOUR, 900_020)])).toMatchObject({ status: "stored", parts: 2, items: 1 });
    expect(await owned(ann)).toEqual(["900011 bank", "900020 bags"]);
    // An older file from another PC, whose bank is newer than ours.
    expect(await file([with_(NOW - 9 * HOUR, NOW - 2 * HOUR, 900_030, { level: 12, name: "Oldname" })])).toMatchObject({ status: "stored", parts: 1 });
    expect(await owned(ann)).toEqual(["900020 bags", "900031 bank"]);
    expect((await listGearCharacters(pg.db, ann))[0]).toMatchObject({ level: 60, name: "Madeup" });
  });

  it("stays when a file is older or the same, and the upload says so", async () => {
    const newest = [with_(NOW - HOUR, NOW - HOUR, 900_010)];
    await file(newest);
    for (const again of [newest, [with_(NOW - 3 * HOUR, NOW - 3 * HOUR, 900_020)]]) {
      expect(await file(again)).toMatchObject({ status: "unchanged", parts: 0, items: 0, message: expect.stringMatching(/^Nothing in the file is newer/) });
    }
    expect(await owned(ann)).toEqual(["900010 bags", "900011 bank"]);
  });

  it("stays when most of a newer one cannot be read, which is not empty", async () => {
    await file([with_(NOW - 5 * HOUR, NOW - 5 * HOUR, 900_010)]);
    const newer = fakeLedger({ characters: [{ guid: A, seenAt: NOW - HOUR, bank: { at: NOW - HOUR, containers: tab(900_020, 900_021, 900_022) } }] });
    expect(await send(newer.replaceAll("item:90002", "thing:90002"))).toMatchObject({ status: "stored", items: 0, skipped: 3 });
    expect(await owned(ann)).toEqual(["900010 bags", "900011 bank"]);
    expect((await listGearCharacters(pg.db, ann))[0]!.places.bank!.seenAt).toEqual(new Date((NOW - 5 * HOUR) * 1000));
  });

  it("stays when a newer file leaves it out, and so do characters and talents", async () => {
    await file([with_(NOW - 5 * HOUR, NOW - 5 * HOUR, 900_010, { specs: { 1: { trees: [["Holy", 31]], wornAt: NOW - 5 * HOUR, worn: { 1: 900_050 } } } }), { guid: B, name: "Other", seenAt: NOW - 6 * HOUR }], {
      accountBank: { at: NOW - 5 * HOUR, containers: vault(900_099) },
    });
    await file([{ guid: A, seenAt: NOW - HOUR, specs: { 1: {}, 2: {} } }]);
    expect(await owned(ann)).toEqual(["900010 bags", "900011 bank", "900099 account_bank"]);
    const [a, b] = await listGearCharacters(pg.db, ann);
    expect(a).toMatchObject({ lastPlayed: new Date((NOW - HOUR) * 1000), specs: [{ trees: [{ name: "Holy" }], wornAt: expect.any(Date) }, { trees: null, wornAt: null }] });
    expect(b).toMatchObject({ name: "Other" });
  });

  it("that is empty now replaces a full one", async () => {
    await file([with_(NOW - 5 * HOUR, NOW - 5 * HOUR, 900_010)]);
    await file([{ guid: A, seenAt: NOW - HOUR, bank: { at: NOW - HOUR, containers: { 6: { slots: 28 } } } }]);
    expect((await listGearCharacters(pg.db, ann))[0]!.places.bank).toEqual({ seenAt: new Date((NOW - HOUR) * 1000), items: 0, slots: 28 });
  });

  it("from a clock that is ahead does not lock out later uploads", async () => {
    const wrong = NOW + 400 * 24 * HOUR;
    expect(await file([with_(wrong, wrong, 900_010)], { savedAt: wrong })).toMatchObject({ status: "stored", savedAt: new Date(NOW * 1000) });
    expect((await listGearCharacters(pg.db, ann))[0]!.lastPlayed).toEqual(new Date(NOW * 1000));
    expect(await file([with_(NOW + 60, NOW + 60, 900_020)], {}, { now: NOW + 120 })).toMatchObject({ status: "stored" });
    expect(await owned(ann)).toEqual(["900020 bags", "900021 bank"]);
  });

  it("is stored once when two uploads arrive together, and the newer one wins", async () => {
    const results = await Promise.all([3, 1, 2].map((hours) => file([with_(NOW - hours * HOUR, NOW - hours * HOUR, 900_000 + hours * 10)])));
    expect(results.map((r) => r.status)).toContain("stored");
    expect(results.filter((r) => r.status === "failed")).toEqual([]);
    expect(await owned(ann)).toEqual(["900010 bags", "900011 bank"]);
    expect([await count("accounts"), await count("characters")]).toEqual([1, 1]);
  });
});

describe("game accounts", () => {
  const bank = (at: number, id: number) => ({ accountBank: { at, containers: vault(id) } });

  it("are told apart by their characters, each with its own account bank", async () => {
    await file([{ guid: A, seenAt: NOW - 5 * HOUR }, { guid: B, seenAt: NOW - 5 * HOUR }], bank(NOW - 5 * HOUR, 900_001));
    await file([{ guid: C, seenAt: NOW - 4 * HOUR }], bank(NOW - 4 * HOUR, 900_002));
    expect(await owned(ann)).toEqual(["900001 account_bank", "900002 account_bank"]);
    const characters = await listGearCharacters(pg.db, ann);
    const bankOf = async (guid: string) => {
      const id = String((await pg.db.execute(sql`SELECT id FROM gear.characters WHERE guid = ${guid}`)).rows[0]!.id);
      return (await listOwnedItems(pg.db, { userId: ann, characters: characters.filter((c) => c.id === id) })).rows.map((r) => r.item.itemId);
    };
    expect([await bankOf(A), await bankOf(B), await bankOf(C)]).toEqual([[900_001], [900_001], [900_002]]);
  });

  it("become one when a file has characters of both, and the bank seen last stays", async () => {
    await file([{ guid: A, seenAt: NOW - 5 * HOUR }], bank(NOW - 3 * HOUR, 900_001));
    await file([{ guid: B, seenAt: NOW - 4 * HOUR }], bank(NOW - 4 * HOUR, 900_002));
    await file([{ guid: A, seenAt: NOW - 2 * HOUR }, { guid: B, seenAt: NOW - 2 * HOUR }]);
    expect(await owned(ann)).toEqual(["900001 account_bank"]);
    expect([await count("accounts"), await count("characters"), await count("parts")]).toEqual([1, 2, 1]);
  });
});

describe("two people", () => {
  it("with the same character keep their own, whoever is newer", async () => {
    const mine = (id: number, at: number, name: string): FakeCharacter => ({ guid: A, name, seenAt: at, bank: { at, containers: tab(id) }, sets: { at, list: [{ id: 1, name: `Set of ${name}`, items: { 1: id } }] } });
    await file([mine(900_001, NOW - 5 * HOUR, "Annchar")], { accountBank: { at: NOW - HOUR, containers: vault(900_002) } });
    await file([mine(900_003, NOW - HOUR, "Benchar")], {}, { user: ben });
    expect([await owned(ann), await owned(ben)]).toEqual([["900001 bank", "900002 account_bank"], ["900003 bank"]]);
    const [a] = await listGearCharacters(pg.db, ann);
    const [b] = await listGearCharacters(pg.db, ben);
    expect([a!.name, b!.name]).toEqual(["Annchar", "Benchar"]);
    expect([a!.sets!.names, b!.sets!.names]).toEqual([["Set of Annchar"], ["Set of Benchar"]]);

    // Another person's character, by its id, is nobody's.
    expect((await listOwnedItems(pg.db, { userId: ben, characters: [a!] })).rows).toEqual([]);
    expect((await getSpecGear(pg.db, ben, { ...a!, specs: a!.specs.map((s) => ({ ...s, chosenSet: "Set of Annchar", chosenSetExists: true })) })).map((s) => s.gear)).toEqual([null, null]);
    await expect(saveGearChoices(pg.db, { userId: ben, characterId: a!.id, choices: { main: 2 } })).rejects.toThrow(ChoiceRefused);
    expect(await removeGearCharacter(pg.db, { userId: ben, characterId: a!.id })).toBe(false);
    expect((await listGearCharacters(pg.db, ann))[0]).toMatchObject({ name: "Annchar", mainChosen: false });
  });

  it("cannot see each other's uploads", async () => {
    const upload = await file([{ guid: A, seenAt: NOW - HOUR }]);
    expect(await getGearUpload(pg.db, { userId: ann, id: upload.id })).toEqual(upload);
    expect(await getGearUpload(pg.db, { userId: ben, id: upload.id })).toBeNull();
    expect(await listGearUploads(pg.db, ben)).toEqual([]);
    expect(await getGearUpload(pg.db, { userId: ann, id: "x' OR 1=1" })).toBeNull();
  });

  it("each lose everything with their account, and only theirs", async () => {
    const eve = (await pg.db.insert(users).values({ email: "eve@example.test" }).returning({ id: users.id }))[0]!.id;
    await file([{ guid: A, seenAt: NOW - HOUR, bank: { at: NOW - HOUR, containers: tab(900_001) } }], {}, { user: eve });
    await file([{ guid: A, seenAt: NOW - HOUR, bank: { at: NOW - HOUR, containers: tab(900_001) } }]);
    await pg.db.execute(sql`DELETE FROM users WHERE id = ${eve}`);
    expect([await count("characters"), await count("parts"), await count("items"), await count("uploads")]).toEqual([1, 1, 1, 1]);
  });
});

describe("a one-time link", () => {
  const code = async (work: () => Promise<unknown>) => work().then(() => "started", (e) => (e instanceof UploadNotStarted ? e.code : Promise.reject(e)));

  it("works once, for its owner", async () => {
    const { token, id } = await createGearUploadLink(pg.db, ann);
    expect(await findGearUploadLink(pg.db, token)).toMatchObject({ userId: ann });
    const claims = await Promise.all([1, 2].map(() => code(() => claimGearUploadLink(pg.db, token))));
    expect(claims.sort()).toEqual(["bad_link", "started"]);
    expect(await getGearUpload(pg.db, { userId: ann, id })).toMatchObject({ status: "reading", via: "link" });
    expect(await code(() => findGearUploadLink(pg.db, token))).toBe("bad_link");
    expect((await pg.db.execute(sql`SELECT count(*)::int AS n FROM gear.uploads WHERE uploads::text LIKE ${`%${token}%`}`)).rows).toEqual([{ n: 0 }]);
  });

  it("runs out, and is no link to an auction upload", async () => {
    const { token } = await createGearUploadLink(pg.db, ann);
    await pg.db.execute(sql`UPDATE gear.uploads SET link_expires_at = now() - interval '1 second'`);
    expect(await code(() => claimGearUploadLink(pg.db, token))).toBe("bad_link");
    expect(await listGearUploads(pg.db, ann)).toEqual([]);
  });

  it("is refused after too many uploads in a day", async () => {
    await pg.db.execute(sql`INSERT INTO gear.uploads (user_id, via, status) SELECT ${ann}, 'site', 'refused' FROM generate_series(1, ${GEAR_LIMITS.perUserPerDay})`);
    expect(await code(() => createGearUploadLink(pg.db, ann))).toBe("too_many");
    expect(await code(() => createGearUploadLink(pg.db, ben))).toBe("started");
  });

  it("and every other upload is forgotten after a month, but not what it stored", async () => {
    await file([{ guid: A, seenAt: NOW - HOUR }]);
    await send("AuctionatorDB = {}", { user: ben });
    await createGearUploadLink(pg.db, ben);
    expect(await forgetOldGearUploads(pg.db)).toBe(0);
    await pg.db.execute(sql`UPDATE gear.uploads SET created_at = now() - interval '31 days'`);
    const kept = await createGearUploadLink(pg.db, ann);
    expect(await forgetOldGearUploads(pg.db)).toBe(3);
    expect((await listGearUploads(pg.db, ann)).map((u) => u.id)).toEqual([kept.id]);
    expect(await count("characters")).toBe(1);
  });

  it("waits while others are being read", async () => {
    const release = Array.from({ length: GEAR_LIMITS.concurrent }, () => takeGearUploadSlot());
    expect(() => takeGearUploadSlot()).toThrow(/Try again in a minute/);
    for (const r of release) r();
    takeGearUploadSlot()();
  });
});

describe("a person's characters", () => {
  it("are at most as many as the site keeps", async () => {
    const some = (from: number, n: number) => Array.from({ length: n }, (_, i) => ({ guid: `Player-1-${(from + i).toString(16).toUpperCase().padStart(8, "0")}`, seenAt: NOW - HOUR }));
    await file(some(1, 30));
    expect(await file(some(100, 21))).toMatchObject({ status: "refused", reason: "too_many_characters", message: expect.stringMatching(/Nothing was stored/) });
    expect(await count("characters")).toBe(30);
    expect(await file(some(100, 20))).toMatchObject({ status: "stored" });
  });

  it("come the last played first, and are found by name or id", async () => {
    await file([{ guid: A, name: "Alpha", surname: "One", seenAt: NOW - 5 * HOUR }, { guid: B, name: "Beta", surname: null, seenAt: NOW - HOUR }, { guid: C, name: "Älpha", surname: "Two", seenAt: NOW - 6 * HOUR }]);
    await file([{ guid: "Player-2-0000000A", name: "Alpha", surname: "Three", seenAt: NOW - 7 * HOUR }]);
    const all = await listGearCharacters(pg.db, ann);
    expect(all.map((c) => c.name)).toEqual(["Beta", "Alpha", "Älpha", "Alpha"]);
    const names = (wanted: string) => matchCharacters(all, wanted).map((c) => `${c.name} ${c.surname}`);
    expect(names("beta")).toEqual(["Beta null"]);
    expect(names(" ALPHA  one ")).toEqual(["Alpha One"]);
    expect(names("alpha")).toEqual(["Alpha One", "Alpha Three"]);
    expect(names("älpha")).toEqual(["Älpha Two"]);
    expect(names("Alph")).toEqual([]);
    expect(names(all[0]!.id)).toEqual(["Beta null"]);
    expect(names(`Alpha Three (${all[3]!.id})`)).toEqual(["Alpha Three"]);
  });

  it("go one by one, the account bank with the last", async () => {
    await file([{ guid: A, name: "Alpha", seenAt: NOW - HOUR }, { guid: B, name: "Beta", seenAt: NOW - 2 * HOUR }], { accountBank: { at: NOW - HOUR, containers: vault(900_001) } });
    const [a, b] = await listGearCharacters(pg.db, ann);
    expect(await removeGearCharacter(pg.db, { userId: ann, characterId: a!.id })).toBe(true);
    expect(await owned(ann)).toEqual(["900001 account_bank"]);
    expect(await removeGearCharacter(pg.db, { userId: ann, characterId: b!.id })).toBe(true);
    expect(await removeGearCharacter(pg.db, { userId: ann, characterId: "nonsense" })).toBe(false);
    expect([await count("accounts"), await count("parts"), await count("items")]).toEqual([0, 0, 0]);
  });
});

describe("a person's choices", () => {
  const sets = (names: string[], at = NOW - HOUR): Partial<FakeCharacter> => ({ sets: { at, list: names.map((name, id) => ({ id, name, items: { 1: 900_100 + id } })) } });
  const save = async (choices: Parameters<typeof saveGearChoices>[1]["choices"]) => {
    const [c] = await listGearCharacters(pg.db, ann);
    await saveGearChoices(pg.db, { userId: ann, characterId: c!.id, choices });
    return (await listGearCharacters(pg.db, ann))[0]!;
  };
  const refused = (choices: Parameters<typeof save>[0]) => save(choices).then(() => "saved", (e) => (e instanceof ChoiceRefused ? e.about : Promise.reject(e)));

  it("say which spec is the main one and which set counts for it, and survive an upload", async () => {
    await file([{ guid: A, seenAt: NOW - 2 * HOUR, ...sets(["Tank", "Heal"], NOW - 2 * HOUR) }]);
    expect(await save({ main: 2, mainSet: "tank", offSet: "Heal" })).toMatchObject({
      mainChosen: true,
      specs: [{ group: 2, role: "main", chosenSet: "Tank", chosenSetExists: true }, { group: 1, role: "off", chosenSet: "Heal" }],
    });
    await file([{ guid: A, seenAt: NOW - HOUR, ...sets(["Heal"]), specs: { 2: { trees: [["Holy", 5]] } } }]);
    const [c] = await listGearCharacters(pg.db, ann);
    expect(c!.specs).toMatchObject([{ group: 2, chosenSet: "Tank", chosenSetExists: false, trees: [{ points: 5 }] }, { chosenSet: "Heal", chosenSetExists: true }]);
    expect(await save({ mainSet: null })).toMatchObject({ mainChosen: true, specs: [{ group: 2, chosenSet: null }, { chosenSet: "Heal" }] });
  });

  it("are refused when the game has no such thing, and then nothing is saved", async () => {
    await file([{ guid: A, seenAt: NOW - HOUR, ...sets(["Tank"]) }]);
    expect(await refused({ main: 2, offSet: "Fishing" })).toBe("offSet");
    expect((await listGearCharacters(pg.db, ann))[0]).toMatchObject({ mainChosen: false });
    await file([{ guid: A, seenAt: NOW - 60, specCount: 1 }]);
    expect([await refused({ main: 2 }), await refused({ offSet: "Tank" }), await refused({ mainSet: "Tank" })]).toEqual(["main", "offSet", "saved"]);
    expect((await listGearCharacters(pg.db, ann))[0]!.specs).toHaveLength(1);
  });
});

it("gives the feed every item once, what is worn first, and no more than asked", async () => {
  await file([{ guid: A, seenAt: NOW - HOUR, equipped: { at: NOW - HOUR, items: { 1: 900_009 } }, bank: { at: NOW - HOUR, containers: tab(900_001, 900_009, 900_002) }, sets: { at: NOW - HOUR, list: [{ id: 0, name: "Tank", items: { 1: 900_008 } }] } }]);
  await file([{ guid: B, seenAt: NOW - HOUR, bank: { at: NOW - HOUR, containers: tab(900_001) } }], {}, { user: ben });
  expect(await getGearItemIds(pg.db)).toEqual([900_008, 900_009, 900_001, 900_002]);
  expect(await getGearItemIds(pg.db, 2)).toEqual([900_008, 900_009]);
});
