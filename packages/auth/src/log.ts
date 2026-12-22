// Structured auth event lines, `[auth] <event> {json}`. Never token material,
// names or addresses: only reasons, actions and ids.
export function authLog(event: string, data?: Record<string, unknown>): void {
  const line = `${new Date().toISOString()} [auth] ${event}`;
  if (data && Object.keys(data).length > 0) console.log(line, JSON.stringify(data));
  else console.log(line);
}
