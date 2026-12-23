-- Alerts to phones and desktops (ADR-012): Web Push from our own site.
--
-- The alert_* tables are site-wide, like the sign-in tables: they know devices,
-- quiet hours and how many messages went out, and nothing about what a message
-- was for. What is worth an alert belongs to a section; for the watchlist that
-- is auctions.api_watch_alerted at the end.

-- The site's own key pair (RFC 8292). The web role makes it the first time
-- someone turns alerts on, so nobody has to copy a secret. The private half is
-- encrypted with a key derived from AUTH_SECRET, which only the web role has:
-- every role shares one database login, so the table alone protects nothing.
CREATE TABLE alert_keys (
  id          smallint PRIMARY KEY DEFAULT 1 CHECK (id = 1),
  public_key  text NOT NULL CHECK (length(public_key) = 87),
  private_key text NOT NULL,
  created_at  timestamptz NOT NULL DEFAULT now()
);

-- A browser that asked for alerts. The endpoint is an address at its push
-- service, made by the browser and so checked before it is stored and again
-- before it is used. One browser belongs to one person: whoever turned alerts
-- on last.
CREATE TABLE alert_devices (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id       uuid NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  endpoint      text NOT NULL UNIQUE CHECK (endpoint LIKE 'https://%' AND length(endpoint) <= 1000),
  -- The browser's public key and shared secret, for encrypting to it (RFC 8291).
  p256dh        text NOT NULL CHECK (length(p256dh) = 87),
  auth          text NOT NULL CHECK (length(auth) = 22),
  label         text NOT NULL CHECK (length(label) BETWEEN 1 AND 60),
  created_at    timestamptz NOT NULL DEFAULT now(),
  last_sent_at  timestamptz,
  last_test_at  timestamptz,
  -- Since when every message to it has failed, and the last time one did.
  failing_since  timestamptz,
  last_failed_at timestamptz,
  CHECK ((failing_since IS NULL) = (last_failed_at IS NULL))
);

CREATE INDEX alert_devices_user_idx ON alert_devices (user_id);

-- When a person wants to be left alone. Times are minutes of their own day.
CREATE TABLE alert_settings (
  user_id     uuid PRIMARY KEY REFERENCES users (id) ON DELETE CASCADE,
  time_zone   text NOT NULL CHECK (length(time_zone) BETWEEN 1 AND 64),
  quiet_from  smallint NOT NULL CHECK (quiet_from BETWEEN 0 AND 1439),
  quiet_to    smallint NOT NULL CHECK (quiet_to BETWEEN 0 AND 1439),
  daily_limit smallint NOT NULL CHECK (daily_limit BETWEEN 1 AND 20)
);

-- One row per message, for the daily limit. It says nothing about what was in it.
CREATE TABLE alert_messages (
  id      uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  -- The person's own calendar day.
  day     date NOT NULL,
  sent_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX alert_messages_user_idx ON alert_messages (user_id, day);

-- What a person has been alerted to, so no listing is told twice. It is
-- written before the message goes out, and goes with the message when that
-- could not be delivered to any device. Blizzard's prices, so the rules of 0003
-- apply, as for auctions.api_watch_seen.
CREATE TABLE auctions.api_watch_alerted (
  watch_id   uuid NOT NULL REFERENCES auctions.watches (id) ON DELETE CASCADE,
  suffix_id  integer NOT NULL,
  message_id uuid NOT NULL REFERENCES public.alert_messages (id) ON DELETE CASCADE,
  unit_price bigint NOT NULL CHECK (unit_price > 0),
  data_at    timestamptz NOT NULL,
  fetched_at timestamptz NOT NULL,
  expires_at timestamptz NOT NULL,
  PRIMARY KEY (watch_id, suffix_id, message_id),
  CONSTRAINT api_watch_alerted_expiry_window
    CHECK (expires_at > fetched_at AND expires_at <= fetched_at + interval '30 days')
);

CREATE INDEX api_watch_alerted_expires_idx ON auctions.api_watch_alerted (expires_at);
CREATE INDEX api_watch_alerted_message_idx ON auctions.api_watch_alerted (message_id);

CREATE TRIGGER api_watch_alerted_expiry_guard
  BEFORE INSERT OR UPDATE ON auctions.api_watch_alerted
  FOR EACH ROW EXECUTE FUNCTION auctions.api_expiry_guard();

CREATE VIEW auctions.live_api_watch_alerted AS
  SELECT * FROM auctions.api_watch_alerted WHERE expires_at > now();

-- The purge covers it too. Its result keeps its shape.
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
  DELETE FROM auctions.api_watch_alerted WHERE expires_at <= now();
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
