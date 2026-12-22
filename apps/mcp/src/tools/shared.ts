import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";
import { formatMoney } from "@wow/auctions";

// Small helpers every tool family uses.

export const READ_ONLY = { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false } as const;

export function ok(body: unknown): CallToolResult {
  return { content: [{ type: "text", text: JSON.stringify(body) }] };
}

export function fail(message: string): CallToolResult {
  return { isError: true, content: [{ type: "text", text: message }] };
}

export function hoursSince(date: Date | null): number | null {
  return date ? Math.round(((Date.now() - date.getTime()) / 3_600_000) * 10) / 10 : null;
}

export function money(copper: number | null): { copper: number; text: string } | null {
  return copper === null ? null : { copper, text: formatMoney(copper) };
}
