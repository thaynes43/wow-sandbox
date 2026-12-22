-- The app's own OAuth 2.1 authorization server for MCP clients (ADR-002),
-- ported from Cigar Journal. Every token, code and client secret is stored only
-- as a SHA-256 hash.

CREATE TABLE oauth_client (
  id                         uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  client_id                  text NOT NULL UNIQUE,
  client_secret_hash         text,
  client_name                text,
  redirect_uris              jsonb NOT NULL,
  grant_types                jsonb NOT NULL,
  response_types             jsonb NOT NULL,
  scope                      text,
  token_endpoint_auth_method text NOT NULL DEFAULT 'none',
  created_at                 timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE oauth_authorization (
  id                    uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  client_id             text NOT NULL REFERENCES oauth_client (client_id) ON DELETE CASCADE,
  user_id               uuid NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  redirect_uri          text NOT NULL,
  scopes                jsonb NOT NULL,
  resource              text NOT NULL,
  state                 text,
  code_challenge        text NOT NULL,
  code_challenge_method text NOT NULL,
  expires_at            timestamptz NOT NULL,
  created_at            timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX oauth_authorization_expires_idx ON oauth_authorization (expires_at);

CREATE TABLE oauth_authorization_code (
  id                    uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  code_hash             text NOT NULL UNIQUE,
  client_id             text NOT NULL REFERENCES oauth_client (client_id) ON DELETE CASCADE,
  user_id               uuid NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  redirect_uri          text NOT NULL,
  scopes                jsonb NOT NULL,
  resource              text NOT NULL,
  code_challenge        text NOT NULL,
  code_challenge_method text NOT NULL,
  expires_at            timestamptz NOT NULL,
  consumed_at           timestamptz,
  -- The token family this code issued; a replayed code revokes it.
  family_id             uuid,
  created_at            timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE oauth_refresh_token (
  id         uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  token_hash text NOT NULL UNIQUE,
  family_id  uuid NOT NULL,
  parent_id  uuid REFERENCES oauth_refresh_token (id) ON DELETE SET NULL,
  client_id  text NOT NULL REFERENCES oauth_client (client_id) ON DELETE CASCADE,
  user_id    uuid NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  scopes     jsonb NOT NULL,
  resource   text NOT NULL,
  expires_at timestamptz NOT NULL,
  rotated_at timestamptz,
  revoked_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX oauth_refresh_token_family_idx ON oauth_refresh_token (family_id);
CREATE INDEX oauth_refresh_token_user_idx ON oauth_refresh_token (user_id);

CREATE TABLE oauth_access_token (
  id         uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  token_hash text NOT NULL UNIQUE,
  family_id  uuid NOT NULL,
  client_id  text NOT NULL REFERENCES oauth_client (client_id) ON DELETE CASCADE,
  user_id    uuid NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  scopes     jsonb NOT NULL,
  resource   text NOT NULL,
  expires_at timestamptz NOT NULL,
  revoked_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX oauth_access_token_family_idx ON oauth_access_token (family_id);
CREATE INDEX oauth_access_token_user_idx ON oauth_access_token (user_id);
CREATE INDEX oauth_access_token_expires_idx ON oauth_access_token (expires_at);
