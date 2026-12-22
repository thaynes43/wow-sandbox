-- What each person says about their trade skills (ADR-009): their professions
-- with skill, and the recipes they have beyond the ones every trainer teaches.
-- Personal: every read and write names the user, who comes from the session or
-- the agent's token, never from a request. Deleting the user deletes both.

CREATE SCHEMA crafting;

CREATE TABLE crafting.professions (
  user_id    uuid NOT NULL REFERENCES public.users (id) ON DELETE CASCADE,
  profession text NOT NULL CHECK (profession IN (
    'Alchemy', 'Blacksmithing', 'Cooking', 'Enchanting', 'Engineering', 'First Aid',
    'Fishing', 'Herbalism', 'Leatherworking', 'Mining', 'Skinning', 'Tailoring')),
  skill      smallint NOT NULL CHECK (skill BETWEEN 1 AND 300),
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (user_id, profession)
);

-- recipe_id is the spell id in packages/crafting's data file, so there is no
-- table to reference. Ids the file no longer has are ignored when read.
CREATE TABLE crafting.known_recipes (
  user_id   uuid NOT NULL REFERENCES public.users (id) ON DELETE CASCADE,
  recipe_id integer NOT NULL CHECK (recipe_id > 0),
  added_at  timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (user_id, recipe_id)
);
