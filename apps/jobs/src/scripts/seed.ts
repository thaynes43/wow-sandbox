import { seedSampleData } from "@wow/auctions";
import { createDatabase } from "@wow/db";

// The `seed` image role: loads made-up sample data. Idempotent; replaces only
// scans with source 'seed', never uploads.
const url = process.env.DATABASE_URL;
if (!url) {
  console.error("DATABASE_URL is not set");
  process.exit(1);
}
const { db, pool } = createDatabase(url);
try {
  const result = await seedSampleData(db);
  console.log(`[seed] sample data loaded: ${result.scans} scans, ${result.summaries} item summaries`);
} catch (error) {
  console.error("[seed] failed:", error instanceof Error ? error.message : error);
  process.exitCode = 1;
} finally {
  await pool.end();
}
