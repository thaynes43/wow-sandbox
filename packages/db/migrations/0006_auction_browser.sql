-- Browsing the whole auction house (ADR-006). Everything here is Blizzard API
-- data under the rules of 0003 and 0004: rows expire with their snapshot,
-- readers use the live_* views, and nothing references a permanent table.

-- The two prices rankings use. They count auctions, not units, so neither one
-- odd listing nor one huge stack can set them. The feed leaves both empty when
-- a variant has fewer than five auctions with a buyout.
ALTER TABLE auctions.api_item_prices
  -- Unit price of the third-cheapest auction.
  ADD COLUMN third_unit_buyout  bigint CHECK (third_unit_buyout > 0),
  -- Unit price of the middle auction (the lower one for an even count).
  ADD COLUMN middle_unit_buyout bigint CHECK (middle_unit_buyout > 0),
  ADD CONSTRAINT api_item_prices_ranking CHECK (
    (third_unit_buyout IS NULL) = (middle_unit_buyout IS NULL)
    AND (third_unit_buyout IS NULL
         OR (third_unit_buyout >= min_unit_buyout AND middle_unit_buyout >= third_unit_buyout))
  );

-- The snapshot this one is compared with for "change since yesterday". Chosen
-- when the snapshot is written; the feed's thinning keeps the newest one's.
ALTER TABLE auctions.api_snapshots
  ADD COLUMN compared_snapshot_id bigint REFERENCES auctions.api_snapshots (id) ON DELETE SET NULL;

-- `SELECT *` views keep the columns they were created with; add the new ones.
CREATE OR REPLACE VIEW auctions.live_api_item_prices AS
  SELECT * FROM auctions.api_item_prices WHERE expires_at > now();
CREATE OR REPLACE VIEW auctions.live_api_snapshots AS
  SELECT * FROM auctions.api_snapshots WHERE expires_at > now();

-- One row per item of a market's newest snapshot: what a list of the auction
-- house shows and sorts by, without grouping 27,000 variants on every request.
CREATE TABLE auctions.api_item_totals (
  snapshot_id        bigint NOT NULL,
  market_id          smallint NOT NULL,
  fetched_at         timestamptz NOT NULL,
  expires_at         timestamptz NOT NULL,
  item_id            integer NOT NULL CHECK (item_id > 0),
  variants           integer NOT NULL CHECK (variants > 0),
  -- Over all variants. The median is over units, like a variant's.
  auctions           integer NOT NULL CHECK (auctions > 0),
  quantity           bigint NOT NULL CHECK (quantity >= auctions),
  min_unit_buyout    bigint CHECK (min_unit_buyout > 0),
  median_unit_buyout bigint CHECK (median_unit_buyout > 0),
  -- The variant with the most auctions, and its two ranking prices. Variants
  -- differ too much in worth to rank them as one.
  lead_suffix_id     integer NOT NULL,
  third_unit_buyout  bigint CHECK (third_unit_buyout > 0),
  middle_unit_buyout bigint CHECK (middle_unit_buyout > 0),
  PRIMARY KEY (snapshot_id, item_id),
  FOREIGN KEY (snapshot_id, market_id, fetched_at, expires_at)
    REFERENCES auctions.api_snapshots (id, market_id, fetched_at, expires_at)
    ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT api_item_totals_expiry_window
    CHECK (expires_at > fetched_at AND expires_at <= fetched_at + interval '30 days')
);

CREATE INDEX api_item_totals_market_idx ON auctions.api_item_totals (market_id);

CREATE TRIGGER api_item_totals_expiry_guard
  BEFORE INSERT OR UPDATE ON auctions.api_item_totals
  FOR EACH ROW EXECUTE FUNCTION auctions.api_expiry_guard();

CREATE VIEW auctions.live_api_item_totals AS
  SELECT * FROM auctions.api_item_totals WHERE expires_at > now();

