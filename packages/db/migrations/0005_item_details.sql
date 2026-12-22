-- What items do (ADR-005). Blizzard's item endpoint gives an item's name and
-- its whole tooltip in one answer, so the details live in the row that already
-- holds the name. The two cannot drift apart or expire apart, and the expiry
-- guard, the 30-day limit and the purge of 0004 cover both.
--
-- `details` is the feed's parsed, bounded shape (packages/auctions/src/details.ts),
-- never Blizzard's record. `details_version` is the shape's version: a row
-- without it (a name stored before this migration) or with an older one is
-- fetched again first.
ALTER TABLE auctions.api_item_names
  ADD COLUMN item_class_id    smallint CHECK (item_class_id >= 0),
  ADD COLUMN item_class       text CHECK (length(item_class) BETWEEN 1 AND 80),
  ADD COLUMN item_subclass_id smallint CHECK (item_subclass_id >= 0),
  ADD COLUMN item_subclass    text CHECK (length(item_subclass) BETWEEN 1 AND 80),
  -- Blizzard's code for where it is worn: FEET, TWOHWEAPON, NON_EQUIP.
  ADD COLUMN inventory_type   text CHECK (inventory_type ~ '^[A-Z0-9_]{1,40}$'),
  ADD COLUMN item_level       smallint CHECK (item_level >= 0),
  ADD COLUMN required_level   smallint CHECK (required_level >= 0),
  ADD COLUMN details          jsonb,
  ADD COLUMN details_version  smallint CHECK (details_version > 0),
  ADD CONSTRAINT api_item_names_details_whole
    CHECK ((details IS NULL) = (details_version IS NULL)),
  ADD CONSTRAINT api_item_names_details_found
    CHECK (found OR details IS NULL),
  ADD CONSTRAINT api_item_names_details_bounded
    CHECK (details IS NULL OR (jsonb_typeof(details) = 'object' AND length(details::text) <= 100000)),
  ADD CONSTRAINT api_item_names_category_with_details
    CHECK (details IS NOT NULL OR num_nonnulls(item_class_id, item_class, item_subclass_id, item_subclass,
                                               inventory_type, item_level, required_level) = 0);

CREATE INDEX api_item_names_class_idx ON auctions.api_item_names (item_class_id, item_subclass_id);
CREATE INDEX api_item_names_inventory_type_idx ON auctions.api_item_names (inventory_type);
CREATE INDEX api_item_names_item_level_idx ON auctions.api_item_names (item_level);
CREATE INDEX api_item_names_required_level_idx ON auctions.api_item_names (required_level);

-- Every live item Blizzard has a record for, with its category and details.
-- An item without a row here has no record or has not been looked up yet, so
-- lists of items must LEFT JOIN it.
CREATE VIEW auctions.live_api_item_details AS
  SELECT item_id, name, quality, item_class_id, item_class, item_subclass_id, item_subclass,
         inventory_type, item_level, required_level, details, details_version, fetched_at, expires_at
    FROM auctions.api_item_names
   WHERE found AND details IS NOT NULL AND expires_at > now();
