import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";

// Why a call failed, as one short list for every tool (ADR-013). A reason says
// what the caller can do next, not which tool or table was involved: `fields`
// names the arguments it is about. Nothing found is not an error: a search
// without matches succeeds with an empty list.

export const ERROR_REASONS = {
  invalid_input: "Arguments are unknown, malformed, out of range, ambiguous or contradict each other. Correct `fields` and call again.",
  not_found: "`fields` names something that is not here. Find a valid value, with `useTool` when it is given.",
  missing_input: "`fields` was neither given nor saved. Ask the user, then call again with it.",
  no_data: "The arguments are fine, but there is no data yet to answer them from. Change `fields`, or try later.",
  past_last_page: "The list ended before this page. Stop: there is nothing more to read.",
  outdated: "What `fields` came from has changed since. Call `useTool` again first.",
  limit_reached: "Something is full or used up. Make room or wait; the message says which.",
  not_allowed: "This connection may not do that. Only the user can change it, so calling again does not help.",
  server_error: "The site failed, not the call. Try again later with the same arguments.",
  unspecified: "None of the others. Read the message.",
} as const;
export type ErrorReason = keyof typeof ERROR_REASONS;

/** Why a call cannot be answered. */
export interface Problem {
  reason: ErrorReason;
  /** For people and agents: what is wrong and what to do about it. */
  message: string;
  /** The arguments this is about. One inside a list is `items.quantity`. */
  fields?: readonly string[];
  /** Another tool of this server that helps. */
  useTool?: string;
}

/**
 * A failed call. Clients differ in what they show an agent: Claude Code only the
 * text, Codex only the structured content. So each has the message and the
 * reason. Text alone still works and gives the reason `unspecified`.
 */
export function fail(problem: string | Problem): CallToolResult {
  const { reason, message, fields, useTool }: Problem = typeof problem === "string" ? { reason: "unspecified", message: problem } : problem;
  const structuredContent = { error: { reason, message, ...(fields?.length ? { fields } : {}), ...(useTool ? { useTool } : {}) } };
  return {
    isError: true,
    content: [
      { type: "text", text: message },
      { type: "text", text: JSON.stringify(structuredContent) },
    ],
    structuredContent,
  };
}
