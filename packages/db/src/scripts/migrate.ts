import { readdir, readFile } from "node:fs/promises";
import { pathToFileURL } from "node:url";
import pg from "pg";
import { loadReferenceData } from "../reference.js";

// Advisory-locked migration runner (ported from Cigar Journal). Applies pending
// numbered SQL files in order, each in its own transaction, and records them in
// schema_migrations. Then it loads reference data whose file changed
// (reference.ts). Idempotent. The `migrate` image role runs this file.

const ADVISORY_LOCK_KEY = "7319004417";
const DEFAULT_MIGRATIONS_DIR = new URL("../../migrations/", import.meta.url);

export async function migrate(
  connectionString: string,
  /** `reference: false` leaves the reference tables as they are; a URL loads another folder. */
  options: { migrationsDir?: URL; reference?: URL | false } = {},
): Promise<{ applied: string[]; loaded: string[] }> {
  const dir = options.migrationsDir ?? DEFAULT_MIGRATIONS_DIR;
  const files = (await readdir(dir)).filter((name) => name.endsWith(".sql")).sort();

  const client = new pg.Client({ connectionString });
  await client.connect();
  const applied: string[] = [];
  let loaded: string[] = [];
  try {
    await client.query("SELECT pg_advisory_lock($1)", [ADVISORY_LOCK_KEY]);
    await client.query(
      "CREATE TABLE IF NOT EXISTS schema_migrations (id text PRIMARY KEY, applied_at timestamptz NOT NULL DEFAULT now())",
    );
    const done = new Set(
      (await client.query<{ id: string }>("SELECT id FROM schema_migrations")).rows.map((r) => r.id),
    );
    for (const id of files) {
      if (done.has(id)) continue;
      const sql = await readFile(new URL(id, dir), "utf8");
      await client.query("BEGIN");
      try {
        await client.query(sql);
        await client.query("INSERT INTO schema_migrations (id) VALUES ($1)", [id]);
        await client.query("COMMIT");
      } catch (error) {
        await client.query("ROLLBACK");
        throw new Error(`migration ${id} failed: ${error instanceof Error ? error.message : String(error)}`, {
          cause: error,
        });
      }
      applied.push(id);
    }
    if (options.reference !== false) loaded = await loadReferenceData(client, options.reference);
  } finally {
    await client.query("SELECT pg_advisory_unlock($1)", [ADVISORY_LOCK_KEY]).catch(() => {});
    await client.end();
  }
  return { applied, loaded };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const url = process.env.DATABASE_URL;
  if (!url) {
    console.error("DATABASE_URL is not set");
    process.exit(1);
  }
  migrate(url)
    .then(({ applied, loaded }) => {
      console.log(applied.length ? `applied: ${applied.join(", ")}` : "no pending migrations");
      console.log(loaded.length ? `loaded: ${loaded.join(", ")}` : "no changed reference data");
    })
    .catch((error: unknown) => {
      console.error(error instanceof Error ? error.message : error);
      process.exit(1);
    });
}
