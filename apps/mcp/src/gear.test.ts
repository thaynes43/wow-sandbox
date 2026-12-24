import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { parseItem, storeItems } from "@wow/auctions/feed";
import { itemRecord } from "@wow/auctions/testing";
import { claimGearUploadLink, GEAR_LIMITS, runGearUpload } from "@wow/gear";
import { asBytes, exampleLedger, fakeLedger, type FakeCharacter, type FakeLedger } from "@wow/gear/testing";
import { startTestMcp, type TestMcp } from "./testing/server.js";
import type { Problem } from "./tools/errors.js";
import { GEAR_TOOL_LIMITS } from "./tools/gear.js";

// The gear tools over the real endpoint, on made-up characters: what an agent
// reads, whose it is, and that "never seen" is not "empty".

const HOUR = 3600;
const NOW = Math.floor(Date.now() / 1000);
const A = "Player-1-0000000A";
const B = "Player-1-0000000B";
let mcp: TestMcp;
let token: string;
let log: ReturnType<typeof vi.spyOn>;

beforeAll(async () => {
  log = vi.spyOn(console, "log").mockImplementation(() => {});
  mcp = await startTestMcp({ reference: true });
  await storeItems(mcp.pg.db, [
    parseItem(272437, itemRecord({ id: 272437, name: "Adaptive Combat Assistant", quality: "RARE", class: [4, "Armor"], subclass: [0, "Miscellaneous"], hideSubclass: true, slot: ["TRINKET", "Trinket"], level: 65, effects: ["Equip: Made-up effect. ".repeat(40)] })),
    parseItem(12781, itemRecord({ id: 12781, name: "Serenity", quality: "RARE", class: [2, "Weapon"], subclass: [4, "Mace"], slot: ["WEAPON", "One-Hand"], level: 57, stats: [["Oomph", 7]] })),
  ]);
});
afterAll(async () => {
  log?.mockRestore();
  await mcp?.stop();
});
beforeEach(async () => {
  token = await mcp.token("read upload personal");
  log.mockClear();
});

type Json = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any
async function ask(name: string, args: Record<string, unknown> = {}, as = token): Promise<Json> {
  const result = await mcp.call(as, name, args);
  expect(result.isError, result.content[0]!.text).toBeUndefined();
  return JSON.parse(result.content[0]!.text) as Json;
}
async function why(name: string, args: Record<string, unknown> = {}, as = token): Promise<Problem> {
  const result = await mcp.call(as, name, args);
  expect(result.isError).toBe(true);
  return (result.structuredContent as { error: Problem }).error;
}
/** Through the tool's own link, as an agent does it. */
async function send(ledger: FakeLedger, as = token): Promise<string> {
  const { url, uploadId } = await ask("gear_create_upload_link", {}, as);
  await runGearUpload(mcp.pg.db, await claimGearUploadLink(mcp.pg.db, String(url).split("/").at(-1)!), asBytes(fakeLedger(ledger)));
  return uploadId as string;
}
const character = (over: Partial<FakeCharacter>): FakeCharacter => ({ guid: A, seenAt: NOW - HOUR, ...over });

