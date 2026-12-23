// Run by CI: `node --test tools/no-game-data.test.js`. Everything here is made up.

import assert from "node:assert/strict";
import { test } from "node:test";
import { gzipSync } from "node:zlib";
import { problem } from "./no-game-data.js";

const text = (s) => Buffer.from(s);
/** The first bytes of a zip file. */
const zip = Buffer.from("504b030414000000", "hex");

test("game data is refused whatever it is called", () => {
  const tar = Buffer.alloc(512);
  tar.write("ustar", 257);
  for (const [path, bytes] of [
    ["WTF/Account/x/notes.txt", text("x")],
    ["docs/Auc-ScanData.lua", text("x")],
    ["docs/scan-2026.zip", text("x")],
    ["docs/scan.bin", zip],
    ["docs/scan.dat", gzipSync("made up")],
    ["docs/scan.backup", tar],
    ["docs/scan.lua", text("x = 1\n")],
    ["docs/scan.txt", text('\nAucScanData = {\n["Version"] = 1.4,\n}\n')],
    ["addons/Thing/saved.lua", text('\nThingDB = {\n["Someone"] = true,\n}\n')],
    ["notes", text('\r\nThingVersion = 2\r\nThingDB = {\r\n["Someone"] = true,\r\n}\r\n')],
  ]) {
    assert.notEqual(problem(path, bytes), null, path);
  }
});

test("the repo's own kinds of file pass", () => {
  for (const [path, bytes] of [
    ["addons/Thing/Thing.lua", text('local names = {\n  ["a"] = 1,\n}\nThingDB = ThingDB or {}\n')],
    ["packages/x/src/fake.ts", text('const head = `AucScanData = {\\n["Version"] = 1.4,`;\n')],
    ["packages/x/src/reader.test.ts", text('const file = `\nThingDB = {\n["name"] = "x",\n}`;\n')],
    ["apps/web/public/icon.png", Buffer.from("89504e470d0a1a0a", "hex")],
    ["README.md", text("Upload `Auc-ScanData.lua`.\n")],
  ]) {
    assert.equal(problem(path, bytes), null, path);
  }
});
