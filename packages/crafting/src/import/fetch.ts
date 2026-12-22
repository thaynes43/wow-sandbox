import { ATT_ITEM_FILE, fetchAttFile, readAttItems, type AttItem } from "@wow/game-data";
import { ATT_FILES, ATT_SKILL_FILE } from "./att.js";

// The AllTheThings files the recipe import reads. The game's tables come
// through @wow/game-data, which also says how downloads are paced and cached.

export async function fetchAtt(sha: string, cacheDir: string): Promise<{ files: string[]; skills: string; items: Map<number, AttItem>; license: string }> {
  const file = (name: string) => fetchAttFile(sha, name, cacheDir);
  const files: string[] = [];
  for (const name of ATT_FILES) files.push(await file(`db/Camelot/Categories/${name}.lua`));
  return { files, skills: await file(ATT_SKILL_FILE), items: readAttItems(await file(ATT_ITEM_FILE)), license: await file("LICENSE") };
}
