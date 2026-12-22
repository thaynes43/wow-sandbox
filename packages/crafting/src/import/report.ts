import { PROFESSIONS, type RecipeFile, type RecipeRow } from "../data/types.js";

// What an import changed, as Markdown for the pull request.

export interface Changes {
  added: RecipeRow[];
  removed: RecipeRow[];
  changed: { recipe: RecipeRow; fields: string[] }[];
}

const FIELDS = ["name", "profession", "spec", "makes", "count", "range", "materials", "skill", "skillUnsure", "tools", "place", "cooldown", "cooldownGroup", "taughtBy", "learned"] as const;

export function compareRecipes(before: RecipeFile | null, after: RecipeFile): Changes {
  const old = new Map(before?.recipes.map((r) => [r.id, r]));
  const now = new Set(after.recipes.map((r) => r.id));
  const changed: Changes["changed"] = [];
  for (const recipe of after.recipes) {
    const was = old.get(recipe.id);
    if (!was) continue;
    const fields = FIELDS.filter((f) => JSON.stringify(was[f]) !== JSON.stringify(recipe[f]));
    if (fields.length > 0) changed.push({ recipe, fields: fields.map((f) => describe(f, was, recipe, before!, after)) });
  }
  return {
    added: after.recipes.filter((r) => !old.has(r.id)),
    removed: before?.recipes.filter((r) => !now.has(r.id)) ?? [],
    changed,
  };
}

function describe(field: (typeof FIELDS)[number], was: RecipeRow, is: RecipeRow, before: RecipeFile, after: RecipeFile): string {
  const show = (row: RecipeRow, file: RecipeFile) => {
    if (field === "materials") return row.materials.map(([id, n]) => `${n} ${file.items.find((i) => i.id === id)?.name ?? id}`).join(", ");
    const value = row[field];
    return value === undefined || value === null ? "none" : Array.isArray(value) ? value.join(", ") || "none" : String(value);
  };
  return `${field}: ${show(was, before)} -> ${show(is, after)}`;
}

export function coverage(file: RecipeFile): string {
  const head = "| Profession | Recipes | Known how to learn | Skill known | Make an item | Enchants |\n| --- | --- | --- | --- | --- | --- |";
  const row = (name: string, list: RecipeRow[]) => {
    const known = list.filter((r) => r.learned.length > 0);
    return `| ${name} | ${list.length} | ${known.length} | ${known.filter((r) => r.skill !== null && !r.skillUnsure).length} | ${known.filter((r) => r.makes !== null).length} | ${known.filter((r) => r.makes === null).length} |`;
  };
  return [head, ...PROFESSIONS.map((p) => row(p, file.recipes.filter((r) => r.profession === p))), row("**All**", file.recipes)].join("\n");
}

const LISTED = 200;
const list = (title: string, lines: string[]) =>
  lines.length === 0 ? "" : `\n### ${title}: ${lines.length}\n${lines.slice(0, LISTED).map((l) => `- ${l}`).join("\n")}${lines.length > LISTED ? `\n- and ${lines.length - LISTED} more` : ""}\n`;

/** Ways to gather a material that came, went or changed (ADR-009), one line each. */
export function gatheringChanges(before: RecipeFile | null, after: RecipeFile): string[] {
  const read = (file: RecipeFile | null) =>
    new Map((file?.gathering ?? []).map(({ id, by, ...way }) => [`${file!.items.find((i) => i.id === id)?.name ?? id} (${id}), ${by}`, Object.entries(way).map(([k, v]) => `${k} ${v}`).join(", ") || "plain"]));
  const [was, is] = [read(before), read(after)];
  return [...new Set([...was.keys(), ...is.keys()])].filter((k) => was.get(k) !== is.get(k)).map((k) => `${k}: ${was.get(k) ?? "none"} -> ${is.get(k) ?? "none"}`);
}

export function changeReport(before: RecipeFile | null, after: RecipeFile): string {
  const { added, removed, changed } = compareRecipes(before, after);
  const from = before ? `${before.sources.game.build} (AllTheThings ${before.sources.att.version?.slice(0, 8)})` : "nothing";
  const to = `${after.sources.game.build} (AllTheThings ${after.sources.att.version?.slice(0, 8)})`;
  const label = (r: RecipeRow) => `${r.name} (${r.profession}, ${r.id})`;
  return [
    `## Recipes: ${from} to ${to}`,
    added.length + removed.length + changed.length === 0 ? "No recipe changed." : "",
    before ? list("New", added.map(label)) : `${added.length} recipes, all new.`,
    list("Gone", removed.map(label)),
    list("Changed", changed.map(({ recipe, fields }) => `${label(recipe)}: ${fields.join("; ")}`)),
    before ? list("Where materials come from", gatheringChanges(before, after)) : `${after.gathering.length} ways to gather a material.`,
    coverage(after),
  ]
    .filter(Boolean)
    .join("\n");
}
