import { purgeExpiredApiData } from "@wow/auctions";
import { createDatabase } from "@wow/db";
import { forgetOldGearUploads } from "@wow/gear";
import { pruneSignIns } from "@wow/oauth";

// The `purge` image role: deletes Blizzard API data past its expiry (ADR-001),
// then what ended sign-ins and unused agent registrations left behind (ADR-002),
// then the record of gear uploads older than a month (ADR-015).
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
  const signIns = await pruneSignIns(db);
  console.log(
    `[purge] removed ${signIns.sessions} sessions, ${signIns.authorizations + signIns.codes} consents and codes, ${signIns.accessTokens + signIns.refreshTokens} tokens and ${signIns.clients} agent registrations`,
  );
  console.log(`[purge] removed the record of ${await forgetOldGearUploads(db)} gear uploads`);
} catch (error) {
  console.error("[purge] failed:", error instanceof Error ? error.message : error);
  process.exitCode = 1;
} finally {
  await pool.end();
}
