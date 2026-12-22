import { createDatabase } from "@wow/db";
import { createBlizzardClient } from "../feed/blizzard.js";
import { FeedConfigError, readFeedConfig } from "../feed/config.js";
import { runFeed, type Log } from "../feed/run.js";

// The `feed` image role (ADR-003): fetches Blizzard's auction data for each
// market in FEED_HOUSES and stores a per-item summary that expires within 30
// days. Exits non-zero, having written nothing for that market, when the
// configuration is missing or malformed or a fetch fails or looks wrong.
// Logs are JSON lines and never carry the key, the token or a header.

const log: Log = (event, fields = {}) => {
  console.log(JSON.stringify({ at: new Date().toISOString(), event, ...fields }));
};

const url = process.env.DATABASE_URL;
let config;
try {
  if (!url) throw new FeedConfigError("DATABASE_URL is not set");
  config = readFeedConfig(process.env);
} catch (error) {
  log("feed.config_error", { error: error instanceof Error ? error.message : String(error) });
  process.exit(2);
}

const { db, pool } = createDatabase(url);
const client = createBlizzardClient({ clientId: config.clientId, clientSecret: config.clientSecret });
try {
  log("feed.start", { markets: config.markets.map((m) => `${m.slug}=${m.houseId}`) });
  const { ok, outcomes } = await runFeed({ db, client, config, log });
  log("feed.done", {
    ok,
    outcomes,
    calls: client.calls,
    peakRssMiB: Math.round(process.resourceUsage().maxRSS / 1024),
  });
  if (!ok) process.exitCode = 1;
} catch (error) {
  log("feed.error", { error: error instanceof Error ? error.message : String(error) });
  process.exitCode = 1;
} finally {
  await pool.end();
}
