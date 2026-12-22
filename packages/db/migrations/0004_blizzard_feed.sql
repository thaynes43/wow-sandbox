-- The Blizzard auction feed (ADR-003). Builds on the API tables of 0003 and
-- keeps every rule they enforce: API rows expire within 30 days of fetch, the
-- expiry can only move earlier, readers use the live_* views, and nothing here
-- references a permanent table.

-- What one feed run fetched: the auction house it read, Blizzard's
-- Last-Modified for the house's auctions and commodities (the data's own time,
-- and what the next run sends as If-Modified-Since), and counts for the
-- plausibility check and the log.
ALTER TABLE auctions.api_snapshots
  ADD COLUMN house_id                integer CHECK (house_id > 0),
  ADD COLUMN auctions_modified_at    timestamptz,
  ADD COLUMN commodities_modified_at timestamptz,
  ADD COLUMN auction_count           integer NOT NULL DEFAULT 0 CHECK (auction_count >= 0),
  ADD COLUMN commodity_count         integer NOT NULL DEFAULT 0 CHECK (commodity_count >= 0),
  -- Auctions left out of the summary on purpose (more than one bonus id).
  ADD COLUMN skipped_count           integer NOT NULL DEFAULT 0 CHECK (skipped_count >= 0);

CREATE INDEX api_snapshots_market_idx ON auctions.api_snapshots (market_id, fetched_at DESC);

-- History reads one item variant of one market, newest first.
DROP INDEX auctions.api_item_prices_lookup_idx;
CREATE INDEX api_item_prices_history_idx
  ON auctions.api_item_prices (market_id, item_id, suffix_id, fetched_at DESC);

CREATE VIEW auctions.live_api_snapshots AS
  SELECT * FROM auctions.api_snapshots WHERE expires_at > now();

-- Item names from Blizzard's item endpoint. API data like the prices, so the
-- same expiry rules apply; a refresh deletes the row and inserts a new one.
-- found = false records that Blizzard has no item with this id (a 404), so the
-- feed does not ask again until the row expires. Names we own (uploads) belong
-- in auctions.items, which readers prefer.
CREATE TABLE auctions.api_item_names (
  item_id    integer PRIMARY KEY CHECK (item_id > 0),
  found      boolean NOT NULL,
  name       text CHECK (name IS NULL OR length(name) BETWEEN 1 AND 200),
  -- 0 poor, 1 common, 2 uncommon, 3 rare, 4 epic, 5 legendary, 6 artifact, 7 heirloom.
  quality    smallint CHECK (quality BETWEEN 0 AND 7),
  fetched_at timestamptz NOT NULL,
  expires_at timestamptz NOT NULL,
  CONSTRAINT api_item_names_expiry_window
    CHECK (expires_at > fetched_at AND expires_at <= fetched_at + interval '30 days'),
  CHECK (found = (name IS NOT NULL))
);

CREATE INDEX api_item_names_expires_idx ON auctions.api_item_names (expires_at);
CREATE INDEX api_item_names_name_trgm_idx ON auctions.api_item_names USING gin (name gin_trgm_ops);

CREATE TRIGGER api_item_names_expiry_guard
  BEFORE INSERT OR UPDATE ON auctions.api_item_names
  FOR EACH ROW EXECUTE FUNCTION auctions.api_expiry_guard();

CREATE VIEW auctions.live_api_item_names AS
  SELECT * FROM auctions.api_item_names WHERE expires_at > now();

-- Price levels: for each item variant, every distinct unit buyout and the
-- quantity listed at it, so a planner can price buying many units. Only the
-- newest snapshot of a market keeps its levels; the feed replaces them in the
-- transaction that writes the snapshot. API data under the same rules as the
-- prices. Bid-only listings have no level.
CREATE TABLE auctions.api_price_levels (
  snapshot_id bigint NOT NULL,
  market_id   smallint NOT NULL,
  fetched_at  timestamptz NOT NULL,
  expires_at  timestamptz NOT NULL,
  item_id     integer NOT NULL CHECK (item_id > 0),
  suffix_id   integer NOT NULL DEFAULT 0,
  unit_price  bigint NOT NULL CHECK (unit_price > 0),
  quantity    integer NOT NULL CHECK (quantity > 0),
  PRIMARY KEY (snapshot_id, item_id, suffix_id, unit_price),
  FOREIGN KEY (snapshot_id, market_id, fetched_at, expires_at)
    REFERENCES auctions.api_snapshots (id, market_id, fetched_at, expires_at)
    ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT api_price_levels_expiry_window
    CHECK (expires_at > fetched_at AND expires_at <= fetched_at + interval '30 days')
);

CREATE INDEX api_price_levels_expires_idx ON auctions.api_price_levels (expires_at);
CREATE INDEX api_price_levels_market_idx ON auctions.api_price_levels (market_id);

CREATE TRIGGER api_price_levels_expiry_guard
  BEFORE INSERT OR UPDATE ON auctions.api_price_levels
  FOR EACH ROW EXECUTE FUNCTION auctions.api_expiry_guard();

CREATE VIEW auctions.live_api_price_levels AS
  SELECT * FROM auctions.api_price_levels WHERE expires_at > now();

-- The same levels for a scan (uploads; today only the made-up seed writes
-- them). Permanent like the scan itself, and only the newest scan of a market
-- is meant to keep them.
CREATE TABLE auctions.scan_price_levels (
  scan_id    bigint NOT NULL REFERENCES auctions.scans (id) ON DELETE CASCADE,
  item_id    integer NOT NULL,
  suffix_id  integer NOT NULL,
  unit_price bigint NOT NULL CHECK (unit_price > 0),
  quantity   integer NOT NULL CHECK (quantity > 0),
  PRIMARY KEY (scan_id, item_id, suffix_id, unit_price),
  FOREIGN KEY (item_id, suffix_id) REFERENCES auctions.item_variants (item_id, suffix_id)
);

-- The purge now covers names and price levels too.
DROP FUNCTION auctions.purge_expired_api_data();
CREATE FUNCTION auctions.purge_expired_api_data()
RETURNS TABLE (snapshots bigint, item_prices bigint, item_names bigint, price_levels bigint)
LANGUAGE plpgsql AS $$
DECLARE
  price_count    bigint;
  snapshot_count bigint;
  name_count     bigint;
  level_count    bigint;
BEGIN
  DELETE FROM auctions.api_price_levels WHERE expires_at <= now();
  GET DIAGNOSTICS level_count = ROW_COUNT;
  DELETE FROM auctions.api_item_prices WHERE expires_at <= now();
  GET DIAGNOSTICS price_count = ROW_COUNT;
  DELETE FROM auctions.api_snapshots WHERE expires_at <= now();
  GET DIAGNOSTICS snapshot_count = ROW_COUNT;
  DELETE FROM auctions.api_item_names WHERE expires_at <= now();
  GET DIAGNOSTICS name_count = ROW_COUNT;
  RETURN QUERY SELECT snapshot_count, price_count, name_count, level_count;
END;
$$;
