import { createBlizzardClient, FeedConfigError, readFeedConfig, runFeed, type Log } from "@wow/auctions/feed";
import { CRAFTING_ITEM_IDS, VENDOR_GOODS } from "@wow/crafting";
import { createDatabase } from "@wow/db";
import { FAVOR_ITEM_IDS } from "@wow/favor";
import { getGearItemIds } from "@wow/gear";

// The `feed` image role (ADR-003): fetches Blizzard's auction data for each
// market in FEED_HOUSES and stores a per-item summary that expires within 30
// days. Exits non-zero, having written nothing for that market, when the
// configuration is missing or malformed or a fetch fails or looks wrong.
// Logs are JSON lines and never carry the key, the token or a header.
//
// This is where the site's sections meet: a section that shows items nobody may
// have listed adds their ids to WANTED_ITEMS, and the feed looks those up first.
// The items people own come after those, from the database.
// What vendors always sell comes from the crafting section: a listing above
// that price is never a deal.

const WANTED_ITEMS = [...FAVOR_ITEM_IDS, ...CRAFTING_ITEM_IDS];
const VENDOR_SELLS = new Map(VENDOR_GOODS.map((good) => [good.itemId, good.copper]));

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
  // Prices do not wait for this: a run without it only looks up fewer items.
  const owned = await getGearItemIds(db).catch((error: unknown) => {
    log("feed.gear_items_failed", { error: error instanceof Error ? error.name : "unknown" });
    return [];
  });
  const { ok, outcomes } = await runFeed({ db, client, config, log, wantedItems: [...WANTED_ITEMS, ...owned], vendorSells: VENDOR_SELLS });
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
