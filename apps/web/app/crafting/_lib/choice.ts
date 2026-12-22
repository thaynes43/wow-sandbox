import { PROFESSIONS, SKILL_MAX, type Profession } from "@wow/crafting/types";

// What someone looks at, kept in the URL so it can be shared or bookmarked:
//   p=tailoring     the profession
//   skill=210       the character's skill, when not 300
//   sort=percent    or name; margin is the default
//   own=1           materials are only made with this profession
//   page=2
//   m=us-normal-horde
// Anything malformed is dropped, never an error page.

export type Sort = "margin" | "percent" | "name";

export interface Choice {
  profession: Profession | null;
  skill: number;
  sort: Sort;
  ownOnly: boolean;
  page: number;
}

type Params = Record<string, string | string[] | undefined>;

export const professionSlug = (p: Profession): string => p.toLowerCase().replaceAll(" ", "-");

const whole = (value: string | string[] | undefined): number | null => (typeof value === "string" && /^\d{1,4}$/.test(value) ? Number(value) : null);

export function parseChoice(params: Params): Choice {
  return {
    profession: PROFESSIONS.find((p) => professionSlug(p) === params.p) ?? null,
    skill: Math.min(SKILL_MAX, Math.max(1, whole(params.skill) ?? SKILL_MAX)),
    sort: params.sort === "percent" || params.sort === "name" ? params.sort : "margin",
    ownOnly: params.own === "1",
    page: Math.max(1, whole(params.page) ?? 1),
  };
}

/** The query string for a choice, "" when it is all defaults. */
export function choiceQuery(choice: Choice, market: string | undefined): string {
  const parts: string[] = [];
  if (market) parts.push(`m=${encodeURIComponent(market)}`);
  if (choice.profession) parts.push(`p=${professionSlug(choice.profession)}`);
  if (choice.skill !== SKILL_MAX) parts.push(`skill=${choice.skill}`);
  if (choice.sort !== "margin") parts.push(`sort=${choice.sort}`);
  if (choice.ownOnly) parts.push("own=1");
  if (choice.page > 1) parts.push(`page=${choice.page}`);
  return parts.length > 0 ? `?${parts.join("&")}` : "";
}
