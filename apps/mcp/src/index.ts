import { createDatabase, swallowShutdownErrors } from "@wow/db";
import { mcpResourceUrl } from "@wow/site";
import { buildApp } from "./app.js";
import { mcpLog } from "./log.js";

// The `mcp` image role. Reads DATABASE_URL and SITE_URL; listens on PORT
// (default 8081). Fails fast if either variable is missing.

const databaseUrl = process.env.DATABASE_URL;
if (!databaseUrl) {
  console.error("DATABASE_URL is not set");
  process.exit(1);
}
const resource = mcpResourceUrl();
const port = Number(process.env.PORT ?? 8081);

const { db, pool } = createDatabase(databaseUrl);
swallowShutdownErrors(pool, { label: "mcp-db" });

const server = buildApp(db).listen(port, () => {
  mcpLog("listening", { port, resource });
});

function shutdown(): void {
  server.close(() => {
    void pool.end().finally(() => process.exit(0));
  });
  setTimeout(() => process.exit(0), 10_000).unref();
}
process.on("SIGTERM", shutdown);
process.on("SIGINT", shutdown);
