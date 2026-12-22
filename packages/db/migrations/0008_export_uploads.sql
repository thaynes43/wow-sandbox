-- Uploaded Auctioneer exports, permanent history and records (ADR-008).
--
-- A scan is complete or partial. Only complete scans are history: records,
-- charts and scan counts read complete scans, and a partial one is kept only
-- while it is a market's newest scan.

ALTER TABLE auctions.scans
  ADD COLUMN complete boolean NOT NULL DEFAULT true,
  -- Listings summarised, for the upload's report.
  ADD COLUMN listings integer CHECK (listings >= 0);

-- The second-cheapest auction's unit buyout (NULL when fewer than two auctions
-- have a buyout), and when the variant was last seen if a later search
-- refreshed it after the scan. Both feed the record rule.
ALTER TABLE auctions.scan_item_summaries
  ADD COLUMN second_unit_buyout bigint CHECK (second_unit_buyout > 0),
  ADD COLUMN seen_at timestamptz,
  ADD CONSTRAINT scan_item_summaries_second_check
    CHECK (second_unit_buyout IS NULL OR second_unit_buyout >= min_unit_buyout);

-- A row in auctions.items means the item has a name we own. An upload can list
-- items whose name it may not set, so a variant no longer needs one.
ALTER TABLE auctions.item_variants
  DROP CONSTRAINT item_variants_item_id_fkey,
  ADD CONSTRAINT item_variants_item_id_check CHECK (item_id > 0);

-- A suffix has the same name on every item, so any variant that has it can
-- name the others.
CREATE INDEX item_variants_suffix_name_idx
  ON auctions.item_variants (suffix_id) WHERE suffix_name IS NOT NULL;

-- Every upload: who, when, how, and what came of it. The file itself is never
-- stored. A row starts as 'waiting' when it is a one-time link that has not
-- been used, and as 'reading' otherwise.
CREATE TABLE auctions.uploads (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id         uuid NOT NULL REFERENCES public.users (id) ON DELETE CASCADE,
  via             text NOT NULL CHECK (via IN ('site', 'link')),
  -- The market the uploader chose.
  market_slug     text NOT NULL CHECK (market_slug ~ '^[a-z0-9-]{1,64}$'),
  link_hash       text UNIQUE,
  link_expires_at timestamptz,
  status          text NOT NULL
    CHECK (status IN ('waiting', 'reading', 'stored', 'duplicate', 'held', 'refused', 'failed', 'removed')),
  -- A short code and one line for people. Never anything read from the file.
  reason          text CHECK (length(reason) <= 60),
  message         text CHECK (length(message) <= 300),
  scan_id         bigint REFERENCES auctions.scans (id) ON DELETE SET NULL,
  scanned_at      timestamptz,
  complete        boolean,
  listings        integer CHECK (listings >= 0),
  items           integer CHECK (items >= 0),
  names_added     integer CHECK (names_added >= 0),
  -- Listings left out, by reason.
  skipped         jsonb NOT NULL DEFAULT '{}',
  created_at      timestamptz NOT NULL DEFAULT now(),
  started_at      timestamptz,
  finished_at     timestamptz,
  CHECK ((via = 'link') = (link_hash IS NOT NULL)),
  CHECK ((link_hash IS NULL) = (link_expires_at IS NULL)),
  CHECK (status <> 'waiting' OR via = 'link')
);

CREATE INDEX uploads_user_idx ON auctions.uploads (user_id, created_at DESC);
CREATE INDEX uploads_scan_idx ON auctions.uploads (scan_id);

-- What each person's uploads call an item or a suffix. The name shown is the
-- one most people report, the oldest report on a tie, so one upload cannot
-- rename what others have named, and removing a person removes their say.
CREATE TABLE auctions.name_reports (
  kind        text NOT NULL CHECK (kind IN ('item', 'suffix')),
  ref_id      integer NOT NULL CHECK (ref_id > 0),
  user_id     uuid NOT NULL REFERENCES public.users (id) ON DELETE CASCADE,
  name        text NOT NULL CHECK (length(name) BETWEEN 1 AND 80),
  quality     smallint CHECK (quality BETWEEN 0 AND 7),
  reported_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (kind, ref_id, user_id)
);

CREATE INDEX name_reports_user_idx ON auctions.name_reports (user_id);
