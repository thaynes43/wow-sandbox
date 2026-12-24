import { gzipSync } from "node:zlib";
import { describe, expect, it } from "vitest";
import { FileRefused } from "@wow/uploads";
import { GEAR_LIMITS } from "../limits.js";
import { asBytes, exampleLedger, FAKE_GUID, fakeLedger, itemLink, lua, type FakeCharacter, type FakeLedger } from "../testing/ledger-file.js";
import { plainText, readLedger, type Ledger } from "./read-ledger.js";

// The reader on made-up files: what is taken, what is left out, what is refused.

const NOW = Date.UTC(2026, 11, 20, 12) / 1000;
const HOUR = 3600;

const read = (text: string, piece?: number): Promise<Ledger> => readLedger(asBytes(text, piece), NOW);
const one = async (character: Partial<FakeCharacter>, ledger: Partial<FakeLedger> = {}) => {
  const result = await read(fakeLedger({ characters: [{ seenAt: NOW - HOUR, ...character }], ...ledger }));
  return { ...result, character: result.characters[0]!, part: (kind: string) => result.characters[0]!.parts.find((p) => p.kind === kind) };
};
async function refusal(work: () => Promise<unknown>): Promise<{ code: string; message: string }> {
  try {
    await work();
  } catch (error) {
    if (error instanceof FileRefused) return { code: error.code, message: error.message };
    throw error;
  }
  return { code: "accepted", message: "" };
}

