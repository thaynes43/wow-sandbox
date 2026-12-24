import type { GameEnchants } from "./enchants.js";
import type { Disagreement, GameItem, GameItems } from "./items.js";

// What an item import changed, as Markdown for the pull request.

const LISTED = 200;
const list = (title: string, lines: string[]) =>
  lines.length === 0 ? [] : [`\n### ${title}: ${lines.length}`, ...lines.slice(0, LISTED).map((l) => `- ${l}`), ...(lines.length > LISTED ? [`- and ${lines.length - LISTED} more`] : [])];

const FIELDS = ["name", "quality", "classId", "subclassId", "slot", "itemLevel", "requiredLevel", "namedBy"] as const;
const label = (i: GameItem) => `${i.name ?? "unnamed"} (${i.id})`;

export interface ItemChanges {
  added: GameItem[];
  removed: GameItem[];
  changed: { item: GameItem; fields: string[] }[];
}

export function compareItems(before: readonly GameItem[], after: readonly GameItem[]): ItemChanges {
  const old = new Map(before.map((i) => [i.id, i]));
  const now = new Set(after.map((i) => i.id));
  const changed: ItemChanges["changed"] = [];
  for (const item of after) {
    const was = old.get(item.id);
    if (!was) continue;
    const fields = FIELDS.filter((f) => was[f] !== item[f]).map((f) => `${f}: ${was[f] ?? "none"} -> ${item[f] ?? "none"}`);
    if (fields.length > 0) changed.push({ item, fields });
  }
  return { added: after.filter((i) => !old.has(i.id)), removed: before.filter((i) => !now.has(i.id)), changed };
}

/** `before` is null for the first import. */
export function itemReport(before: readonly GameItem[] | null, { items, categories, suffixes, disagreements }: GameItems): string {
  const by = (source: GameItem["namedBy"]) => items.filter((i) => i.namedBy === source).length;
  const lines = [
    "## Items",
    `| Items | Named by the game | Named by AllTheThings | Only a category | Categories | Suffixes |`,
    `| --- | --- | --- | --- | --- | --- |`,
    `| ${items.length} | ${by("game")} | ${by("allthethings")} | ${by(null)} | ${categories.length} | ${suffixes.length} |`,
  ];
  if (before) {
    const { added, removed, changed } = compareItems(before, items);
    if (added.length + removed.length + changed.length === 0) lines.push("\nNo item changed.");
    lines.push(...list("New", added.map(label)), ...list("Gone", removed.map(label)), ...list("Changed", changed.map(({ item, fields }) => `${label(item)}: ${fields.join("; ")}`)));
  }
  lines.push(...disagreementLines(disagreements));
  return lines.join("\n");
}

export function enchantReport({ enchants, unreadable }: GameEnchants): string {
  return [`\n## Enchants\n${enchants.length} named.`, ...list("Left out, because a number in the name is missing", unreadable.map((e) => `${e.name} (${e.id})`))].join("\n");
}

function disagreementLines(all: Disagreement[]): string[] {
  if (all.length === 0) return [];
  const show = (d: Disagreement) => `${d.name} (${d.id}): ${d.game}, AllTheThings says ${d.att}`;
  const of = (what: Disagreement["what"]) => all.filter((d) => d.what === what);
  return [
    `\n### Where AllTheThings disagrees with the game's tables, which win`,
    `Names ${of("name").length}, qualities ${of("quality").length}, item levels ${of("item level").length}, required levels ${of("required level").length}, categories or slots ${of("category or slot").length}.`,
    ...list("Names", of("name").map(show)),
    ...list("Qualities", of("quality").map(show)),
    ...list("Categories or slots", of("category or slot").map(show)),
  ];
}
