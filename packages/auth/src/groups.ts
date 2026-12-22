// The access rule (ADR-002): a person may use the site only while the verified
// `groups` claim from Authentik contains the configured group. Anything else,
// including a missing or malformed claim or an empty configured group, refuses.

export type GroupVerdict =
  | { ok: true }
  | { ok: false; reason: "group_not_configured" | "groups_missing" | "groups_malformed" | "not_in_group" };

export function checkGroups(claims: Record<string, unknown> | null | undefined, allowedGroup: string): GroupVerdict {
  if (typeof allowedGroup !== "string" || allowedGroup.trim() === "") {
    return { ok: false, reason: "group_not_configured" };
  }
  if (!claims || !Object.hasOwn(claims, "groups") || claims.groups === null || claims.groups === undefined) {
    return { ok: false, reason: "groups_missing" };
  }
  const groups = claims.groups;
  if (!Array.isArray(groups) || !groups.every((group) => typeof group === "string")) {
    return { ok: false, reason: "groups_malformed" };
  }
  // Exact, case-sensitive match: Authentik group names are unique as written.
  return groups.includes(allowedGroup) ? { ok: true } : { ok: false, reason: "not_in_group" };
}
