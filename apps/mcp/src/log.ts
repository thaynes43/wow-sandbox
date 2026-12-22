// `[mcp] <event> {json}` lines: tool names, sizes and reasons; never tokens.
export function mcpLog(event: string, data?: Record<string, unknown>): void {
  const line = `${new Date().toISOString()} [mcp] ${event}`;
  if (data && Object.keys(data).length > 0) console.log(line, JSON.stringify(data));
  else console.log(line);
}
