import { writeFile } from "node:fs/promises";
import { parseArgs } from "node:util";
import { readReference, REFERENCE_DIR } from "@wow/db/reference";
import { ATT_ITEM_FILE, readAttItems } from "../att-items.js";
import { DEFAULT_CACHE_DIR, fetchAttFile, fetchTables, findAttCommit, findBuild } from "../fetch.js";
import { formatFiles, ITEMS_TABLE, readItems } from "../files.js";
import { buildGameItems, ITEM_TABLES } from "../items.js";
import { itemReport } from "../report.js";

// Rebuilds the item lists in packages/db/reference for a game build and prints
// what changed. The migrate role loads them after the next release.
//   pnpm --filter @wow/game-data import-items [--build 1.60.1.71542] [--att <commit>] [--cache <dir>] [--dry-run]
// Without --build and --att it takes the newest of each.

const { values } = parseArgs({
  options: { build: { type: "string" }, att: { type: "string" }, cache: { type: "string" }, "dry-run": { type: "boolean" } },
});
const cacheDir = values.cache ?? DEFAULT_CACHE_DIR;

const build = await findBuild(values.build);
const att = await findAttCommit(values.att);
const built = buildGameItems(await fetchTables(build.id, ITEM_TABLES, cacheDir), readAttItems(await fetchAttFile(att.id, ATT_ITEM_FILE, cacheDir)));

const before = await readReference(ITEMS_TABLE).then(readItems, () => null);
console.log(`Game build ${build.id} (${build.dated}), AllTheThings ${att.id.slice(0, 8)} (${att.dated})\n`);
console.log(itemReport(before, built));

if (values["dry-run"]) console.log("\nDry run: nothing written.");
else {
  for (const [table, text] of Object.entries(formatFiles(built, { build, att }))) await writeFile(new URL(`${table}.tsv`, REFERENCE_DIR), text);
  await writeFile(new URL("ALLTHETHINGS-LICENSE", REFERENCE_DIR), await fetchAttFile(att.id, "LICENSE", cacheDir));
}
