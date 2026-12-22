import { createDatabase, users } from "@wow/db";
import { sql } from "drizzle-orm";
import { removeUploadsOf } from "../export/uploads.js";

// The `remove-uploads` image role: takes out everything one person uploaded
// (ADR-008). `--email <address>` names the person. Without `--yes` it only
// says what would go.
const url = process.env.DATABASE_URL;
const argument = (name: string) => process.argv[process.argv.indexOf(name) + 1];
const email = process.argv.includes("--email") ? argument("--email") : undefined;
if (!url || !email) {
  console.error(url ? "usage: remove-uploads.ts --email <address> [--yes]" : "DATABASE_URL is not set");
  process.exit(1);
}
const { db, pool } = createDatabase(url);
try {
  const found = await db.select({ id: users.id }).from(users).where(sql`lower(${users.email}) = lower(${email})`);
  if (!found[0]) {
    console.error("[remove-uploads] no such person");
    process.exitCode = 1;
  } else {
    const dryRun = !process.argv.includes("--yes");
    const result = await removeUploadsOf(db, { userId: found[0].id, dryRun });
    console.log(`[remove-uploads] ${dryRun ? "would remove" : "removed"} ${result.scans} scans and ${result.names} item name reports`);
  }
} catch (error) {
  console.error("[remove-uploads] failed:", error instanceof Error ? error.message : error);
  process.exitCode = 1;
} finally {
  await pool.end();
}