describe("a gear file", () => {
  it("gives everything the format names", async () => {
    const at = NOW - HOUR;
    const ledger = await read(fakeLedger(exampleLedger(at)));
    expect(ledger).toMatchObject({ savedAt: at, skipped: 0 });
    const [c] = ledger.characters;
    expect(c).toMatchObject({
      guid: FAKE_GUID, name: "Madeup", surname: "Example", class: "PALADIN", race: "Human", faction: "Alliance",
      level: 60, money: 1_234_567, specCount: 2, activeSpec: 1, seenAt: at,
      trees: { 1: [{ name: "Holy", points: 31 }, { name: "Protection", points: 20 }, { name: "Retribution", points: 0 }], 2: expect.any(Array) },
    });
    expect(c!.parts.map((p) => [p.kind, p.group, p.at, p.items.length])).toEqual([
      ["worn", 1, at - 600, 8],
      ["worn", 2, at - 3 * 24 * HOUR, 4],
      ["equipped", 0, at, 8],
      ["bags", 0, at, 5],
      ["bank", 0, at - 48 * HOUR, 2],
      ["sets", 0, at, 4],
    ]);
    const mace = { itemId: 12781, enchantId: 1900, gemIds: [], bonusIds: [], container: 0, slot: 16, count: 1, linkKnown: true };
    expect(c!.parts[2]!.items).toContainEqual({ ...mace, bound: null });
    expect(c!.parts[3]!.containers).toEqual([{ id: 0, slots: 16 }, { id: 1, slots: 16 }]);
    expect(c!.parts[3]!.items).toContainEqual(expect.objectContaining({ itemId: 14046, container: 1, slot: 0 }));
    expect(c!.parts[3]!.items).toContainEqual(expect.objectContaining({ itemId: 14047, container: 0, slot: 5, count: 20, bound: false }));
    expect(c!.parts[5]!.sets).toEqual([{ id: 0, name: "Tank", ignored: [4, 19] }]);
    // In the set, but the game could not find it: only its id is known.
    expect(c!.parts[5]!.items).toContainEqual({ itemId: 274418, enchantId: null, gemIds: [], bonusIds: [], container: 0, slot: 17, count: 1, bound: null, linkKnown: false });
    expect(ledger.accountBank).toMatchObject({ kind: "account_bank", at: at - 48 * HOUR, items: [{ container: 15, slot: 1, count: 200 }] });
  });

  it("reads the same in tiny pieces, compressed and with a byte order mark", async () => {
    const text = fakeLedger(exampleLedger(NOW - HOUR));
    const whole = await read(text);
    expect(await read(text, 1)).toEqual(whole);
    expect(await read(`﻿${text}`)).toEqual(whole);
    expect(await readLedger((async function* () { yield gzipSync(text); })(), NOW)).toEqual(whole);
  });

  it("keeps a part that was never seen apart from an empty one", async () => {
    const at = NOW - HOUR;
    expect((await one({ bags: { at, containers: {} } })).part("bank")).toBeUndefined();
    expect((await one({ bank: { at, containers: {} } })).part("bank")).toMatchObject({ at, items: [], containers: [] });
    expect((await one({ specs: { 1: { trees: [["Holy", 1]] }, 2: {} } })).character).toMatchObject({ trees: { 1: [{ name: "Holy", points: 1 }] }, parts: [] });
  });

  it("reads lists with and without keys, and gaps in them, as the game writes either", async () => {
    const at = NOW - HOUR;
    const links = (list: string) => `GearLedgerDB = {
      ["format"] = 1,
      ["characters"] = { ["${FAKE_GUID}"] = { ["seenAt"] = ${at},
        ["specs"] = { { ["trees"] = { { ["name"] = "Holy", ["points"] = 3 }, nil, { ["name"] = "Protection", ["points"] = 4 } } }, { ["wornAt"] = ${at}, ["worn"] = { ${list} } } },
        ["equipped"] = { ["at"] = ${at}, ["items"] = { nil, nil, "item:900003::::::::60:::::", [16] = "item:900016" } },
        ["bags"] = { ["at"] = ${at}, ["containers"] = { { ["slots"] = 4, ["items"] = { nil, { ["link"] = "item:900022::::::::60:::::" } } }, [0] = { ["slots"] = 16, ["items"] = {} } } },
        ["sets"] = { ["at"] = ${at}, ["list"] = { [1] = { ["id"] = 7, ["name"] = "Tank", ["items"] = { { ["id"] = 900001 } } } } } } } }`;
    const plain = await read(links(`"item:900001::::::::60:::::", nil, "item:900003::::::::60:::::"`));
    expect(plain).toEqual(await read(links(`[3] = "item:900003::::::::60:::::", [1] = "item:900001::::::::60:::::"`)).then((l) => ({ ...l, characters: l.characters.map((c) => ({ ...c, parts: c.parts.map((p) => ({ ...p, items: p.items.toSorted((a, b) => a.container - b.container || a.slot - b.slot) })) })) })));
    expect(plain.skipped).toBe(0);
    const [c] = plain.characters;
    expect(c!.trees).toEqual({ 1: [{ name: "Holy", points: 3 }, { name: "Protection", points: 4 }] });
    expect(c!.parts.map((p) => [p.kind, p.group, p.items.map((i) => [i.container, i.slot, i.itemId, i.linkKnown])])).toEqual([
      ["worn", 2, [[0, 1, 900_001, true], [0, 3, 900_003, true]]],
      // An item the game never loaded is its id and nothing more.
      ["equipped", 0, [[0, 3, 900_003, true], [0, 16, 900_016, false]]],
      ["bags", 0, [[1, 2, 900_022, true]]],
      ["sets", 0, [[7, 1, 900_001, false]]],
    ]);
  });

  it("counts a time ahead of the clock as now", async () => {
    const c = await one({ seenAt: NOW + 5 * 24 * HOUR, bags: { at: NOW + 60, containers: {} }, bank: { at: NOW - HOUR, containers: {} } });
    expect([c.savedAt, c.character.seenAt, c.part("bags")!.at, c.part("bank")!.at]).toEqual([NOW, NOW, NOW, NOW - HOUR]);
  });
});

