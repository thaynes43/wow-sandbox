import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { ATT_FILES, ATT_SKILL_FILE } from "./att.js";
import { parseCsv } from "./csv.js";
import { GAME_TABLES, type GameTables } from "./game.js";

// Downloads. wago.tools asks agents to use its API and CSV exports and to reuse
// a download instead of repeating it (https://wago.tools/llms.txt), so files
// are cached by version and fetched one at a time with a pause.

const WAGO = "https://wago.tools";
const PRODUCT = "wowf";
const ATT_REPO = "ATTWoWAddon/AllTheThings";
const PAUSE_MS = 5_000;

async function get(url: string): Promise<string> {
  const response = await fetch(url, { headers: { "user-agent": "wow-crafting-import" } });
  if (!response.ok) throw new Error(`${url} answered ${response.status}`);
  return response.text();
}

async function cached(file: string, url: string): Promise<string> {
  try {
    return await readFile(file, "utf8");
  } catch {
    console.error(`fetching ${url}`);
    const text = await get(url);
    await mkdir(path.dirname(file), { recursive: true });
    await writeFile(file, text);
    await sleep(PAUSE_MS);
    return text;
  }
}

export interface Version {
  id: string;
  /** YYYY-MM-DD. */
  dated: string;
}

/** The named Forever build, or the newest. */
export async function findBuild(wanted?: string): Promise<Version> {
  const builds = (JSON.parse(await get(`${WAGO}/api/builds`)) as Record<string, { version: string; created_at: string; is_bgdl: boolean }[]>)[PRODUCT] ?? [];
  const build = wanted ? builds.find((b) => b.version === wanted) : builds.find((b) => !b.is_bgdl);
  if (!build) throw new Error(wanted ? `wago.tools has no Forever build ${wanted}` : "wago.tools lists no Forever build");
  return { id: build.version, dated: build.created_at.slice(0, 10) };
}

export async function fetchGameTables(build: string, cacheDir: string): Promise<GameTables> {
  const out = {} as GameTables;
  for (const table of GAME_TABLES) {
    const text = await cached(path.join(cacheDir, build, `${table}.csv`), `${WAGO}/db2/${table}/csv?version=${encodeURIComponent(build)}`);
    out[table] = parseCsv(text);
    if (out[table].length === 0) throw new Error(`${table} is empty for build ${build}`);
  }
  return out;
}

/** The named AllTheThings commit, or the newest. */
export async function findAttCommit(wanted = "HEAD"): Promise<Version> {
  const commit = JSON.parse(await get(`https://api.github.com/repos/${ATT_REPO}/commits/${encodeURIComponent(wanted)}`)) as { sha: string; commit: { committer: { date: string } } };
  return { id: commit.sha, dated: commit.commit.committer.date.slice(0, 10) };
}

export async function fetchAtt(sha: string, cacheDir: string): Promise<{ files: string[]; skills: string; license: string }> {
  const file = (name: string) =>
    cached(path.join(cacheDir, sha, path.basename(name)), `https://raw.githubusercontent.com/${ATT_REPO}/${sha}/${name.split("/").map(encodeURIComponent).join("/")}`);
  const files: string[] = [];
  for (const name of ATT_FILES) files.push(await file(`db/Camelot/Categories/${name}.lua`));
  return { files, skills: await file(ATT_SKILL_FILE), license: await file("LICENSE") };
}
