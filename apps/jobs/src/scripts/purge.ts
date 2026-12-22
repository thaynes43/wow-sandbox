import { purgeExpiredApiData } from "@wow/auctions";
import { createDatabase } from "@wow/db";

// The `purge` image role: deletes Blizzard API data past its expiry (ADR-001).
// Run it on a schedule (hourly is plenty; the limit is 30 days).
const url = process.env.DATABASE_URL;
if (!url) {
  console.error("DATABASE_URL is not set");
  process.exit(1);
}
const { db, pool } = createDatabase(url);
try {
  const result = await purgeExpiredApiData(db);
  console.log(
    `[purge] removed ${result.snapshots} API snapshots, ${result.itemPrices} API item prices, ${result.priceLevels} API price levels and ${result.itemNames} API item names`,
  );
} catch (error) {
  console.error("[purge] failed:", error instanceof Error ? error.message : error);
  process.exitCode = 1;
} finally {
  await pool.end();
}
