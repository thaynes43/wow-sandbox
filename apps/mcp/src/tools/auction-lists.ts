import * as z from "zod";
import type { AuctionCategory, CategoryFilter } from "@wow/auctions";
import type { Problem } from "./errors.js";

// What auctions_browse and auctions_find_deals share: categories by name, ranges
// and pages. An agent reads answers, not a page with its filters on top, so
// anything that would quietly answer another question is refused (ADR-013).

const plain = (text: string) => text.toLowerCase().replace(/[^a-z]+/g, " ").trim().replace(/s\b/g, "");
const same = (a: string, b: string) => plain(a) === plain(b);

/** A category by its name, a subcategory's or both, or what is wrong with them. */
export function findCategory(categories: AuctionCategory[], category?: string, subcategory?: string): CategoryFilter | null | { error: Problem } {
  if (category === undefined && subcategory === undefined) return null;
  const none = category !== undefined && plain(category) === "none";
  if (none && subcategory === undefined) return "none";
  const fields = [...(category === undefined ? [] : ["category"]), ...(subcategory === undefined ? [] : ["subcategory"])];
  if (categories.length === 0) {
    return { error: { reason: "no_data", message: "No item categories are known yet. Leave category and subcategory out, or search by name.", fields } };
  }

  const parent = category === undefined ? undefined : categories.find((c) => same(c.name, category));
  if (parent && subcategory === undefined) return { classId: parent.classId, subclassId: null };

  // One name alone may be a subcategory's, in either argument. Two have to belong together.
  const wanted = (subcategory ?? category)!;
  const both = category !== undefined && subcategory !== undefined;
  const named = categories.flatMap((c) => c.subcategories.filter((s) => same(s.name, wanted)).map((s) => ({ in: c, ...s })));
  const hits = both ? named.filter((s) => s.in === parent) : named;
  if (hits.length === 1) return { classId: hits[0]!.in.classId, subclassId: hits[0]!.subclassId };
  if (hits.length > 1) {
    const list = hits.map((s) => `${s.in.name}: ${s.name}`).join("; ");
    return { error: { reason: "invalid_input", message: `"${wanted}" is in more than one category: ${list}. Give both category and subcategory.`, fields } };
  }

  const all = `Categories: ${categories.map((c) => (c.subcategories.length > 1 ? `${c.name} (${c.subcategories.map((s) => s.name).join(", ")})` : c.name)).join("; ")}; none (items whose category is unknown).`;
  if (!both) {
    if (subcategory !== undefined && categories.some((c) => same(c.name, subcategory))) {
      return { error: { reason: "invalid_input", message: `"${subcategory}" is a category, not a subcategory. Give it as category.`, fields } };
    }
    return { error: { reason: "not_found", message: `No ${fields[0]} "${wanted}" is listed. ${all}`, fields } };
  }

  const pairs = named.map((s) => `category "${s.in.name}" with subcategory "${s.name}"`).join(" or ");
  if (none) {
    return { error: { reason: "invalid_input", message: `category "none" is for items whose category is unknown, so it has no subcategories. Use ${pairs || "it alone"}.`, fields } };
  }
  if (!parent) {
    return { error: { reason: "not_found", message: `No category "${category}" is listed. ${pairs ? `Did you mean ${pairs}?` : all}`, fields: pairs ? ["category"] : fields } };
  }
  // Only categories with something listed are known, so this may be a real pair that is empty now.
  const has = parent.subcategories.map((s) => s.name).join(", ");
  const instead = pairs ? `Did you mean ${pairs}?` : has ? `It has: ${has}.` : "Leave subcategory out.";
  return { error: { reason: "not_found", message: `${parent.name} has no subcategory "${subcategory}" listed. ${instead}`, fields: pairs ? fields : ["subcategory"] } };
}

/** A range from high to low matches nothing, which would read as "nothing is listed". */
export function reversedRange(...ranges: [from: string, min: number | undefined, to: string, max: number | undefined][]): Problem | null {
  const reversed = ranges.filter(([, min, , max]) => min !== undefined && max !== undefined && min > max);
  if (reversed.length === 0) return null;
  return {
    reason: "invalid_input",
    message: `${reversed.map(([from, min, to, max]) => `${from} ${min} is above ${to} ${max}`).join(", and ")}, so nothing could match. Swap them, or leave one out.`,
    fields: reversed.flatMap(([from, , to]) => [from, to]),
  };
}

export const pageArg = (max: number) =>
  z
    .number()
    .int()
    .min(1)
    .max(max)
    .optional()
    .describe("Default 1. To read on, ask for the answer's nextPage until it is null. If dataAt changed on the way, the list did too: start again at page 1.");

export interface PageView {
  /** All of them, also those beyond the last page that can be asked for. */
  matches: number;
  page: number;
  /** Pages that can be asked for. */
  pages: number;
  /** Null on the last one. */
  nextPage: number | null;
  /** Only when the pages do not reach every match. */
  cutOff?: { matches: number; note: string };
}

/**
 * Where a page is in its list. The query answers a page past the end with the
 * last one, which is right for a link on the site; an agent would count those
 * items twice, so here it is refused.
 */
export function pageView(list: { asked: number | undefined; total: number; pages: number; limit: number; dataAt: Date }, max: { page: number; limit: number }): PageView | { error: Problem } {
  const page = list.asked ?? 1;
  if (page > list.pages) {
    const end = list.total === 0 ? "nothing matches" : `the matches (${list.total}) end on page ${list.pages}`;
    return { error: { reason: "past_last_page", message: `There is no page ${page} in the data of ${list.dataAt.toISOString()}: ${end}.`, fields: ["page"] } };
  }
  const pages = Math.min(list.pages, max.page);
  const beyond = list.total - pages * list.limit;
  const enough = Math.ceil(list.total / max.page);
  return {
    matches: list.total,
    page,
    pages,
    nextPage: page < pages ? page + 1 : null,
    ...(beyond > 0
      ? { cutOff: { matches: beyond, note: `Page ${pages} is the last one that can be asked for, which leaves out ${beyond} matches. Use ${enough <= max.limit ? `a limit of at least ${enough}, or ` : ""}narrower filters.` } }
      : {}),
  };
}
