-- What people's characters wear and own (ADR-015), as the GearLedger addon
-- recorded it. Only the latest state, no history.
--
-- Personal: every read and write names the user, who comes from the session or
-- the agent's token, never from a request. user_id is on every table that hangs
-- off a character, and the composite keys make sure it is always the
-- character's own. Deleting the user deletes everything.

CREATE SCHEMA gear;

-- One game account of a person. The file does not say which account it is from;
-- characters that were in one file together belong to one account.
CREATE TABLE gear.accounts (
  id         uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id    uuid NOT NULL REFERENCES public.users (id) ON DELETE CASCADE,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (id, user_id)
);

CREATE INDEX accounts_user_idx ON gear.accounts (user_id);

CREATE TABLE gear.characters (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id     uuid NOT NULL,
  account_id  uuid NOT NULL,
  -- The game's own id of the character, which survives a rename. Two people may
  -- both send the same one; each has a row of their own. Never shown.
  guid        text NOT NULL CHECK (guid ~ '^Player-[0-9]{1,10}-[0-9A-F]{4,16}$'),
  name        text CHECK (length(name) BETWEEN 1 AND 40),
  surname     text CHECK (length(surname) BETWEEN 1 AND 40),
  -- The game's word: PALADIN.
  class       text CHECK (class ~ '^[A-Z]{2,30}$'),
  race        text CHECK (length(race) BETWEEN 1 AND 40),
  faction     text CHECK (length(faction) BETWEEN 1 AND 40),
  level       smallint CHECK (level > 0),
  money       bigint CHECK (money >= 0),
  spec_count  smallint CHECK (spec_count BETWEEN 1 AND 2),
  active_spec smallint CHECK (active_spec BETWEEN 1 AND 2),
  -- When the character was last played with the addon on. The columns above are
  -- as of then.
  seen_at     timestamptz NOT NULL,
  -- The person's choice of main spec. NULL: not chosen, so the game's primary (1).
  main_group  smallint CHECK (main_group BETWEEN 1 AND 2),
  UNIQUE (user_id, guid),
  UNIQUE (id, user_id),
  FOREIGN KEY (account_id, user_id) REFERENCES gear.accounts (id, user_id) ON DELETE CASCADE
);

CREATE INDEX characters_account_idx ON gear.characters (account_id);

CREATE TABLE gear.specs (
  character_id uuid NOT NULL,
  user_id      uuid NOT NULL,
  spec_group   smallint NOT NULL CHECK (spec_group BETWEEN 1 AND 2),
  -- [{ "name": "Holy", "points": 31 }, …]. NULL until seen.
  trees        jsonb CHECK (jsonb_typeof(trees) = 'array' AND length(trees::text) <= 2000),
  -- The person's choice: one of the game's equipment sets, by name, in place of
  -- the gear last worn. The game reuses a deleted set's number, so the name it is.
  set_name     text CHECK (length(set_name) BETWEEN 1 AND 60),
  PRIMARY KEY (character_id, spec_group),
  FOREIGN KEY (character_id, user_id) REFERENCES gear.characters (id, user_id) ON DELETE CASCADE
);

-- What was seen together, with its own time. A newer one replaces it whole. No
-- row means never seen, which is not the same as empty.
CREATE TABLE gear.parts (
  id           bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  user_id      uuid NOT NULL,
  character_id uuid,
  -- Only the account bank belongs to the account.
  account_id   uuid,
  kind         text NOT NULL CHECK (kind IN ('equipped', 'bags', 'bank', 'account_bank', 'worn', 'sets')),
  -- 'worn' is the gear last worn in this talent spec; 0 for everything else.
  spec_group   smallint NOT NULL DEFAULT 0 CHECK (spec_group BETWEEN 0 AND 2),
  seen_at      timestamptz NOT NULL,
  stored_at    timestamptz NOT NULL DEFAULT now(),
  CHECK (num_nonnulls(character_id, account_id) = 1),
  CHECK ((kind = 'account_bank') = (account_id IS NOT NULL)),
  CHECK ((kind = 'worn') = (spec_group > 0)),
  CONSTRAINT parts_one_of_each UNIQUE NULLS NOT DISTINCT (character_id, account_id, kind, spec_group),
  FOREIGN KEY (character_id, user_id) REFERENCES gear.characters (id, user_id) ON DELETE CASCADE,
  FOREIGN KEY (account_id, user_id) REFERENCES gear.accounts (id, user_id) ON DELETE CASCADE
);

