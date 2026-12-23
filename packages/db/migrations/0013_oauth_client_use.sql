-- When an agent last got a token with a registration, so that the purge can tell
-- an abandoned one from one in use (ADR-002). Null: never.
ALTER TABLE oauth_client ADD COLUMN last_used_at timestamptz;

-- Tokens are deleted now, and each deletion looks for tokens that came after it.
CREATE INDEX oauth_refresh_token_parent_idx ON oauth_refresh_token (parent_id);
