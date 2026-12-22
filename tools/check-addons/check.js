import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";

/** Parse a .toc file into its `## Key: value` fields and the files it loads. */
export function parseToc(text) {
  const fields = {};
  const files = [];
  for (const raw of text.replace(/^﻿/, "").split(/\r?\n/)) {
    const line = raw.trim();
    const field = /^##\s*([^:]+?)\s*:\s*(.*)$/.exec(line);
    if (field) {
      fields[field[1].toLowerCase()] = field[2].trim();
    } else if (line && !line.startsWith("#")) {
      // Load conditions such as [AllowLoadGameType mainline] are not part of the path.
      const file = line.replace(/\[AllowLoad[^\]]*\]/gi, "").trim();
      if (file) files.push(file.replaceAll("\\", "/"));
    }
  }
  return { fields, files };
}

/** The game loads <Folder>.toc, or <Folder>_<Client>.toc for one client. */
function isTocFor(folder, name) {
  if (!name.toLowerCase().endsWith(".toc")) return false;
  const base = name.slice(0, -4);
  return base === folder || base.startsWith(`${folder}_`) || base.startsWith(`${folder}-`);
}

/** Return the problems that would stop one addon folder from loading. */
export function checkAddon(root, folder) {
  const dir = join(root, folder);
  const tocs = readdirSync(dir).filter((name) => isTocFor(folder, name));
  if (tocs.length === 0) return [`${folder}: no ${folder}.toc`];

  const problems = [];
  for (const toc of tocs) {
    const { fields, files } = parseToc(readFileSync(join(dir, toc), "utf8"));
    if (!/^\d+(\s*,\s*\d+)*$/.test(fields.interface ?? "")) {
      problems.push(`${folder}/${toc}: "## Interface:" is missing or not a number`);
    }
    if (!fields.title) problems.push(`${folder}/${toc}: "## Title:" is missing`);
    for (const file of files) {
      // [Family], [Game] and [TextLocale] are filled in by the game.
      if (file.includes("[")) continue;
      if (!existsSync(join(dir, file))) {
        problems.push(`${folder}/${toc}: lists ${file}, which does not exist`);
      }
    }
  }
  return problems;
}

/** Check every folder under root. */
export function checkAll(root) {
  const folders = readdirSync(root).filter(
    (name) => !name.startsWith(".") && statSync(join(root, name)).isDirectory(),
  );
  return { folders, problems: folders.flatMap((folder) => checkAddon(root, folder)) };
}