describe("what is not as the format says", () => {
  it("is passed over when the format does not name it, and never comes out", async () => {
    const text = fakeLedger({
      characters: [{ seenAt: NOW - HOUR }],
      extra: { realm: "Zyxwv", mail: { from: "Zyxwv", deep: { er: ["Zyxwv", { Zyxwv: true }] } }, __proto__x: "Zyxwv", constructor: { name: "Zyxwv" } },
    }).replace(`["name"] = "Madeup"`, `["name"] = "Madeup",\n["guild"] = "Zyxwv",\n["notes"] = { ["x"] = "Zyxwv" }`);
    expect(text).toContain("guild");
    const ledger = await read(text);
    expect(ledger.skipped).toBe(0);
    expect(JSON.stringify(ledger)).not.toContain("Zyxwv");
  });

  it("is left out and counted when it is", async () => {
    const at = NOW - HOUR;
    const text = fakeLedger({
      characters: [
        { seenAt: at, equipped: { at, items: { 1: 900_001, 2: 900_002 } }, bags: { at, containers: { 0: { items: { 1: { id: 900_003, count: 5 }, 2: 900_004 } }, 9: { items: { 1: 900_005 } } } } },
        { guid: "Player-9999-0000000B", seenAt: 5 },
        { guid: "Somebody", seenAt: at },
      ],
    })
      .replace(itemLink(900_002), "item:nonsense")
      .replace(`["count"] = 5`, `["count"] = -5`)
      .replace(`["level"] = 60`, `["level"] = "sixty"`);
    const { characters, skipped } = await read(text);
    // Container 9 is no bag. Two characters have no usable id or time.
    expect(skipped).toBe(6);
    expect(characters).toHaveLength(1);
    expect(characters[0]).toMatchObject({ level: null, parts: [{ kind: "equipped", items: [{ itemId: 900_001 }] }, { kind: "bags", items: [{ itemId: 900_004 }] }] });
  });

  it("cannot take a part's time away: such a part is not used", async () => {
    const c = await one({ bank: { at: 0, containers: { 6: { items: { 1: 900_001 } } } } });
    expect([c.character.parts, c.skipped]).toEqual([[], 1]);
  });

  it("makes no name longer, invisible or more than one line", async () => {
    const name = `<img src=x onerror="alert(1)">\u0000\u0007‮​\n\tBob${"y".repeat(500)}`;
    const c = await one({ name, surname: "\u0001\u0002", specs: { 1: { trees: [["|cffff0000Red", 5]] } }, sets: { at: NOW - HOUR, list: [{ id: 1, name: `⁦${"z".repeat(300)}`, items: {} }] } });
    expect(c.character.name).toBe(`<img src=x onerror="alert(1)"> Boby`.padEnd(GEAR_LIMITS.name, "y"));
    expect(c.character.surname).toBeNull();
    expect(c.part("sets")!.sets[0]!.name).toBe("z".repeat(GEAR_LIMITS.setName));
    expect(plainText("👩‍🚀".repeat(50), 40)).toHaveLength(80);
    for (const nothing of [5, null, "", " \n ", "​"]) expect(plainText(nothing, 40)).toBeNull();
  });
});

