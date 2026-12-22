-- Auction house data (ADR-001, ADR-002). Everything lives in the `auctions`
-- schema so the site's other tools never share a table with it.
--
-- Two sources, stored apart:
--   * Uploads build the permanent history: auctions.scans and
--     auctions.scan_item_summaries. A scan's source is 'upload' or 'seed'; there
--     is no 'api' source, so Blizzard API data has no way into these tables.
--   * Blizzard API data lives only in auctions.api_snapshots and
--     auctions.api_item_prices. Every row carries an expiry no later than 30 days
--     after it was fetched, and auctions.purge_expired_api_data() deletes rows
--     past it. The API tables reference no permanent table, so ingesting API data
--     never creates a permanent row as a side effect.
--
-- Prices are integers in copper. An item can be listed in variants (random
-- suffixes), so a listing is keyed by (item_id, suffix_id), suffix 0 meaning no
-- suffix. That key is provisional until a real export is seen (ADR-002, open).

CREATE EXTENSION IF NOT EXISTS pg_trgm;

CREATE SCHEMA auctions;

-- A market is a region, a ruleset and a faction. Forever has no realms.
CREATE TABLE auctions.markets (
  id         smallint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  region     text NOT NULL CHECK (region ~ '^[a-z]{2}$'),
  ruleset    text NOT NULL CHECK (ruleset ~ '^[a-z0-9]+(-[a-z0-9]+)*$'),
  faction    text NOT NULL CHECK (faction IN ('alliance', 'horde')),
  slug       text GENERATED ALWAYS AS (region || '-' || ruleset || '-' || faction) STORED UNIQUE,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (region, ruleset, faction)
);

