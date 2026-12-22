import { gzipSync } from "node:zlib";
import { describe, expect, it } from "vitest";
import { chooseHouse } from "./choose-house.js";
import { ExportRefused } from "./errors.js";
import { EXPORT_LIMITS } from "./limits.js";
import { findUploadMarket, readServerKey, UPLOAD_MARKETS } from "./market-key.js";
import { cleanName, splitSuffix } from "./names.js";
import { readExport } from "./read-export.js";
import { readItemLink } from "./scan-file.js";
import { summarizeHouse } from "./summarize-house.js";
import { asBytes, fakeExport, fakeMarket, type FakeHouse, type FakeListing } from "../testing/export-file.js";

const NOW = Date.UTC(2026, 11, 20, 12) / 1000;
const AT = NOW - 1200;
const US = findUploadMarket("us-normal-alliance")!;

const listing = (over: Partial<FakeListing> = {}): FakeListing => ({ itemId: 900_001, name: "Tin Whistle", count: 1, buyout: 500, seen: AT + 5, ...over });
const many = (n: number, over: Partial<FakeListing> = {}) => Array.from({ length: n }, () => listing(over));
const house = (over: Partial<FakeHouse> = {}): FakeHouse => ({ key: "_Alliance", listings: many(120), lastFullScan: AT + 60, ...over });

async function scan(houses: FakeHouse[], options: { version?: string; market?: string } = {}) {
  const read = await readExport(asBytes(fakeExport(houses, options)));
  const chosen = chooseHouse(read, findUploadMarket(options.market ?? "us-normal-alliance")!, NOW);
  return { ...chosen, summary: await summarizeHouse(chosen.house, chosen.scan, NOW) };
}

async function refusal(work: () => Promise<unknown>): Promise<{ code: string; message: string }> {
  try {
    await work();
  } catch (error) {
    if (error instanceof ExportRefused) return { code: error.code, message: error.message };
    throw error;
  }
  return { code: "accepted", message: "" };
}
const code = async (work: () => Promise<unknown>) => (await refusal(work)).code;
const text = (value: string) => readExport(asBytes([value]));

describe("a server key", () => {
  it("proves what it says and nothing more", () => {
    expect(readServerKey("CAMWOWUS1Realm7PvE_Alliance")).toEqual({ region: "us", ruleset: "normal", faction: "alliance" });
    expect(readServerKey("CAMWOWEU12Realm10RPPvP_Horde")).toEqual({ region: "eu", ruleset: "roleplay-pvp", faction: "horde" });
    expect(readServerKey("CAMWOWUS1Realm10RP_Neutral")).toEqual({ region: "us", ruleset: "roleplay", faction: "neutral" });
    // Since build 71037 the realm is empty.
    expect(readServerKey("_Alliance")).toEqual({ region: null, ruleset: null, faction: "alliance" });
    // A name without its ruleset, a region whose house is not established, anything else.
    expect(readServerKey("CAMWOWUS4Realm3_Horde")).toEqual({ region: null, ruleset: null, faction: "horde" });
    expect(readServerKey("CAMWOWAU1Realm1PvE_Alliance")).toEqual({ region: null, ruleset: "normal", faction: "alliance" });
    expect(readServerKey("Somewhere")).toEqual({ region: null, ruleset: null, faction: null });
  });

  it("labels the markets on offer", () => {
    expect(UPLOAD_MARKETS.map((m) => m.label)).toContain("US PvP Horde");
    expect(new Set(UPLOAD_MARKETS.map((m) => m.slug)).size).toBe(UPLOAD_MARKETS.length);
  });
});

describe("an item link", () => {
  it("gives the item id and its bonus ids", () => {
    expect(readItemLink("|cnIQ2:|Hitem:6557::::::::1:1482:::1:12732::::::|h[X of Y]|h|r")).toEqual({ itemId: 6557, bonusIds: [12732] });
    expect(readItemLink("|cnIQ1:|Hitem:2589::::::::1:1482:::::::::|h[X]|h|r")).toEqual({ itemId: 2589, bonusIds: [] });
    expect(readItemLink("|cnIQ1:|Hitem:2589::::::::1:1482:::2:5:6:::::|h[X]|h|r")).toEqual({ itemId: 2589, bonusIds: [5, 6] });
    expect(readItemLink("|Hitem:2589|h[X]|h")).toEqual({ itemId: 2589, bonusIds: [] });
    for (const bad of ["", "2589", "|Hspell:5|h[X]|h", "|Hitem:0:|h[X]|h", "|Hitem:99999999999:|h[X]|h", "|Hitem:5::::::::1:1:::9999:1|h[X]|h"]) {
      expect(readItemLink(bad), bad).toBeNull();
    }
  });
});

