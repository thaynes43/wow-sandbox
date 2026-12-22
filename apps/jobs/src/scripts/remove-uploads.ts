import { findPersonByEmail, removeUploadsOf } from "@wow/auctions";
import { createDatabase } from "@wow/db";

// The `remove-uploads` image role: takes out everything one person uploaded
// (ADR-008). `--email <address>` names the person. Without `--yes` it only
// says what would go.
const url = process.env.DATABASE_URL;
const at = process.argv.indexOf("--email");
const email = at > 0 ? process.argv[at + 1] : undefined;
if (!url || !email) {
  console.error(url ? "usage: remove-uploads.ts --email <address> [--yes]" : "DATABASE_URL is not set");
  process.exit(1);
}
const { db, pool } = createDatabase(url);
try {
  const userId = await findPersonByEmail(db, email);
  if (!userId) {
    console.error("[remove-uploads] nobody with that address has signed in");
    process.exitCode = 1;
  } else {
    const dryRun = !process.argv.includes("--yes");
    const result = await removeUploadsOf(db, { userId, dryRun });
    console.log(`[remove-uploads] ${dryRun ? "would remove" : "removed"} ${result.scans} scans and ${result.names} item name reports`);
  }
} catch (error) {
  console.error("[remove-uploads] failed:", error instanceof Error ? error.message : error);
  process.exitCode = 1;
} finally {
  await pool.end();
}
