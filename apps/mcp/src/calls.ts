import type { McpServer, RegisteredTool } from "@modelcontextprotocol/sdk/server/mcp.js";
import { safeParseAsync } from "@modelcontextprotocol/sdk/server/zod-compat.js";
import { CallToolRequestSchema, type CallToolResult } from "@modelcontextprotocol/sdk/types.js";
import type * as z from "zod";
import { unknownNames, type Issue } from "./argument-names.js";
import { mcpLog } from "./log.js";
import { fail, type Problem } from "./tools/errors.js";

// Gives a reason (ADR-013) to the failures no tool sees: arguments its schema
// rejects or does not know, a tool that does not exist, and a tool that throws.
// The SDK skips unknown arguments and answers the others itself with the bare
// text of the error, which for a failed query is the query. So this answers
// tools/call in the SDK's place. It leaves out what no tool here uses: tasks
// and output schemas.

type Run = (...given: unknown[]) => CallToolResult | Promise<CallToolResult>;

const ISSUES_SHOWN = 5;
const FIELDS_SHOWN = 20;

/** Call it before any tool is registered. */
export function explainFailures(server: McpServer): void {
  const tools = new Map<string, RegisteredTool>();
  const register = server.registerTool.bind(server) as (...args: unknown[]) => RegisteredTool;
  server.registerTool = ((...args: unknown[]) => {
    const tool = register(...args);
    tools.set(args[0] as string, tool);
    // The SDK sets its own handler with the first tool. This one replaces it.
    server.server.setRequestHandler(CallToolRequestSchema, ({ params }, extra) => call(tools.get(params.name), params.name, params.arguments, extra));
    return tool;
  }) as typeof server.registerTool;
}

async function call(tool: RegisteredTool | undefined, name: string, given: unknown, extra: unknown): Promise<CallToolResult> {
  if (!tool?.enabled) return fail({ reason: "not_found", message: `There is no tool "${name.slice(0, 64)}" here. List the tools again.` });
  try {
    if (!tool.inputSchema) return await (tool.handler as Run)(extra);
    const input = await safeParseAsync(tool.inputSchema, given ?? {});
    if (!input.success) return fail(rejected(name, (input.error as { issues: Issue[] }).issues));
    const unknown = unknownNames(tool.inputSchema as z.ZodType, given ?? {});
    if (unknown.length > 0) {
      // Logged, because a client may start to add an argument of its own.
      mcpLog("tool_refused", { name, reason: "unknown_argument", arguments: unknown.slice(0, ISSUES_SHOWN).map(({ path }) => fieldOf(path)) });
      return fail(rejected(name, unknown));
    }
    return await (tool.handler as Run)(input.data, extra);
  } catch (error) {
    mcpLog("tool_failed", { name, error: error instanceof Error ? error.name : "unknown" });
    return fail({ reason: "server_error", message: "The site could not answer because of a problem of its own. The arguments are fine: try again in a few minutes." });
  }
}

/** An argument by name, and one inside a list as `items.quantity`: positions are only in the message. */
const fieldOf = (path: PropertyKey[]) => path.filter((p) => typeof p === "string").join(".");

function rejected(tool: string, issues: Issue[]): Problem {
  const shown = issues.slice(0, ISSUES_SHOWN).map(({ path, message }) => `${path.length > 0 ? `${path.map(String).join(".")}: ` : ""}${message}${/[.?!]$/.test(message) ? "" : "."}`);
  const more = issues.length - shown.length;
  return {
    reason: "invalid_input",
    message: `Invalid arguments for ${tool}. ${shown.join(" ")}${more > 0 ? ` And ${more} more.` : ""}`,
    fields: [...new Set(issues.map(({ path }) => fieldOf(path)).filter(Boolean))].slice(0, FIELDS_SHOWN),
  };
}