describe("names", () => {
  it("keeps names the game uses", () => {
    for (const name of ["Bard's Boots", "Pattern: Red Kettle", "Formula: Oil (Rank 2)", 'Scroll: "Loud"', "Jäger-Stiefel", "Огненная сталь", "Really, Truly Old Hat"]) {
      expect(cleanName(name), name).toBe(name);
    }
  });
  it("drops anything else", () => {
    for (const name of ["", "x", " Hat", "Hat ", "Two  Spaces", "<b>Hat</b>", "|cffff0000Hat|r", "Hat\nTwo", "Hat‮tah", "Hat\u0000", "12 34", "x".repeat(81), "Go to www.example", "gold.example.com now", "Hat 🎩", "a/b", "$$$"]) {
      expect(cleanName(name), JSON.stringify(name)).toBeNull();
    }
  });
  it("splits off a suffix at the last 'of'", () => {
    expect(splitSuffix("Staff of Tin of the Stoat")).toEqual({ base: "Staff of Tin", suffix: "of the Stoat" });
    expect(splitSuffix("Tin Staff")).toBeNull();
  });
});

describe("reading an export", () => {
  it("turns listings into per-unit prices with the second-cheapest auction", async () => {
    const { summary, scan: picked } = await scan([
      house({
        listings: [
          ...many(100, { itemId: 900_099, name: "Filler" }),
          listing({ count: 20, buyout: 2000 }),
          listing({ count: 5, buyout: 400 }),
          listing({ count: 1, buyout: 0, minBid: 50 }),
          listing({ itemId: 900_002, name: "Tin Hat of the Stoat", bonusIds: [13_901], quality: 2, buyout: 9000 }),
          listing({ itemId: 900_002, name: "Tin Hat of Loud Magic", bonusIds: [13_904], quality: 2, buyout: 7000, seen: AT + 900 }),
        ],
      }),
    ]);
    expect(picked).toEqual({ at: AT + 60, complete: true, from: 0 });
    const row = (item: number, suffix = 0) => summary.rows.find((r) => r.itemId === item && r.suffixId === suffix)!;
    expect(row(900_001)).toEqual({
      itemId: 900_001, suffixId: 0, auctions: 3, quantity: 26, minUnitBuyout: 80, secondUnitBuyout: 100, medianUnitBuyout: 100, minUnitBid: 50, seenAt: null,
    });
    expect(row(900_002, 13_901)).toMatchObject({ auctions: 1, minUnitBuyout: 9000, secondUnitBuyout: null, seenAt: null });
    expect(row(900_002, 13_904).seenAt).toBe(AT + 900);
    expect(summary.levels.filter((l) => l.itemId === 900_001)).toEqual([
      { itemId: 900_001, suffixId: 0, unitPrice: 80, quantity: 5 },
      { itemId: 900_001, suffixId: 0, unitPrice: 100, quantity: 20 },
    ]);
    expect(summary.itemNames).toContainEqual({ id: 900_002, name: "Tin Hat", quality: 2 });
    expect(summary.suffixNames).toEqual([{ id: 13_901, name: "of the Stoat" }, { id: 13_904, name: "of Loud Magic" }]);
  });

  it("reads gzip, a byte order mark, an unpacked picture and tiny pieces alike", async () => {
    const file = [...fakeExport([house()])].join("");
    const plain = await scan([house()]);
    for (const body of [asBytes([file], 1), asBytes(["﻿", file]), (async function* () { yield gzipSync(file); })(), pieces(gzipSync(file), 1)]) {
      const [read] = await readExport(body);
      expect(read!.count).toBe(plain.house.count);
    }
    const loose = await scan([house({ unpacked: true })]);
    expect(loose.summary.rows).toEqual(plain.summary.rows);
  });

  it("drops the seller and never lets a player's name out", async () => {
    const read = await readExport(asBytes(fakeExport([house({ listings: [...many(120, { seller: "Zyxwv Madeupsson" })] })])));
    const chosen = chooseHouse(read, US, NOW);
    const summary = await summarizeHouse(chosen.house, chosen.scan, NOW);
    expect(JSON.stringify([read, summary])).not.toMatch(/Zyxwv|Madeupsson/);
  });

  it("leaves out listings the last scan did not see, several bonus ids, and unreadable rows, and counts them", async () => {
    const { summary } = await scan([
      house({ listings: [...many(200), listing({ flags: 2 }), listing({ flags: 4 }), listing({ bonusIds: [1, 2] }), listing({ count: 0 })] }),
    ]);
    expect(summary.listings).toBe(201);
    expect(summary.skipped).toEqual({ bad: 1, multiBonus: 1, gone: 1 });
    expect(await code(() => scan([house({ listings: [...many(120), ...many(5, { buyout: -1 })] })]))).toBe("bad_listings");
  });
});

