import EmbeddedPostgres from "embedded-postgres";
import { mkdtempSync, rmSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createDatabase, swallowShutdownErrors, type Database } from "../index.js";
import { migrate } from "../scripts/migrate.js";

// Test harness: a throwaway Postgres 16 (the production major) from the
// embedded-postgres binaries, migrated to head. One instance per test file.
// The data directory, and so the server's Unix socket, sit under the short
// default temp directory.

export interface TestPostgres {
  db: Database;
  url: string;
  stop: () => Promise<void>;
}

function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const server = createServer();
    server.unref();
    server.on("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const address = server.address();
      const port = typeof address === "object" && address ? address.port : 0;
      server.close(() => resolve(port));
    });
  });
}

interface StoppableCluster {
  stop: () => Promise<void>;
  process?: { exitCode: number | null; signalCode: NodeJS.Signals | null; kill: (s?: NodeJS.Signals) => boolean };
}

// EmbeddedPostgres.stop() never settles if its child already exited, so check
// first and bound the wait (Cigar Journal hit both).
async function stopSafely(cluster: StoppableCluster, timeoutMs = 20_000): Promise<void> {
  const child = cluster.process;
  if (!child || child.exitCode !== null || child.signalCode !== null) return;
  let timer: NodeJS.Timeout | undefined;
  const timedOut = await Promise.race([
    cluster.stop().then(
      () => false,
      () => false,
    ),
    new Promise<boolean>((resolve) => {
      timer = setTimeout(() => resolve(true), timeoutMs);
    }),
  ]);
  if (timer) clearTimeout(timer);
  if (timedOut) child.kill("SIGKILL");
}

const START_ATTEMPTS = 5;

/** Migrated to head, with empty reference tables unless `reference` asks for the repo's files. */
export async function startTestPostgres(options: { migrate?: boolean; reference?: boolean } = {}): Promise<TestPostgres> {
  let lastError: unknown;
  for (let attempt = 1; attempt <= START_ATTEMPTS; attempt++) {
    const dir = mkdtempSync(join(tmpdir(), "wow-pg-"));
    const port = await freePort();
    const pg = new EmbeddedPostgres({
      databaseDir: dir,
      port,
      user: "postgres",
      password: "postgres",
      persistent: false,
      initdbFlags: ["--encoding=UTF8", "--locale=C"],
      onLog: () => {},
      onError: () => {},
    });
    try {
      await pg.initialise();
      await pg.start();
    } catch (error) {
      lastError = error ?? new Error(`embedded Postgres exited before it was ready (port ${port})`);
      await stopSafely(pg as unknown as StoppableCluster);
      rmSync(dir, { recursive: true, force: true });
      continue;
    }

    const url = `postgresql://postgres:postgres@127.0.0.1:${port}/postgres`;
    if (options.migrate !== false) await migrate(url, options.reference ? {} : { reference: false });
    const { db, pool } = createDatabase(url);
    let stopping = false;
    swallowShutdownErrors(pool, { label: "embedded-pg", isTearingDown: () => stopping });
    return {
      db,
      url,
      stop: async () => {
        stopping = true;
        await pool.end().catch(() => {});
        await stopSafely(pg as unknown as StoppableCluster);
        rmSync(dir, { recursive: true, force: true });
      },
    };
  }
  throw new Error(`embedded Postgres did not start after ${START_ATTEMPTS} attempts`, { cause: lastError });
}
