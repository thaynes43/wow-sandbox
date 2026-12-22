import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, beforeEach, test } from "node:test";
import { checkAll, parseToc } from "./check.js";

let root;
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "check-addons-"));
});
afterEach(() => {
  rmSync(root, { recursive: true, force: true });
});

function write(path, text = "") {
  const full = join(root, path);
  mkdirSync(dirname(full), { recursive: true });
  writeFileSync(full, text);
}

const HEADER = "## Interface: 16001\n## Title: Demo\n";

test("a complete addon has no problems", () => {
  write("Demo/Demo.toc", `﻿${HEADER}# a comment\r\nDemo.lua\r\nlibs\\Lib.lua\r\n`);
  write("Demo/Demo.lua");
  write("Demo/libs/Lib.lua");
  assert.deepEqual(checkAll(root), { folders: ["Demo"], problems: [] });
});

test("a folder without a matching .toc fails", () => {
  write("Demo/Other.toc", HEADER);
  assert.deepEqual(checkAll(root).problems, ["Demo: no Demo.toc"]);
});

test("a client-specific .toc counts", () => {
  write("Demo/Demo_Forever.toc", HEADER);
  assert.deepEqual(checkAll(root).problems, []);
});

test("missing fields and files are each reported", () => {
  write("Demo/Demo.toc", "## Interface: soon\nGone.lua\n");
  assert.deepEqual(checkAll(root).problems, [
    'Demo/Demo.toc: "## Interface:" is missing or not a number',
    'Demo/Demo.toc: "## Title:" is missing',
    "Demo/Demo.toc: lists Gone.lua, which does not exist",
  ]);
});

test("several interface numbers are allowed", () => {
  write("Demo/Demo.toc", "## Interface: 16001, 110207\n## Title: Demo\n");
  assert.deepEqual(checkAll(root).problems, []);
});

test("load conditions and game variables are not treated as file names", () => {
  assert.deepEqual(parseToc("Core.lua [AllowLoadGameType mainline]\n").files, ["Core.lua"]);
  write("Demo/Demo.toc", `${HEADER}Locale\\[TextLocale].lua\n`);
  assert.deepEqual(checkAll(root).problems, []);
});

test("files beside the addon folders are ignored", () => {
  write("README.md");
  assert.deepEqual(checkAll(root), { folders: [], problems: [] });
});