async function* pieces(bytes: Uint8Array, size: number) {
  for (let i = 0; i < bytes.length; i += size) yield bytes.subarray(i, i + size);
}

describe("a complete or partial scan", () => {
  const rec = (start: number, end: number, over = {}) => ({ start, end, scanCount: 120, currentCount: 120, ...over });
  const complete = async (over: Partial<FakeHouse>) => (await scan([house(over)])).scan;

  it("is complete while nothing can have been removed", async () => {
    expect(await complete({})).toMatchObject({ at: AT + 60, complete: true });
    expect(await complete({ lastFullScan: NOW - 5000, lastScan: NOW - 5000 + 1700 })).toMatchObject({ complete: true });
  });

  it("is partial once later searches may have removed listings", async () => {
    expect(await complete({ lastFullScan: NOW - 5000, lastScan: NOW - 1000 })).toMatchObject({ at: NOW - 5000, complete: false });
  });

  it("stays complete when the addon's records show that almost nothing went", async () => {
    const full = NOW - 5000;
    const own = { ...rec(full - 100, full), currentCount: 1000 };
    expect(await complete({ lastFullScan: full, records: [rec(NOW - 900, NOW - 890, { size: "Micro", expired: 20 }), own] })).toMatchObject({ complete: true });
    expect(await complete({ lastFullScan: full, records: [rec(NOW - 900, NOW - 890, { size: "Micro", expired: 21 }), own] })).toMatchObject({ complete: false });
  });

  it("uses a newer full scan that broke off, as partial, without the older listings", async () => {
    const start = NOW - 600;
    const { scan: picked, summary } = await scan([
      house({
        lastFullScan: NOW - 90_000,
        listings: [...many(80, { seen: NOW - 90_100 }), ...many(150, { seen: start + 20 })],
        records: [rec(start, start + 60, { incomplete: true, scanCount: 150 })],
      }),
    ]);
    expect(picked).toEqual({ at: start + 60, complete: false, from: start });
    expect(summary.listings).toBe(150);
    expect(summary.skipped.gone).toBe(80);
  });

  it("ignores a broken-off scan that saw nothing", async () => {
    expect(await complete({ records: [rec(AT + 100, AT + 130, { incomplete: true, scanCount: 0 })] })).toMatchObject({ at: AT + 60, complete: true });
  });

  it("refuses a file without a full scan, a tiny one, and impossible dates", async () => {
    expect(await code(() => scan([house({ lastFullScan: null, lastScan: AT, records: [rec(AT, AT + 5, { size: "Micro" })] })]))).toBe("no_full_scan");
    expect(await code(() => scan([house({ listings: [] })]))).toBe("no_full_scan");
    expect(await code(() => scan([]))).toBe("no_full_scan");
    expect(await code(() => scan([house({ listings: many(50) })]))).toBe("too_few_listings");
    expect(await code(() => scan([house({ lastFullScan: NOW + 4000 })]))).toBe("bad_time");
    expect(await code(() => scan([house({ lastFullScan: 1_500_000_000 })]))).toBe("bad_time");
  });
});

