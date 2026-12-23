// Refuses committed files that look like game data, which can hold character
// names (ADR-008). Run by CI: `node tools/no-game-data.js`. A file is judged by
// what is in it as well as by its name, since a copy can be called anything.

import { execFileSync } from "node:child_process";
import { lstatSync, readFileSync } from "node:fs";
import { pathToFileURL } from "node:url";

const GAME_PATH = /(^|\/)(WTF|SavedVariables)\/|(^|\/)Auc-ScanData/i;
const ARCHIVE_NAME = /\.(zip|gz|tgz|bz2|xz|zst|lz4|7z|rar|tar)$/i;
/** The first bytes of zip, gzip, bzip2, xz, zstd, lz4, 7z and rar, in hex. */
const ARCHIVE_START = /^(504b0304|1f8b|425a68|fd377a585a00|28b52ffd|04224d18|377abcaf271c|526172211a07)/;
/**
 * A file the game saved opens with `Name = {` and a quoted key, perhaps after
 * single values. Only the opening counts: tests quote such text further down.
 */
const SAVED_VARIABLES = /^﻿?\s*(?:[A-Za-z_]\w* = (?:nil|true|false|-?[\d.]+|"[^"\n]*")\r?\n)*[A-Za-z_]\w* = \{\s*\["/;
/** The scan file of ADR-008, wherever in a file it starts. */
const SCAN = /^AucScanData\s*=\s*\{/m;

/** What is wrong with a committed file, or null. */
export function problem(path, bytes) {
  if (GAME_PATH.test(path)) return "a game data path";
  if (ARCHIVE_NAME.test(path) || ARCHIVE_START.test(bytes.subarray(0, 6).toString("hex")) || bytes.subarray(257, 262).toString() === "ustar") {
    return "an archive";
  }
  // The only Lua this repo writes is its addons.
  if (/\.lua$/i.test(path) && !path.startsWith("addons/")) return "a Lua file outside addons/";
  const text = bytes.toString("utf8");
  if (SAVED_VARIABLES.test(text) || SCAN.test(text)) return "what the game saves";
  return null;
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  const paths = execFileSync("git", ["ls-files", "-z"], { encoding: "utf8" }).split("\0").filter(Boolean);
  const found = paths.flatMap((path) => {
    if (!lstatSync(path).isFile()) return [];
    const why = problem(path, readFileSync(path));
    return why ? [`${path}: ${why}`] : [];
  });
  if (found.length > 0) {
    console.log(found.join("\n"));
    console.log("::error::Game data can contain character names. Remove the files above.");
    process.exit(1);
  }
  console.log(`${paths.length} files, no game data.`);
}