describe("with the example character", () => {
  beforeEach(() => send(exampleLedger(NOW - HOUR)));

  it("lists the character with its specs, its sets and the age of each place", async () => {
    const { characters } = await ask("gear_list_characters");
    expect(characters).toEqual([
      {
        characterId: expect.stringMatching(/^[0-9a-f-]{36}$/),
        name: "Madeup Example", class: "Paladin", race: "Human", faction: "Alliance", level: 60,
        money: { copper: 1_234_567, text: "123g 45s 67c" },
        lastPlayed: new Date((NOW - HOUR) * 1000).toISOString(),
        hoursAgo: 1,
        mainSpec: { talentTab: "primary", talents: { Holy: 31, Protection: 20, Retribution: 0 }, activeNow: true, gearLastWorn: { seen: true, seenAt: expect.any(String), hoursAgo: 1.2 }, equipmentSet: null },
        mainSpecChosenByUser: false,
        offSpec: { talentTab: "secondary", talents: { Holy: 0, Protection: 11, Retribution: 40 }, activeNow: false, gearLastWorn: { seen: true, seenAt: expect.any(String), hoursAgo: 73 }, equipmentSet: null },
        equipmentSetsInGame: ["Tank"],
        places: {
          equipped: { seen: true, items: 8, seenAt: expect.any(String), hoursAgo: 1 },
          bags: { seen: true, items: 4, freeSlots: 28, seenAt: expect.any(String), hoursAgo: 1 },
          bank: { seen: true, items: 2, freeSlots: 96, seenAt: expect.any(String), hoursAgo: 49 },
          account_bank: { seen: true, items: 1, freeSlots: 97, seenAt: expect.any(String), hoursAgo: 49 },
        },
      },
    ]);
  });

  it("shows both specs by slot, and where each piece is now", async () => {
    const answer = await ask("gear_get_spec_gear");
    expect(answer).toMatchObject({ character: "Madeup Example", sources: expect.stringMatching(/Blizzard/) });
    const { gear } = answer.mainSpec;
    expect(gear).toMatchObject({ seen: true, from: "last_worn", hoursAgo: 1.2 });
    expect(gear.slots.map((s: Json) => s.slot)).toEqual(["Head", "Chest", "Wrist", "Finger 1", "Finger 2", "Trinket 1", "Main Hand", "Off Hand"]);
    expect(gear.emptySlots).toEqual(["Neck", "Shoulder", "Back", "Shirt", "Tabard", "Hands", "Waist", "Legs", "Feet", "Trinket 2", "Ranged", "Ammo"]);
    expect(gear.slots[6]).toEqual({
      slot: "Main Hand", id: 12781, name: "Serenity", nameKnown: true, nameSource: "Blizzard", quality: 3, wornIn: "One-Hand", itemLevel: 57, category: "Weapon: Mace",
      enchant: { id: 1900, name: "Crusader" }, does: "One-Hand · Mace · +7 Oomph", now: { place: "equipped" },
    });
    expect(gear.slots[2]).toMatchObject({ slot: "Wrist", name: "Commander's Vambraces", suffix: "of the Eagle", does: null, blizzardRecord: "not_yet", now: { place: "equipped" } });
    // A pair of the same ring is two pieces.
    expect([gear.slots[3].now, gear.slots[4].now]).toEqual([{ place: "equipped" }, { place: "equipped" }]);
    const trinket = gear.slots[5];
    expect(trinket.does).toHaveLength(GEAR_TOOL_LIMITS.lineMax);

    const twoHander = answer.offSpec.gear.slots.at(-1);
    // It fills both hands, so the off hand is not empty.
    expect(answer.offSpec.gear.emptySlots).not.toContain("Off Hand");
    expect(twoHander).toMatchObject({ slot: "Main Hand", name: "Arcanite Reaper", wornIn: "Two-Hand", enchant: { name: "Crusader" }, now: { place: "bank", in: "Tab 1" } });
    expect(await ask("gear_get_spec_gear", { spec: "off" })).not.toHaveProperty("mainSpec");
  });

  it("shows one of the game's equipment sets, by name in any case", async () => {
    const { equipmentSet } = await ask("gear_get_spec_gear", { equipmentSet: "tank" });
    expect(equipmentSet).toMatchObject({ from: "equipment_set", equipmentSet: "Tank", slotsTheSetLeavesAlone: ["Shirt", "Tabard"] });
    // The game could not find the shield, but the site knows where it is.
    expect(equipmentSet.slots.at(-1)).toMatchObject({ slot: "Off Hand", name: "Burrow Barricade", now: { place: "equipped" } });
    expect(equipmentSet.slots.at(-1)).not.toHaveProperty("note");
    expect(equipmentSet.emptySlots).not.toContain("Shirt");
    expect(await why("gear_get_spec_gear", { equipmentSet: "Fishing" })).toMatchObject({ reason: "not_found", fields: ["equipmentSet"], useTool: "gear_list_characters" });
    expect(await why("gear_get_spec_gear", { equipmentSet: "Tank", spec: "main" })).toMatchObject({ reason: "invalid_input", fields: ["spec", "equipmentSet"] });
  });

  it("answers whether there is a spare trinket, and where", async () => {
    const { items, matches } = await ask("gear_list_items", { slot: "trinket" });
    expect(matches).toBe(2);
    expect(items.map((i: Json) => [i.name, i.wornIn, i.usedBy, i.where])).toEqual([
      ["Adaptive Combat Assistant", "Trinket", ["main", "off"], [{ place: "equipped", slots: ["Trinket 1"], count: 1 }]],
      ["Arena Grand Master", "Trinket", [], [{ place: "bags", in: ["Backpack"], count: 1, bound: true }]],
    ]);
  });

  it("adds an item up over all places, with a bag in use marked", async () => {
    const cloth = (await ask("gear_list_items", { query: "runecloth" })).items;
    expect(cloth.map((i: Json) => [i.name, i.count])).toEqual([["Runecloth Bag", 1], ["Runecloth", 227]]);
    expect(cloth[1].where).toEqual([
      { place: "bags", in: ["Backpack", "Bag 1"], count: 27, bound: false },
      { place: "account_bank", in: ["Tab 1"], count: 200, bound: false },
    ]);
    expect(cloth[0].where).toEqual([{ place: "bags", in: ["Bag 1"], inUseAsBag: true, count: 1 }]);
  });

  it("filters by words, id, place and category, and tells nothing found from a wrong category", async () => {
    const names = async (args: Json) => (await ask("gear_list_items", args)).items.map((i: Json) => i.name);
    expect(await names({ query: "eagle commander's" })).toEqual(["Commander's Vambraces"]);
    expect(await names({ query: "12784" })).toEqual(["Arcanite Reaper"]);
    expect(await names({ query: "100%" })).toEqual([]);
    expect(await names({ place: "bank" })).toEqual(["Arcanite Reaper", "Major Healing Potion"]);
    expect(await names({ category: "Consumable" })).toEqual(["Major Healing Potion"]);
    expect(await names({ category: "Weapon", subcategory: "Two-Handed Axe" })).toEqual(["Arcanite Reaper"]);
    expect(await names({ slot: "off_hand" })).toEqual(["Burrow Barricade", "Serenity"]);
    expect(await ask("gear_list_items", { category: "Recipe" })).toMatchObject({ matches: 0, items: [], nextPage: null });
    expect(await why("gear_list_items", { category: "Recepies" })).toMatchObject({ reason: "not_found", fields: ["category"] });
  });

  it("pages, and ends", async () => {
    const seen: string[] = [];
    let page: number | null = 1;
    while (page) {
      const answer: Json = await ask("gear_list_items", { limit: 5, page });
      seen.push(...answer.items.map((i: Json) => i.name));
      page = answer.nextPage;
    }
    expect(seen).toHaveLength(13);
    expect(new Set(seen).size).toBe(13);
    expect(await why("gear_list_items", { limit: 5, page: 4 })).toMatchObject({ reason: "past_last_page", fields: ["page"] });
  });

  it("uses an equipment set for a spec once the user says so, and says when the set is gone", async () => {
    const { saved } = await ask("gear_save_choices", { mainSpec: "secondary", offSpecSet: "TANK" });
    expect(saved).toMatchObject({ mainSpec: { talentTab: "secondary", equipmentSet: null }, offSpec: { talentTab: "primary", equipmentSet: "Tank" } });
    const { mainSpec, offSpec } = await ask("gear_get_spec_gear");
    expect(mainSpec.gear).toMatchObject({ from: "last_worn", slots: expect.arrayContaining([expect.objectContaining({ name: "Arcanite Reaper" })]) });
    expect(offSpec.gear).toMatchObject({ from: "equipment_set", equipmentSet: "Tank" });
    expect((await ask("gear_list_items", { query: "arcanite" })).items[0].usedBy).toEqual(["main"]);
    // Bracers are in no set, so no spec uses them now.
    expect((await ask("gear_list_items", { slot: "wrist" })).items[0].usedBy).toEqual([]);

    await send({ characters: [character({ guid: "Player-9999-0A0B0C0D", sets: { at: NOW, list: [] }, seenAt: NOW })] });
    const after = await ask("gear_get_spec_gear", { spec: "off" });
    expect(after.offSpec).toMatchObject({ note: expect.stringMatching(/no longer has the equipment set "Tank"/), gear: { from: "last_worn" } });
    expect((await ask("gear_list_characters")).characters[0].offSpec.note).toMatch(/no longer has that equipment set/);
  });

  it("refuses choices the game does not have, and saves nothing", async () => {
    expect(await why("gear_save_choices", { mainSpec: "secondary", mainSpecSet: "Fishing" })).toMatchObject({ reason: "not_found", fields: ["mainSpecSet"] });
    expect(await why("gear_save_choices")).toMatchObject({ reason: "invalid_input", fields: ["mainSpec", "mainSpecSet", "offSpecSet"] });
    expect((await ask("gear_list_characters")).characters[0]).toMatchObject({ mainSpecChosenByUser: false });
  });
});