-- Makes a snapshot browsable: replaces its market's item totals and picks the
-- snapshot to compare with. The feed calls it in the transaction that writes
-- the snapshot, after the prices and price levels.
--
-- The comparison is the snapshot of the same auction house whose data time is
-- nearest to 24 hours earlier, at least 12 and at most 36 hours: nearer to one
-- day than to none or two. Otherwise there is none. A snapshot with no ranking
-- prices (written before this migration) has nothing to compare.
CREATE FUNCTION auctions.build_api_item_totals(p_snapshot bigint) RETURNS integer
LANGUAGE plpgsql AS $$
DECLARE
  snap    auctions.api_snapshots%ROWTYPE;
  data_at timestamptz;
  written integer;
BEGIN
  SELECT * INTO STRICT snap FROM auctions.api_snapshots WHERE id = p_snapshot;
  data_at := coalesce(least(snap.auctions_modified_at, snap.commodities_modified_at), snap.fetched_at);

  UPDATE auctions.api_snapshots SET compared_snapshot_id = (
    SELECT c.id
      FROM auctions.live_api_snapshots c
     CROSS JOIN LATERAL (
       SELECT data_at - coalesce(least(c.auctions_modified_at, c.commodities_modified_at), c.fetched_at) AS span
     ) t
     WHERE c.market_id = snap.market_id
       AND c.house_id IS NOT DISTINCT FROM snap.house_id
       AND t.span BETWEEN interval '12 hours' AND interval '36 hours'
       AND EXISTS (SELECT 1 FROM auctions.api_item_prices p WHERE p.snapshot_id = c.id AND p.third_unit_buyout IS NOT NULL)
     ORDER BY abs(extract(epoch FROM t.span - interval '24 hours')), c.id DESC
     LIMIT 1)
   WHERE id = p_snapshot;

  DELETE FROM auctions.api_item_totals WHERE market_id = snap.market_id;
  INSERT INTO auctions.api_item_totals
    (snapshot_id, market_id, fetched_at, expires_at, item_id, variants, auctions, quantity,
     min_unit_buyout, median_unit_buyout, lead_suffix_id, third_unit_buyout, middle_unit_buyout)
  SELECT snap.id, snap.market_id, snap.fetched_at, snap.expires_at, g.item_id, g.variants, g.auctions, g.quantity,
         g.min_unit_buyout, coalesce(pooled.unit_price, g.medians[1]), g.suffixes[1], g.thirds[1], g.middles[1]
    FROM (
      SELECT p.item_id, count(*)::int AS variants, sum(p.auctions)::int AS auctions, sum(p.quantity) AS quantity,
             min(p.min_unit_buyout) AS min_unit_buyout,
             array_agg(p.suffix_id          ORDER BY p.auctions DESC, p.quantity DESC, p.suffix_id) AS suffixes,
             array_agg(p.median_unit_buyout ORDER BY p.auctions DESC, p.quantity DESC, p.suffix_id) AS medians,
             array_agg(p.third_unit_buyout  ORDER BY p.auctions DESC, p.quantity DESC, p.suffix_id) AS thirds,
             array_agg(p.middle_unit_buyout ORDER BY p.auctions DESC, p.quantity DESC, p.suffix_id) AS middles
        FROM auctions.api_item_prices p
       WHERE p.snapshot_id = p_snapshot
       GROUP BY p.item_id
    ) g
    -- The median over the units of all variants, from the price levels.
    LEFT JOIN LATERAL (
      SELECT l.unit_price
        FROM (
          SELECT unit_price,
                 sum(quantity) OVER (ORDER BY unit_price) AS seen,
                 sum(quantity) OVER () AS total
            FROM auctions.api_price_levels
           WHERE snapshot_id = p_snapshot AND item_id = g.item_id AND g.variants > 1
        ) l
       WHERE l.seen >= ceil(l.total / 2.0)
       ORDER BY l.unit_price LIMIT 1
    ) pooled ON true;
  GET DIAGNOSTICS written = ROW_COUNT;
  RETURN written;
END;
$$;

-- The newest snapshot of each market is browsable at once, not after the next
-- feed run. It has no ranking prices, so its rows show no change and no gap.
SELECT auctions.build_api_item_totals(newest.id)
  FROM (SELECT DISTINCT ON (market_id) id FROM auctions.live_api_snapshots ORDER BY market_id, fetched_at DESC, id DESC) newest;