CREATE INDEX parts_user_idx ON gear.parts (user_id);
CREATE INDEX parts_account_idx ON gear.parts (account_id);

-- The bags and bank tabs of a part, by the game's number (Enum.BagIndex).
CREATE TABLE gear.containers (
  part_id   bigint NOT NULL REFERENCES gear.parts (id) ON DELETE CASCADE,
  container smallint NOT NULL,
  slots     smallint NOT NULL CHECK (slots >= 0),
  PRIMARY KEY (part_id, container)
);

-- The game's equipment sets in a 'sets' part.
CREATE TABLE gear.sets (
  part_id bigint NOT NULL REFERENCES gear.parts (id) ON DELETE CASCADE,
  set_id  integer NOT NULL,
  name    text NOT NULL CHECK (length(name) BETWEEN 1 AND 60),
  -- Equipment slots the set leaves as they are.
  ignored smallint[] NOT NULL DEFAULT '{}',
  PRIMARY KEY (part_id, set_id)
);

CREATE TABLE gear.items (
  part_id   bigint NOT NULL REFERENCES gear.parts (id) ON DELETE CASCADE,
  -- In bags and banks the bag or tab, in 'sets' the set, else 0.
  container integer NOT NULL,
  -- In bags and banks the place in the bag, with 0 for the bag itself. Else the
  -- equipment slot, where 0 is ammo.
  slot      smallint NOT NULL CHECK (slot >= 0),
  item_id   integer NOT NULL CHECK (item_id > 0),
  enchant_id integer CHECK (enchant_id > 0),
  gem_ids   integer[] NOT NULL DEFAULT '{}',
  bonus_ids integer[] NOT NULL DEFAULT '{}',
  count     integer NOT NULL DEFAULT 1 CHECK (count > 0),
  -- NULL where the addon does not say: only bags and banks do.
  bound     boolean,
  -- False when only the item is known, not its enchant, gems and suffix: the
  -- game had not loaded it, or could not find it for a set.
  link_known boolean NOT NULL DEFAULT true,
  PRIMARY KEY (part_id, container, slot)
);

CREATE INDEX items_item_idx ON gear.items (item_id);

-- What people own and where it is. 'worn' and 'sets' only point at such items,
-- so they are not in here.
CREATE VIEW gear.owned_items AS
  SELECT p.user_id, p.character_id, p.account_id, p.kind AS place, i.*
    FROM gear.items i
    JOIN gear.parts p ON p.id = i.part_id
   WHERE p.kind IN ('equipped', 'bags', 'bank', 'account_bank');

-- Every upload: who, when, how, and what came of it, as auctions.uploads. The
-- file itself is never stored.
CREATE TABLE gear.uploads (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id         uuid NOT NULL REFERENCES public.users (id) ON DELETE CASCADE,
  via             text NOT NULL CHECK (via IN ('site', 'link')),
  link_hash       text UNIQUE,
  link_expires_at timestamptz,
  status          text NOT NULL CHECK (status IN ('waiting', 'reading', 'stored', 'unchanged', 'refused', 'failed')),
  -- A short code and one line for people. Never anything read from the file.
  reason          text CHECK (length(reason) <= 60),
  message         text CHECK (length(message) <= 300),
  -- When the game wrote the file.
  saved_at        timestamptz,
  -- Characters in the file, parts that were newer than the stored ones, and the
  -- items in those.
  characters      integer CHECK (characters >= 0),
  parts           integer CHECK (parts >= 0),
  items           integer CHECK (items >= 0),
  -- Entries that could not be read and were left out.
  skipped         integer CHECK (skipped >= 0),
  created_at      timestamptz NOT NULL DEFAULT now(),
  started_at      timestamptz,
  finished_at     timestamptz,
  CHECK ((via = 'link') = (link_hash IS NOT NULL)),
  CHECK ((link_hash IS NULL) = (link_expires_at IS NULL)),
  CHECK (status <> 'waiting' OR via = 'link')
);

CREATE INDEX uploads_user_idx ON gear.uploads (user_id, created_at DESC);

-- What enchants are called, from the game's own tables (ADR-011). Its whole
-- content is packages/db/reference/gear.game_enchants.tsv.
CREATE TABLE gear.game_enchants (
  enchant_id integer PRIMARY KEY CHECK (enchant_id > 0),
  name       text NOT NULL CHECK (length(name) BETWEEN 1 AND 120)
);