describe("what nobody has looked into", () => {
  const bagsOnly = character({ bags: { at: NOW - HOUR, containers: { 0: { slots: 16, items: { 1: 6948 } } } } });

  it("reads differently from what is empty", async () => {
    await send({ characters: [bagsOnly] });
    const before = await ask("gear_list_items");
    expect(before.places.bank).toEqual({ seen: false, note: expect.stringMatching(/never open while the addon was on.*does not mean that it is empty/) });
    expect(before.note).toBe("Never seen: worn gear, bank, account bank. Anything there is missing from this list.");
    expect(await why("gear_list_items", { place: "bank" })).toMatchObject({ reason: "no_data", fields: ["place"], message: expect.stringMatching(/never open.*Open it in the game, log out, and upload/) });
    expect((await ask("gear_get_spec_gear")).mainSpec.gear).toEqual({ seen: false, note: expect.stringMatching(/No gear is on record for this spec yet.*place "equipped"/) });

    await send({ characters: [{ ...bagsOnly, bank: { at: NOW - HOUR, containers: { 6: { slots: 98 } } } }] });
    const after = await ask("gear_list_items", { place: "bank" });
    expect(after).toMatchObject({ matches: 0, items: [], places: { bank: { seen: true, items: 0, freeSlots: 98 } } });
    expect(after).not.toHaveProperty("note");
  });

  it("has no off spec where the game has one spec", async () => {
    await send({ characters: [character({ specCount: 1, specs: { 1: { wornAt: NOW - HOUR, worn: { 1: 250597 } } } })] });
    expect((await ask("gear_get_spec_gear")).offSpec).toBeNull();
    expect(await why("gear_get_spec_gear", { spec: "off" })).toMatchObject({ reason: "no_data", fields: ["spec"] });
    expect(await why("gear_save_choices", { mainSpec: "secondary" })).toMatchObject({ reason: "invalid_input", fields: ["mainSpec"], message: expect.stringMatching(/Nothing was saved/) });
  });

  it("does not pass a piece off as gone when it may be in a bank nobody opened", async () => {
    await send({ characters: [character({ equipped: { at: NOW - HOUR, items: {} }, specs: { 1: { wornAt: NOW - HOUR, worn: { 1: 250597 } } }, sets: { at: NOW - HOUR, list: [{ id: 0, name: "Lost", items: { 1: -250597 } }] } })] });
    const answer = await ask("gear_get_spec_gear", { spec: "main" });
    expect(answer.mainSpec.gear.slots[0]).toMatchObject({ name: "Enriched Thorium Helm", now: null });
    expect(answer.places.bank).toMatchObject({ seen: false });
    const lost = (await ask("gear_get_spec_gear", { equipmentSet: "Lost" })).equipmentSet.slots[0];
    expect(lost).toMatchObject({ now: null, note: expect.stringMatching(/only the item itself/) });
  });
});

