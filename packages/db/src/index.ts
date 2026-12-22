import { drizzle, type NodePgDatabase } from "drizzle-orm/node-postgres";
import pg from "pg";
import * as schema from "./schema/index.js";
import { swallowShutdownErrors } from "./pool-errors.js";

// Site-wide database access. This package owns the connection, the migration
// runner and the identity and OAuth tables. Each tool section (auctions today)
// defines its own tables in its own package and Postgres schema.

export type Database = NodePgDatabase<typeof schema>;

let database: Database | undefined;

function connect(): Database {
  if (database) return database;
  const url = process.env.DATABASE_URL;
  if (!url) throw new Error("DATABASE_URL is not set");
  const pool = new pg.Pool({ connectionString: url, max: 10 });
  swallowShutdownErrors(pool, { label: "db" });
  database = drizzle(pool, { schema });
  return database;
}

// Lazy client: importing this never opens a connection (so `next build` and
// tests stay connection-free). DATABASE_URL is read on first use.
export const db: Database = new Proxy({} as Database, {
  get(_target, property, receiver) {
    return Reflect.get(connect(), property, receiver) as unknown;
  },
});

// A client over an explicit connection string with its own pool. Callers own
// `pool.end()`.
export function createDatabase(connectionString: string): { db: Database; pool: pg.Pool } {
  const pool = new pg.Pool({ connectionString, max: 10 });
  return { db: drizzle(pool, { schema }), pool };
}

export { schema };
export { isShutdownError, swallowShutdownErrors } from "./pool-errors.js";
export * from "./schema/index.js";
