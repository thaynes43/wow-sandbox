import EmbeddedPostgres from "embedded-postgres";
import { execFile } from "node:child_process";
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { createRequire } from "node:module";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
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

// Windows Actions runs elevated. Postgres refuses to run as administrator,
// so let its own pg_ctl start the server with reduced privileges. Resolve
// the binary from the same pinned package that supplied initdb.
function windowsRunner(dir: string, port: number) {
  const fromEmbedded = createRequire(createRequire(import.meta.url).resolve("embedded-postgres"));
  const { pg_ctl } = fromEmbedded("@embedded-postgres/windows-x64") as { pg_ctl: string };
  const run = (...args: string[]) =>
    promisify(execFile)(pg_ctl, ["-D", dir, "-w", "-t", "15", ...args], { timeout: 20_000, windowsHide: true });
  return {
    start: () => run("start", "-l", join(dir, "postgres.log"), "-o", `-h 127.0.0.1 -p ${port}`),
    stop: async () => {
      if (!existsSync(join(dir, "postmaster.pid"))) return;
      try {
        await run("stop", "-m", "fast");
      } catch (error) {
        // A failed start can leave a stale PID file. Only status 3 confirms
        // the server is down and its directory is safe to remove.
        const stopped = await run("status").then(() => false, (status: { code?: number }) => status.code === 3);
        if (!stopped) throw error;
      }
    },
  };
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
    const runner = process.platform === "win32" && process.env.GITHUB_ACTIONS === "true" ? windowsRunner(dir, port) : null;
    const cleanUp = async () => {
      if (runner) await runner.stop();
      else await stopSafely(pg as unknown as StoppableCluster);
      rmSync(dir, { recursive: true, force: true });
    };
    try {
      await pg.initialise();
      if (runner) await runner.start();
      else await pg.start();
    } catch (error) {
      lastError = error ?? new Error(`embedded Postgres exited before it was ready (port ${port})`);
      await cleanUp();
      continue;
    }

    const url = `postgresql://postgres:postgres@127.0.0.1:${port}/postgres`;
    try {
      if (options.migrate !== false) await migrate(url, options.reference ? {} : { reference: false });
    } catch (error) {
      await cleanUp();
      throw error;
    }
    const { db, pool } = createDatabase(url);
    let stopping = false;
    swallowShutdownErrors(pool, { label: "embedded-pg", isTearingDown: () => stopping });
    return {
      db,
      url,
      stop: async () => {
        stopping = true;
        await pool.end().catch(() => {});
        await cleanUp();
      },
    };
  }
  throw new Error(`embedded Postgres did not start after ${START_ATTEMPTS} attempts`, { cause: lastError });
}