CREATE TABLE auctions.items (
  id         integer PRIMARY KEY CHECK (id > 0),
  name       text NOT NULL CHECK (length(name) BETWEEN 1 AND 200),
  -- 0 poor, 1 common, 2 uncommon, 3 rare, 4 epic, 5 legendary, 6 artifact, 7 heirloom.
  quality    smallint CHECK (quality BETWEEN 0 AND 7),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX items_name_trgm_idx ON auctions.items USING gin (name gin_trgm_ops);

CREATE TABLE auctions.item_variants (
  item_id     integer NOT NULL REFERENCES auctions.items (id) ON DELETE CASCADE,
  suffix_id   integer NOT NULL DEFAULT 0,
  suffix_name text CHECK (suffix_name IS NULL OR length(suffix_name) BETWEEN 1 AND 80),
  PRIMARY KEY (item_id, suffix_id),
  CHECK (suffix_id <> 0 OR suffix_name IS NULL)
);

-- One auction house scan of one market. Permanent.
CREATE TABLE auctions.scans (
  id          bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  market_id   smallint NOT NULL REFERENCES auctions.markets (id),
  scanned_at  timestamptz NOT NULL,
  source      text NOT NULL CHECK (source IN ('upload', 'seed')),
  uploaded_by uuid REFERENCES public.users (id) ON DELETE SET NULL,
  created_at  timestamptz NOT NULL DEFAULT now(),
  CHECK (scanned_at <= created_at + interval '5 minutes'),
  UNIQUE (market_id, scanned_at),
  UNIQUE (id, market_id, scanned_at)
);

-- What one scan saw for one item variant: asking prices, not sales. Permanent.
-- market_id and scanned_at are copied from the scan (the composite foreign key
-- keeps them equal) so history reads use one index.
CREATE TABLE auctions.scan_item_summaries (
  scan_id            bigint NOT NULL,
  market_id          smallint NOT NULL,
  scanned_at         timestamptz NOT NULL,
  item_id            integer NOT NULL,
  suffix_id          integer NOT NULL,
  auctions           integer NOT NULL CHECK (auctions > 0),
  quantity           integer NOT NULL CHECK (quantity >= auctions),
  min_unit_buyout    bigint CHECK (min_unit_buyout > 0),
  median_unit_buyout bigint CHECK (median_unit_buyout > 0),
  min_unit_bid       bigint CHECK (min_unit_bid > 0),
  PRIMARY KEY (scan_id, item_id, suffix_id),
  FOREIGN KEY (scan_id, market_id, scanned_at)
    REFERENCES auctions.scans (id, market_id, scanned_at) ON DELETE CASCADE,
  FOREIGN KEY (item_id, suffix_id) REFERENCES auctions.item_variants (item_id, suffix_id),
  CHECK (median_unit_buyout IS NULL OR median_unit_buyout >= min_unit_buyout)
);

CREATE INDEX scan_item_summaries_history_idx
  ON auctions.scan_item_summaries (market_id, item_id, suffix_id, scanned_at DESC);

-- Blizzard API data. Kept at most 30 days after fetch (ADR-001).
CREATE TABLE auctions.api_snapshots (
  id         bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  market_id  smallint NOT NULL REFERENCES auctions.markets (id),
  fetched_at timestamptz NOT NULL,
  expires_at timestamptz NOT NULL,
  CONSTRAINT api_snapshots_expiry_window
    CHECK (expires_at > fetched_at AND expires_at <= fetched_at + interval '30 days'),
  UNIQUE (id, market_id, fetched_at, expires_at)
);

CREATE INDEX api_snapshots_expires_idx ON auctions.api_snapshots (expires_at);

-- No foreign key to auctions.items or item_variants: an API row must never
-- require, create or keep alive a permanent row.
CREATE TABLE auctions.api_item_prices (
  snapshot_id        bigint NOT NULL,
  market_id          smallint NOT NULL,
  fetched_at         timestamptz NOT NULL,
  expires_at         timestamptz NOT NULL,
  item_id            integer NOT NULL CHECK (item_id > 0),
  suffix_id          integer NOT NULL DEFAULT 0,
  auctions           integer NOT NULL CHECK (auctions > 0),
  quantity           integer NOT NULL CHECK (quantity >= auctions),
  min_unit_buyout    bigint CHECK (min_unit_buyout > 0),
  median_unit_buyout bigint CHECK (median_unit_buyout > 0),
  PRIMARY KEY (snapshot_id, item_id, suffix_id),
  FOREIGN KEY (snapshot_id, market_id, fetched_at, expires_at)
    REFERENCES auctions.api_snapshots (id, market_id, fetched_at, expires_at)
    ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT api_item_prices_expiry_window
    CHECK (expires_at > fetched_at AND expires_at <= fetched_at + interval '30 days'),
  CHECK (median_unit_buyout IS NULL OR median_unit_buyout >= min_unit_buyout)
);

CREATE INDEX api_item_prices_expires_idx ON auctions.api_item_prices (expires_at);
CREATE INDEX api_item_prices_lookup_idx ON auctions.api_item_prices (market_id, item_id, suffix_id);

-- The CHECKs bound expiry relative to fetched_at; this bounds it relative to
-- the clock, so a future-dated fetched_at cannot stretch a row's life. On an
-- update, fetched_at is fixed and expiry can only move earlier, so re-stamping
-- a row cannot keep it past 30 days either; fresh data is a new snapshot.
CREATE FUNCTION auctions.api_expiry_guard() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'UPDATE' THEN
    IF NEW.fetched_at IS DISTINCT FROM OLD.fetched_at THEN
      RAISE EXCEPTION 'API data cannot be re-dated; insert a new snapshot'
        USING ERRCODE = 'check_violation';
    END IF;
    IF NEW.expires_at > OLD.expires_at THEN
      RAISE EXCEPTION 'API data expiry can only move earlier'
        USING ERRCODE = 'check_violation';
    END IF;
  END IF;
  IF NEW.fetched_at > now() + interval '5 minutes' THEN
    RAISE EXCEPTION 'API data cannot be fetched in the future (fetched_at %)', NEW.fetched_at
      USING ERRCODE = 'check_violation';
  END IF;
  IF NEW.expires_at > now() + interval '30 days' THEN
    RAISE EXCEPTION 'API data must expire within 30 days (expires_at %)', NEW.expires_at
      USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER api_snapshots_expiry_guard
  BEFORE INSERT OR UPDATE ON auctions.api_snapshots
  FOR EACH ROW EXECUTE FUNCTION auctions.api_expiry_guard();

CREATE TRIGGER api_item_prices_expiry_guard
  BEFORE INSERT OR UPDATE ON auctions.api_item_prices
  FOR EACH ROW EXECUTE FUNCTION auctions.api_expiry_guard();

-- Readers use this view, never the table, so a row past expiry is not served
-- even in the gap before the next purge.
CREATE VIEW auctions.live_api_item_prices AS
  SELECT * FROM auctions.api_item_prices WHERE expires_at > now();

-- Deletes API data past its expiry. Returns how many rows went.
CREATE FUNCTION auctions.purge_expired_api_data()
RETURNS TABLE (snapshots bigint, item_prices bigint)
LANGUAGE plpgsql AS $$
DECLARE
  price_count    bigint;
  snapshot_count bigint;
BEGIN
  DELETE FROM auctions.api_item_prices WHERE expires_at <= now();
  GET DIAGNOSTICS price_count = ROW_COUNT;
  DELETE FROM auctions.api_snapshots WHERE expires_at <= now();
  GET DIAGNOSTICS snapshot_count = ROW_COUNT;
  RETURN QUERY SELECT snapshot_count, price_count;
END;
$$;