describe("the market", () => {
  it("must not contradict the file", async () => {
    const wrong = await refusal(() => scan([house({ key: "_Horde" })]));
    expect(wrong).toEqual({ code: "wrong_market", message: "The file is from Horde, not US Normal Alliance. Check the market." });
    const pvp = await refusal(() => scan([house({ key: "CAMWOWUS1Realm2PvP_Alliance" })]));
    expect(pvp.message).toBe("The file is from US PvP Alliance, not US Normal Alliance. Check the market.");
    expect(await code(() => scan([house({ key: "_Neutral" })]))).toBe("neutral_house");
  });

  it("picks the scan that fits, and the newest of several", async () => {
    const old = house({ key: "CAMWOWUS1Realm7PvE_Alliance", lastFullScan: AT - 9000, listings: many(130) });
    const both = [old, house({ key: "_Horde", listings: many(140) }), house({ listings: many(150) })];
    expect((await scan(both)).summary.listings).toBe(150);
    expect((await scan(both, { market: "us-normal-horde" })).summary.listings).toBe(140);
    // The newest has no full scan: the next one that fits does.
    expect((await scan([old, house({ lastFullScan: null, lastScan: AT })])).summary.listings).toBe(130);
  });

  it("never shows a key from the file", async () => {
    const { message } = await refusal(() => scan([house({ key: "Zyxwv Madeupsson_Horde" })]));
    expect(message).not.toMatch(/Zyxwv/);
  });
});

describe("a file that is not an export", () => {
  it("is refused with the reason", async () => {
    expect(await code(() => text(""))).toBe("empty");
    expect(await code(() => text("  \n"))).toBe("empty");
    expect(await code(() => text("PK\u0003\u0004zipzipzip"))).toBe("zip");
    expect(await code(() => text(`AuctionatorDB = {\n["x"] = 1,\n}\n`))).toBe("wrong_file");
    expect(await code(() => text(`AucScanData = 5\n`))).toBe("wrong_file");
    expect(await code(() => text(`AucScanData = "x"\n`))).toBe("wrong_file");
    expect(await code(() => text(`<html>not found</html>`))).toBe("broken");
    expect(await code(() => text(`AucScanData = {} AucScanData = {}`))).toBe("wrong_file");
  });

  it("names the version it cannot read", async () => {
    const other = await refusal(() => scan([house()], { version: "1.5" }));
    expect(other.code).toBe("wrong_version");
    expect(other.message).toContain("version 1.5");
    expect(await code(() => text(`AucScanData = { ["scans"] = { }, }`))).toBe("wrong_version");
    expect((await refusal(() => scan([house()], { version: `"<script>"` }))).message).toContain("version none");
  });

  it("is refused when cut off anywhere, plain or compressed", async () => {
    const file = [...fakeExport([house()])].join("");
    for (let i = 1; i < 20; i++) {
      const at = Math.floor((file.length * i) / 20);
      expect(["cut_short", "broken"], `at ${at}`).toContain(await code(() => text(file.slice(0, at))));
    }
    const zipped = gzipSync(file);
    expect(await code(() => readExport(pieces(zipped.subarray(0, zipped.length - 20), 4096)))).toBe("cut_short");
    const dented = Buffer.from(zipped);
    dented.fill(0xff, 200, 260);
    expect(["broken", "cut_short"]).toContain(await code(() => readExport(pieces(dented, 4096))));
  });

  it("runs no code hidden in a listing block", async () => {
    const file = [...fakeExport([house()])].join("").replace("return {{", "os.exit() return {{");
    expect(await code(() => text(file))).toBe("broken");
  });

  it("bounds nesting, auction houses and size", async () => {
    expect(await code(() => text(`AucScanData = { ["Version"] = 1.4, ["x"] = ${"{".repeat(100_000)}`))).toBe("too_deep");
    const crowd = Array.from({ length: EXPORT_LIMITS.houses + 1 }, (_, i) => `["k${i}"] = {},`).join("");
    expect(await code(() => text(`AucScanData = { ["Version"] = 1.4, ["scans"] = { ${crowd} } }`))).toBe("broken");
    expect(await code(() => readExport((async function* () { for (;;) yield new Uint8Array(8_000_000).fill(32); })()))).toBe("too_large");
  });

  it("stops a compressed bomb at the text limit", async () => {
    const block = Buffer.alloc(16 * 1024 * 1024, 32);
    const bomb = gzipSync(Buffer.concat([Buffer.from("AucScanData = {"), ...Array.from({ length: 17 }, () => block)]));
    expect(bomb.length).toBeLessThan(1_000_000);
    expect(await code(() => readExport(pieces(bomb, 65_536)))).toBe("too_large");
  });
});

describe("the made-up market", () => {
  it("looks like one", async () => {
    const { summary } = await scan([house({ listings: fakeMarket({ listings: 4000, items: 500, at: AT, seed: 3 }) })]);
    expect(summary.items).toBe(500);
    expect(summary.suffixNames).toHaveLength(6);
    expect(summary.itemNames).toHaveLength(500);
  });
});
