import * as z from "zod";

// Arguments a tool does not have (ADR-013). The schema skips them, so a call
// with "minprice" would list everything while the agent believes it filtered.

/**
 * An argument that a client adds by itself. Codex asks its agent for `link_id`
 * when a person connected an app with several accounts. It is not known whether
 * it is taken out again before the call gets here, so it is let through, unused.
 */
const CLIENTS_OWN = new Set(["link_id"]);

/** Longer than any name here, and short enough to say back. */
const NAME_SHOWN = 64;

/** The part of a published schema that says which names there are. */
interface Names {
  properties?: Record<string, Names>;
  items?: Names;
}

export interface Issue {
  path: PropertyKey[];
  message: string;
}

/** What is wrong with the names in the arguments, also inside lists and objects. */
export function unknownNames(schema: z.ZodType, given: unknown): Issue[] {
  const issues: Issue[] = [];
  const look = (names: Names, value: unknown, path: PropertyKey[]): void => {
    if (Array.isArray(value)) {
      if (names.items) for (const [i, one] of value.entries()) look(names.items, one, [...path, i]);
    } else if (value !== null && typeof value === "object" && names.properties) {
      const known = Object.keys(names.properties);
      for (const [name, inner] of Object.entries(value)) {
        if (known.includes(name)) look(names.properties[name]!, inner, [...path, name]);
        else if (path.length > 0 || !CLIENTS_OWN.has(name)) issues.push({ path: [...path, name.slice(0, NAME_SHOWN)], message: noSuch(name, known) });
      }
    }
  };
  look(z.toJSONSchema(schema, { io: "input" }) as Names, given, []);
  return issues;
}

function noSuch(name: string, known: string[]): string {
  const meant = closest(name, known);
  if (meant) return `no such argument, did you mean ${meant}?`;
  return known.length > 0 ? `no such argument, only ${known.join(", ")}` : "no such argument, there are none";
}

/**
 * The name that was obviously meant: the same but for case and separators, or
 * else for one letter. Two letters would turn minPrice into maxPrice where a
 * tool has only that one.
 */
function closest(name: string, known: string[]): string | undefined {
  const letters = (text: string) => text.toLowerCase().replace(/[^a-z0-9]/g, "");
  const asked = letters(name);
  const same = known.find((k) => letters(k) === asked);
  const near = known.filter((k) => oneLetterOff(letters(k), asked));
  return same ?? (near.length === 1 ? near[0] : undefined);
}

function oneLetterOff(a: string, b: string): boolean {
  let i = 0;
  while (i < a.length && a[i] === b[i]) i++;
  const [restA, restB] = [a.slice(i), b.slice(i)];
  return restA.slice(1) === restB.slice(1) || restA === restB.slice(1) || restA.slice(1) === restB;
}
