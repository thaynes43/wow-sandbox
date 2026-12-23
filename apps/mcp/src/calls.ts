import type { McpServer, RegisteredTool } from "@modelcontextprotocol/sdk/server/mcp.js";
import { safeParseAsync } from "@modelcontextprotocol/sdk/server/zod-compat.js";
import { CallToolRequestSchema, type CallToolResult } from "@modelcontextprotocol/sdk/types.js";
import { mcpLog } from "./log.js";
import { fail, type Problem } from "./tools/errors.js";

// Gives a reason (ADR-013) to the failures no tool sees: arguments its schema
// rejects, a tool that does not exist, and a tool that throws. The SDK answers
// those itself with the bare text of the error, which for a failed query is the
// query. So this answers tools/call in the SDK's place. It leaves out what no
// tool here uses: tasks and output schemas.

type Run = (...given: unknown[]) => CallToolResult | Promise<CallToolResult>;

const ISSUES_SHOWN = 5;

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
    return input.success ? await (tool.handler as Run)(input.data, extra) : fail(rejected(name, input.error));
  } catch (error) {
    mcpLog("tool_failed", { name, error: error instanceof Error ? error.name : "unknown" });
    return fail({ reason: "server_error", message: "The site could not answer because of a problem of its own. The arguments are fine: try again in a few minutes." });
  }
}

/** What the schema has against the arguments. */
function rejected(tool: string, error: unknown): Problem {
  const { issues } = error as { issues: { path: PropertyKey[]; message: string }[] };
  const shown = issues.slice(0, ISSUES_SHOWN).map(({ path, message }) => (path.length ? `${path.map(String).join(".")}: ${message}` : message));
  const more = issues.length - shown.length;
  return {
    reason: "invalid_input",
    message: `Invalid arguments for ${tool}. ${shown.join(". ")}.${more > 0 ? ` And ${more} more.` : ""}`,
    fields: [...new Set(issues.flatMap(({ path }) => (path.length ? [String(path[0])] : [])))],
  };
}
