-- PCs that send the game's files by themselves (ADR-016). Site-wide, like the
-- devices of 0012: it knows a person's PCs and nothing about what they send.
--
-- A row starts with a setup code that works once and for a few minutes. The
-- script on the PC trades it for a key. Both are random and kept only as
-- SHA-256, so the table gives nobody access. Removing the row ends the PC's
-- access at once; so does losing access to the site.
CREATE TABLE upload_pcs (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id         uuid NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  -- What its owner calls it.
  name            text NOT NULL CHECK (length(name) BETWEEN 1 AND 40),
  -- Where its auction scans go, chosen at setup. The auctions section knows the markets.
  market_slug     text NOT NULL CHECK (market_slug ~ '^[a-z0-9-]{1,64}$'),
  code_hash       text UNIQUE CHECK (length(code_hash) = 64),
  code_expires_at timestamptz,
  key_hash        text UNIQUE CHECK (length(key_hash) = 64),
  -- Of the script on the PC, as it says itself.
  script_version  integer CHECK (script_version BETWEEN 1 AND 9999),
  created_at      timestamptz NOT NULL DEFAULT now(),
  set_up_at       timestamptz,
  last_sent_at    timestamptz,
  CHECK ((code_hash IS NULL) = (code_expires_at IS NULL)),
  CHECK ((key_hash IS NULL) = (set_up_at IS NULL)),
  -- Either waiting for its setup or set up.
  CHECK (num_nonnulls(code_hash, key_hash) = 1)
);

CREATE INDEX upload_pcs_user_idx ON upload_pcs (user_id);

-- An upload says which way it came, and from which PC while that still exists.
ALTER TABLE auctions.uploads
  DROP CONSTRAINT uploads_via_check,
  ADD CONSTRAINT uploads_via_check CHECK (via IN ('site', 'link', 'pc')),
  ADD COLUMN pc_id uuid REFERENCES public.upload_pcs (id) ON DELETE SET NULL,
  ADD CONSTRAINT uploads_pc_check CHECK (pc_id IS NULL OR via = 'pc');
CREATE INDEX uploads_pc_idx ON auctions.uploads (pc_id, created_at DESC) WHERE pc_id IS NOT NULL;

ALTER TABLE gear.uploads
  DROP CONSTRAINT uploads_via_check,
  ADD CONSTRAINT uploads_via_check CHECK (via IN ('site', 'link', 'pc')),
  ADD COLUMN pc_id uuid REFERENCES public.upload_pcs (id) ON DELETE SET NULL,
  ADD CONSTRAINT uploads_pc_check CHECK (pc_id IS NULL OR via = 'pc');
CREATE INDEX uploads_pc_idx ON gear.uploads (pc_id, created_at DESC) WHERE pc_id IS NOT NULL;
