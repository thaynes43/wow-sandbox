import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";
import { formatMoney, type NamedBy } from "@wow/auctions";
import { siteUrl } from "@wow/site";
import type { Problem } from "./errors.js";

export { fail } from "./errors.js";

// Small helpers every tool family uses.

export const READ_ONLY = { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false } as const;

export function ok(body: unknown): CallToolResult {
  return { content: [{ type: "text", text: JSON.stringify(body) }] };
}

/** What a connection without the `personal` scope is told when a tool would change the person's own data. `page` is where they can do it themselves. */
export const noPersonalScope = (page: string | null, what = "your watchlist or professions"): Problem => ({
  reason: "not_allowed",
  message: `This connection may not change ${what}. ${page === null ? "To allow it," : `Do it at ${siteUrl()}${page}, or`} disconnect this site in your agent, connect it again and allow it on the consent screen.`,
});

export const NOT_SIGNED_IN: Problem = { reason: "not_allowed", message: "Not signed in." };

const NAME_SOURCES: Record<NamedBy, string> = {
  upload: "uploaded scans",
  blizzard: "Blizzard",
  game: "the game's own data files",
  allthethings: "AllTheThings, an addon's item list",
};

/** Where an item's name is from (ADR-011), or null when nobody can name it. */
export const nameSource = (namedBy: NamedBy | null): string | null => (namedBy ? NAME_SOURCES[namedBy] : null);

/** An item as the tools name it. */
export const itemRef = (item: { id: number; name: string; nameKnown: boolean; namedBy: NamedBy | null; quality: number | null }) => ({
  id: item.id,
  name: item.name,
  nameKnown: item.nameKnown,
  nameSource: nameSource(item.namedBy),
  quality: item.quality,
});

export function hoursSince(date: Date | null): number | null {
  return date ? Math.round(((Date.now() - date.getTime()) / 3_600_000) * 10) / 10 : null;
}

export function money(copper: number | null): { copper: number; text: string } | null {
  return copper === null ? null : { copper, text: formatMoney(copper) };
}
