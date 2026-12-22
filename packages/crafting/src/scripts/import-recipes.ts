import { readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import type { RecipeFile, RecipeSource, SourceId } from "../data/types.js";
import { VENDOR_GOODS } from "../data/vendor-goods.js";
import { readOrigins, readSkills } from "../import/att.js";
import { buildRecipes, formatRecipeFile } from "../import/build.js";
import { readGathering } from "../import/gathering.js";
import { DEFAULT_CACHE_DIR, fetchTables, findAttCommit, findBuild } from "@wow/game-data";
import { fetchAtt } from "../import/fetch.js";
import { GAME_TABLES, readGameTables } from "../import/game.js";
import { changeReport } from "../import/report.js";

// Rebuilds src/data/recipes.json for a game build and prints what changed.
//   pnpm --filter @wow/crafting import-recipes [--build 1.60.1.71542] [--att <commit>] [--cache <dir>] [--dry-run]
// Without --build and --att it takes the newest of each.

const { values } = parseArgs({
  options: { build: { type: "string" }, att: { type: "string" }, cache: { type: "string" }, "dry-run": { type: "boolean" } },
});
const dataDir = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "data");
const target = path.join(dataDir, "recipes.json");
const cacheDir = values.cache ?? DEFAULT_CACHE_DIR;

const build = await findBuild(values.build);
const att = await findAttCommit(values.att);
const game = readGameTables(await fetchTables(build.id, GAME_TABLES, cacheDir));
const attFiles = await fetchAtt(att.id, cacheDir);

const byItem = new Map<number, number[]>();
for (const r of game.recipes) for (const item of r.taughtBy) byItem.set(item, [...(byItem.get(item) ?? []), r.id]);
const origins = readOrigins(attFiles.files, new Set(game.recipes.map((r) => r.id)), byItem);

const sources: Record<SourceId, RecipeSource> = {
  game: {
    name: "World of Warcraft Forever client tables, read through wago.tools",
    url: "https://wago.tools/",
    build: build.id,
    dated: build.dated,
    license: "Facts from Blizzard's game client; wago.tools offers the exports to agents without further terms.",
  },
  att: {
    name: "AllTheThings",
    url: "https://github.com/ATTWoWAddon/AllTheThings",
    build: build.id,
    dated: att.dated,
    version: att.id,
    license: "MIT, see ALLTHETHINGS-LICENSE",
  },
  checked: {
    name: "Corrected by hand, see checked.ts",
    url: "https://github.com/thaynes43/wow-sandbox/blob/main/packages/crafting/src/data/checked.ts",
    build: build.id,
    dated: "2026-12-22",
    license: "Own work",
  },
};

const { file, refills, withoutRecord, toCheck } = buildRecipes(game, origins, readSkills(attFiles.skills), attFiles.items, sources, (materials, qualityOf) =>
  readGathering(attFiles.files, materials, qualityOf),
);
const before = await readFile(target, "utf8").then(
  (text) => JSON.parse(text) as RecipeFile,
  () => null,
);
console.log(changeReport(before, file));
console.log(`\nLeft out: ${game.leftovers} Season of Discovery recipes, ${withoutRecord.length} whose items have no record and that nobody can learn yet, and ${refills.length} that use up what they make.`);

const known = new Set(before?.recipes.map((r) => r.id));
const fresh = toCheck.filter((r) => before && !known.has(r.id));
if (fresh.length > 0) console.log(`\nCheck these trainer skills by hand (checked.ts):\n${fresh.map((r) => `- ${r.name} (${r.id}): ${r.skill}`).join("\n")}`);
const repriced = VENDOR_GOODS.filter((v) => v.fixed !== true && game.basePrices.get(v.itemId) !== v.copper);
if (repriced.length > 0) console.log(`\nVendor prices that differ from the game's tables (vendor-goods.ts):\n${repriced.map((v) => `- ${v.name} (${v.itemId}): ${v.copper}, tables say ${game.basePrices.get(v.itemId)}`).join("\n")}`);

if (values["dry-run"]) console.log("\nDry run: nothing written.");
else {
  await writeFile(target, formatRecipeFile(file));
  await writeFile(path.join(dataDir, "ALLTHETHINGS-LICENSE"), attFiles.license);
}
