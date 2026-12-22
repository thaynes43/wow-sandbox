-- Deals and watchlists (ADR-010).
--
-- Two kinds of data, kept apart:
--   * auctions.watches is what a person asked for. It is theirs and permanent,
--     and every read and write names the user, who comes from the session or
--     the agent's token, never from a request.
--   * auctions.api_deals and auctions.api_watch_seen hold Blizzard's prices, so
--     the rules of 0003 and 0004 apply: rows expire, readers use the live_*
--     views, the purge deletes them.

-- The deals in a market's newest snapshot, at most one per item variant. The
-- feed replaces a market's deals after each snapshot, in a transaction of its
-- own; the rule is packages/auctions/src/deals/rule.ts. A deal rests on older
-- snapshots too (the usual price), so it expires with the oldest price it was
-- worked out from, which can be sooner than its own snapshot.
CREATE TABLE auctions.api_deals (
  snapshot_id       bigint NOT NULL REFERENCES auctions.api_snapshots (id) ON DELETE CASCADE,
  market_id         smallint NOT NULL,
  fetched_at        timestamptz NOT NULL,
  expires_at        timestamptz NOT NULL,
  item_id           integer NOT NULL CHECK (item_id > 0),
  suffix_id         integer NOT NULL,
  -- What `worth` is: the usual price, the other listings, or what a vendor pays.
  kind              text NOT NULL CHECK (kind IN ('usual', 'rest', 'vendor')),
  -- The lot: every listing at these prices.
  from_unit_price   bigint NOT NULL CHECK (from_unit_price > 0),
  to_unit_price     bigint NOT NULL CHECK (to_unit_price >= from_unit_price),
  units             bigint NOT NULL CHECK (units > 0),
  auctions          integer NOT NULL CHECK (auctions > 0),
  cost              bigint NOT NULL CHECK (cost > 0),
  -- For one unit.
  worth             bigint NOT NULL CHECK (worth > to_unit_price),
  -- For the lot, after the auction house cut (none at a vendor).
  gain              bigint NOT NULL CHECK (gain > 0),
  off_percent       real NOT NULL CHECK (off_percent > 0 AND off_percent <= 100),
  -- The usual price and the days it rests on, also while they are too few to count.
  usual_unit_price  bigint CHECK (usual_unit_price > 0),
  usual_days        smallint NOT NULL DEFAULT 0 CHECK (usual_days >= 0),
  -- What a vendor pays for one, where the lot costs less.
  vendor_unit_price bigint CHECK (vendor_unit_price > 0),
  PRIMARY KEY (snapshot_id, item_id, suffix_id),
  CONSTRAINT api_deals_expiry_window
    CHECK (expires_at > fetched_at AND expires_at <= fetched_at + interval '30 days')
);

CREATE INDEX api_deals_market_idx ON auctions.api_deals (market_id);
CREATE INDEX api_deals_expires_idx ON auctions.api_deals (expires_at);

CREATE TRIGGER api_deals_expiry_guard
  BEFORE INSERT OR UPDATE ON auctions.api_deals
  FOR EACH ROW EXECUTE FUNCTION auctions.api_expiry_guard();

CREATE VIEW auctions.live_api_deals AS
  SELECT * FROM auctions.api_deals WHERE expires_at > now();

-- What people watch. Personal: deleting the user deletes it.
CREATE TABLE auctions.watches (
  id                uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id           uuid NOT NULL REFERENCES public.users (id) ON DELETE CASCADE,
  market_id         smallint NOT NULL REFERENCES auctions.markets (id) ON DELETE CASCADE,
  item_id           integer NOT NULL CHECK (item_id > 0),
  -- NULL is the item in any variant.
  suffix_id         integer,
  -- The person's own number, in copper per unit. NULL: when it is a deal.
  target_unit_price bigint CHECK (target_unit_price > 0),
  created_at        timestamptz NOT NULL DEFAULT now(),
  UNIQUE NULLS NOT DISTINCT (user_id, market_id, item_id, suffix_id)
);

-- What a watch's owner has been shown: the variant and its lowest price that
-- qualified, and the time of the data it was in. A heads up is new only when
-- no row here explains it. Blizzard's prices, so the rows expire with the
-- snapshot they were read from.
CREATE TABLE auctions.api_watch_seen (
  watch_id   uuid NOT NULL REFERENCES auctions.watches (id) ON DELETE CASCADE,
  suffix_id  integer NOT NULL,
  unit_price bigint NOT NULL CHECK (unit_price > 0),
  data_at    timestamptz NOT NULL,
  fetched_at timestamptz NOT NULL,
  expires_at timestamptz NOT NULL,
  PRIMARY KEY (watch_id, suffix_id),
  CONSTRAINT api_watch_seen_expiry_window
    CHECK (expires_at > fetched_at AND expires_at <= fetched_at + interval '30 days')
);

CREATE INDEX api_watch_seen_expires_idx ON auctions.api_watch_seen (expires_at);

CREATE TRIGGER api_watch_seen_expiry_guard
  BEFORE INSERT OR UPDATE ON auctions.api_watch_seen
  FOR EACH ROW EXECUTE FUNCTION auctions.api_expiry_guard();

CREATE VIEW auctions.live_api_watch_seen AS
  SELECT * FROM auctions.api_watch_seen WHERE expires_at > now();

-- The purge covers both. Its result keeps its shape.
CREATE OR REPLACE FUNCTION auctions.purge_expired_api_data()
RETURNS TABLE (snapshots bigint, item_prices bigint, item_names bigint, price_levels bigint)
LANGUAGE plpgsql AS $$
DECLARE
  price_count    bigint;
  snapshot_count bigint;
  name_count     bigint;
  level_count    bigint;
BEGIN
  DELETE FROM auctions.api_deals WHERE expires_at <= now();
  DELETE FROM auctions.api_watch_seen WHERE expires_at <= now();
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