describe("a file that is refused", () => {
  const code = async (text: string) => (await refusal(() => read(text))).code;

  it("is another addon's, and the reason says which file to take", async () => {
    for (const text of ["AuctionatorDB = {}", "GearLedgerSettings = {}", "GearLedgerDB = {}\nGearLedgerDB = {}"]) {
      const { code: why, message } = await refusal(() => read(text));
      expect([why, message]).toEqual(["wrong_file", expect.stringMatching(/not the GearLedger addon's file\. Choose GearLedger\.lua in _forever_\/WTF\/Account/)]);
    }
    expect(await refusal(() => read(`AucScanData = { ["Version"] = 1.4 }`))).toEqual({ code: "wrong_file", message: expect.stringMatching(/Auctioneer scan, which goes to the auction upload/) });
    expect(await code("PK\u0003\u0004zipzip")).toBe("zip");
  });

  it("has another format number, wherever the number stands", async () => {
    const file = (format: FakeLedger["format"]) => fakeLedger({ characters: [{ seenAt: NOW - HOUR }], format });
    expect(await refusal(() => read(file(2)))).toEqual({ code: "wrong_format", message: expect.stringMatching(/^The file has format 2 and the site reads format 1\. Update the GearLedger addon/) });
    for (const none of [null, "1", "<b>7</b>"]) {
      expect(await refusal(() => read(file(none)))).toEqual({ code: "wrong_format", message: expect.stringMatching(/^The file has no format number/) });
    }
    // Known before the rest arrives, when it comes first.
    expect(await code(`GearLedgerDB = { ["format"] = 2, ["characters"] = `)).toBe("wrong_format");
  });

  it("is cut short, damaged or not data", async () => {
    const text = fakeLedger(exampleLedger(NOW - HOUR));
    for (const share of [0.1, 0.5, 0.9, 0.999]) expect(["cut_short", "broken"], `${share}`).toContain(await code(text.slice(0, Math.floor(text.length * share) - 2)));
    expect(await code(text.trimEnd().slice(0, -1))).toBe("cut_short");
    expect(await code(text.replace(`["money"]`, `["money"`))).toBe("broken");
    expect(await code(`GearLedgerDB = os.execute("x")`)).toBe("broken");
    expect(await code("")).toBe("empty");
    expect(await code("-- nothing\n")).toBe("empty");
  });

  it("has no character in it, and the reason says what to do", async () => {
    for (const text of ["GearLedgerDB = nil", `GearLedgerDB = { ["format"] = 1 }`, fakeLedger({ characters: [], savedAt: NOW }), fakeLedger({ characters: [{ seenAt: 0 }] })]) {
      expect(await refusal(() => read(text))).toEqual({ code: "no_characters", message: expect.stringMatching(/Log in with the GearLedger addon on/) });
    }
  });

  it("is too large in any direction", async () => {
    const guid = (n: number) => `Player-1-${n.toString(16).toUpperCase().padStart(8, "0")}`;
    const crowd = (n: number) => fakeLedger({ characters: Array.from({ length: n }, (_, i) => ({ guid: guid(i), seenAt: NOW - HOUR })) });
    expect((await read(crowd(GEAR_LIMITS.characters))).characters).toHaveLength(GEAR_LIMITS.characters);
    expect(await code(crowd(GEAR_LIMITS.characters + 1))).toBe("too_many_characters");

    const tab = { slots: 200, items: Object.fromEntries(Array.from({ length: 200 }, (_, i) => [i + 1, 900_001])) };
    const full = { at: NOW - HOUR, containers: Object.fromEntries(Array.from({ length: 9 }, (_, i) => [6 + i, tab])) };
    const hoard = fakeLedger({ characters: Array.from({ length: 30 }, (_, i) => ({ guid: guid(i), seenAt: NOW - HOUR, bank: full })) });
    expect(await code(hoard)).toBe("too_many_items");

    const padded = `GearLedgerDB = { ["x"] = "${"y".repeat(GEAR_LIMITS.textBytes)}" }`;
    expect(await code(padded)).toBe("too_large");
    expect((await refusal(() => readLedger((async function* () { yield gzipSync(padded); })(), NOW))).code).toBe("too_large");
    expect(await code(`GearLedgerDB = ${"{".repeat(100)}`)).toBe("too_deep");
  });

  it("names nothing from the file in its reason", async () => {
    const texts = ["Zyxwv = {}", fakeLedger({ characters: [{ seenAt: 0, name: "Zyxwv" }] }), `GearLedgerDB = { ["format"] = "Zyxwv" }`, `GearLedgerDB = { ["characters"] = Zyxwv }`];
    for (const text of texts) expect((await refusal(() => read(text))).message).toMatch(/^(?!.*Zyxwv).{20,300}$/);
  });
});

it("the made-up file is written as the game writes one", () => {
  expect(lua({ a: [1, "x\"y\\"], b: new Map([[0, true]]), c: null })).toBe(`{\n["a"] = {\n1,\n"x\\"y\\\\",\n},\n["b"] = {\n[0] = true,\n},\n["c"] = nil,\n}`);
});