describe("several characters", () => {
  const bank = (id: number) => ({ at: NOW - HOUR, containers: { 6: { slots: 28, items: { 1: id } } } });
  beforeEach(() =>
    send({
      characters: [
        character({ name: "Madeup", surname: "One", level: 60, bank: bank(14047) }),
        character({ guid: B, name: "Madeup", surname: "Two", level: 12, class: "MAGE", race: "NightElf", seenAt: NOW - 60, bank: bank(14047) }),
      ],
    }),
  );

  it("mean the one played last unless one is named, and the answer says which", async () => {
    expect((await ask("gear_list_characters")).characters.map((c: Json) => [c.name, c.race])).toEqual([["Madeup Two", "Night Elf"], ["Madeup One", "Human"]]);
    expect(await ask("gear_list_items")).toMatchObject({ character: "Madeup Two" });
    expect(await ask("gear_list_items", { character: "madeup one" })).toMatchObject({ character: "Madeup One" });
    const { characterId } = await ask("gear_get_spec_gear", { character: "Madeup One" });
    expect(await ask("gear_get_spec_gear", { character: characterId })).toMatchObject({ character: "Madeup One" });
  });

  it("are asked about again when the name fits more than one, without a name in the message", async () => {
    const error = await why("gear_list_items", { character: "madeup" });
    expect(error).toMatchObject({ reason: "invalid_input", fields: ["character"], message: expect.stringMatching(/ids: [0-9a-f-]{36} \(level 12 Mage\), [0-9a-f-]{36} \(level 60 Paladin\)\.$/) });
    const none = await why("gear_get_spec_gear", { character: "Zyxwv" });
    expect(none).toMatchObject({ reason: "not_found", useTool: "gear_list_characters" });
    expect(error.message + none.message).not.toMatch(/madeup|zyxwv/i);
  });

  it("can be searched together", async () => {
    const answer = await ask("gear_list_items", { allCharacters: true });
    expect(answer.items).toHaveLength(1);
    expect(answer.items[0]).toMatchObject({ name: "Runecloth", count: 2 });
    expect(answer.items[0].where.map((w: Json) => w.character).sort()).toEqual(["Madeup One", "Madeup Two"]);
    expect(answer.characters).toEqual([expect.objectContaining({ character: "Madeup Two", neverSeen: ["equipped", "bags", "account_bank"] }), expect.objectContaining({ character: "Madeup One" })]);
    expect(answer.note).toMatch(/for at least one of the characters/);
    expect(await why("gear_list_items", { allCharacters: true, character: "Madeup One" })).toMatchObject({ reason: "invalid_input", fields: ["character", "allCharacters"] });
    expect(await why("gear_list_items", { allCharacters: true, place: "account_bank" })).toMatchObject({ reason: "no_data", fields: ["place"] });
  });
});

