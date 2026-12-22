-- What the game's own data says about items (ADR-011): every item's category,
-- and names for those Blizzard's API has no record of.
--
-- These three tables hold no Blizzard API data, so the 30-day rule does not
-- apply to them. Their whole content is packages/db/reference/<table>.tsv; the
-- migrate role loads a file when it changed. Nothing else writes to them.
-- Which source wins for an item is in packages/auctions/src/item-facts.ts.

-- The categories of the in-game auction house: item class and subclass.
CREATE TABLE auctions.game_item_categories (
  class_id    smallint NOT NULL CHECK (class_id >= 0),
  class       text NOT NULL CHECK (length(class) BETWEEN 1 AND 80),
  subclass_id smallint NOT NULL CHECK (subclass_id >= 0),
  subclass    text NOT NULL CHECK (length(subclass) BETWEEN 1 AND 80),
  -- The game leaves the subclass out of the tooltip ("Miscellaneous" on a ring).
  hidden      boolean NOT NULL,
  PRIMARY KEY (class_id, subclass_id)
);

CREATE TABLE auctions.game_items (
  item_id        integer PRIMARY KEY CHECK (item_id > 0),
  -- NULL when nobody can name it. Its category still counts.
  name           text CHECK (length(name) BETWEEN 1 AND 200),
  quality        smallint CHECK (quality BETWEEN 0 AND 7),
  class_id       smallint NOT NULL CHECK (class_id >= 0),
  subclass_id    smallint NOT NULL CHECK (subclass_id >= 0),
  -- Blizzard's code for where it is worn, as in api_item_names.
  inventory_type text NOT NULL CHECK (inventory_type ~ '^[A-Z0-9_]{1,40}$'),
  item_level     smallint CHECK (item_level >= 0),
  -- 0 when it needs none.
  required_level smallint CHECK (required_level >= 0),
  -- Where the name, quality and levels are from. The category and slot are
  -- always the game's.
  named_by       text CHECK (named_by IN ('game', 'allthethings')),
  CHECK ((name IS NULL) = (named_by IS NULL)),
  CHECK (name IS NOT NULL OR num_nonnulls(quality, item_level, required_level) = 0)
);

CREATE INDEX game_items_name_idx ON auctions.game_items USING gin (name gin_trgm_ops);

-- Random suffixes by bonus id: 12718 is "of the Eagle" on every item.
CREATE TABLE auctions.game_suffixes (
  suffix_id integer PRIMARY KEY CHECK (suffix_id > 0),
  name      text NOT NULL CHECK (length(name) BETWEEN 1 AND 80)
);