describe("whose it is", () => {
  it("comes from the token: nobody reads or changes another person's characters or uploads", async () => {
    const uploadId = await send({ characters: [character({ name: "Zyxwv", bank: { at: NOW - HOUR, containers: { 6: { items: { 1: 14047 } } } } })] });
    const { characterId } = (await ask("gear_list_characters")).characters[0];
    const other = await mcp.token("read upload personal");
    expect(await ask("gear_list_characters", {}, other)).toEqual({ characters: [], hint: expect.stringMatching(/GearLedger/) });
    for (const [name, args] of [["gear_list_items", {}], ["gear_get_spec_gear", {}], ["gear_save_choices", { mainSpec: "secondary" }]] as const) {
      expect(await why(name, { ...args, character: characterId }, other), name).toMatchObject({ reason: "no_data", useTool: "gear_create_upload_link" });
    }
    await send({ characters: [character({ name: "Mine" })] }, other);
    expect(await why("gear_list_items", { character: characterId }, other)).toMatchObject({ reason: "not_found" });
    expect(await why("gear_list_items", { character: "Zyxwv" }, other)).toMatchObject({ reason: "not_found" });
    expect((await ask("gear_list_items", { allCharacters: true }, other)).items).toEqual([]);
    expect(await why("gear_get_upload", { uploadId }, other)).toMatchObject({ reason: "not_found", fields: ["uploadId"] });
    expect((await ask("gear_get_upload", {}, other)).uploads).toHaveLength(1);
    expect((await ask("gear_list_characters")).characters[0]).toMatchObject({ name: "Zyxwv Example", mainSpecChosenByUser: false });
  });

  it("is never the game's own id, and no name reaches the log", async () => {
    await send({ characters: [character({ name: "Zyxwv", surname: "Madeupsson", bank: { at: NOW - HOUR, containers: { 6: { items: { 1: 14047 } } } }, sets: { at: NOW - HOUR, list: [{ id: 0, name: "Qqset", items: { 1: 14047 } }] } })] });
    const answers = [];
    for (const [name, args] of [["gear_list_characters", {}], ["gear_list_items", { character: "Zyxwv" }], ["gear_get_spec_gear", { equipmentSet: "Qqset" }], ["gear_save_choices", { mainSpecSet: "Qqset" }], ["gear_get_upload", {}]] as const) answers.push(await ask(name, args));
    expect(JSON.stringify(answers)).toContain("Zyxwv");
    expect(JSON.stringify(answers)).not.toMatch(/Player-|0000000A/);
    expect(log.mock.calls.length).toBeGreaterThan(5);
    expect(JSON.stringify(log.mock.calls)).not.toMatch(/Zyxwv|Madeupsson|Qqset|Player-|gear\/upload\//i);
  });
});

describe("scopes", () => {
  it("let a reader read, and neither upload nor change anything", async () => {
    const reader = await mcp.token("read");
    expect(await ask("gear_list_characters", {}, reader)).toMatchObject({ characters: [] });
    expect(await why("gear_create_upload_link", {}, reader)).toMatchObject({ reason: "not_allowed" });
    expect(await why("gear_save_choices", { mainSpec: "primary" }, reader)).toEqual({ reason: "not_allowed", message: expect.stringMatching(/^This connection may not change your gear choices\. To allow it, disconnect this site/) });
  });
});

describe("an upload", () => {
  it("is one link, which says how to send the file and what came of it", async () => {
    const link = await ask("gear_create_upload_link");
    expect(link).toMatchObject({ method: "PUT", url: expect.stringMatching(/^https:\/\/wowforever\.example\.test\/gear\/upload\/[\w-]{43}$/), examples: { windows: expect.stringMatching(/^curl\.exe -sS -T GearLedger\.lua "/) } });
    expect((await ask("gear_get_upload", { uploadId: link.uploadId })).uploads).toEqual([expect.objectContaining({ status: "waiting", linkExpiresAt: link.expiresAt })]);
    const uploadId = await send(exampleLedger(NOW - HOUR));
    expect((await ask("gear_get_upload", { uploadId })).uploads[0]).toEqual({
      uploadId, status: "stored", message: null, sentFrom: { way: "one_time_link" }, createdAt: expect.any(String), linkExpiresAt: null, fileSavedAt: new Date((NOW - HOUR) * 1000).toISOString(),
      charactersInFile: 1, newerParts: 8, itemsInThem: 32, unreadable: 0,
    });
    const again = await send(exampleLedger(NOW - HOUR));
    expect((await ask("gear_get_upload", { limit: 1 })).uploads).toEqual([expect.objectContaining({ uploadId: again, status: "unchanged", message: expect.stringMatching(/^Nothing in the file is newer/) })]);
  });

  it("says when a PC sent it by itself, which only the user can set up, on the site", async () => {
    const uploadId = await send(exampleLedger(NOW - HOUR));
    await mcp.pg.db.execute(`WITH pc AS (INSERT INTO upload_pcs (user_id, name, market_slug, key_hash, set_up_at) SELECT user_id, 'Gaming PC', 'us-normal-alliance', repeat('0', 64), now() FROM gear.uploads WHERE id = '${uploadId}' RETURNING id)
      UPDATE gear.uploads SET via = 'pc', link_hash = NULL, link_expires_at = NULL, pc_id = (SELECT id FROM pc) WHERE id = '${uploadId}'`);
    const sentFrom = async () => (await ask("gear_get_upload", { uploadId })).uploads[0].sentFrom;
    expect(await sentFrom()).toEqual({ way: "automatic", pc: "Gaming PC" });
    await mcp.pg.db.execute("DELETE FROM upload_pcs");
    expect(await sentFrom()).toEqual({ way: "automatic", pc: null });
  });

  it("has a limit per day", async () => {
    await ask("gear_create_upload_link");
    await mcp.pg.db.execute(`INSERT INTO gear.uploads (user_id, via, status) SELECT user_id, 'site', 'refused' FROM (SELECT user_id FROM gear.uploads ORDER BY created_at DESC LIMIT 1) u, generate_series(2, ${GEAR_LIMITS.perUserPerDay})`);
    expect(await why("gear_create_upload_link")).toEqual({ reason: "limit_reached", message: expect.stringMatching(/uploads in 24 hours/) });
  });
});

it("a character that owns as much as a file can hold still gives a bounded answer", async () => {
  const tab = (from: number) => ({ slots: 200, items: Object.fromEntries(Array.from({ length: 200 }, (_, i) => [i + 1, { id: from + i, enchant: 2802, bonuses: [12718], count: 20 }])) });
  const full = (first: number, tabs: number) => ({ at: NOW - HOUR, containers: Object.fromEntries(Array.from({ length: tabs }, (_, i) => [first + i, tab(900_000 + (first + i) * 200)])) });
  await send({ characters: [character({ bags: full(0, 6), bank: full(6, 9) })], accountBank: full(15, 9) });
  const result = await mcp.call(token, "gear_list_items", { limit: GEAR_TOOL_LIMITS.itemsMax });
  const answer = JSON.parse(result.content[0]!.text) as Json;
  expect(answer).toMatchObject({ matches: 4_800, nextPage: 2 });
  expect(answer.items).toHaveLength(GEAR_TOOL_LIMITS.itemsMax);
  // Nobody can name the item or its enchant: both still have their ids.
  expect(answer.items[0]).toMatchObject({ id: 900_000, name: "Item 900000", nameKnown: false, suffix: "of the Eagle", enchant: { id: 2802, name: null }, category: null, does: null });
  expect(result.content[0]!.text.length).toBeLessThan(40_000);
});
