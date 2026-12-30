# Deploying the site

What a deployment needs. Decisions and reasons are in [ADR-002](adr/002-site-stack-and-access.md).

## Image and roles

One image, `ghcr.io/thaynes43/wowforever`, tagged `main`, `sha-<short>` and, from a `v*` tag, the version. The container command picks the role; the exact commands are at the end of the [Dockerfile](../Dockerfile).

| Role | Runs as | Port | Health |
| --- | --- | --- | --- |
| `web` | Deployment (default command) | 3000 | `GET /api/health` |
| `mcp` | Deployment, `workingDir: /app/mcp` | set `PORT=8081` | `GET /healthz` |
| `migrate` | init container before `web` and `mcp`. Also loads the item lists when they changed (0.4 s, 118 MiB; [ADR-011](adr/011-item-names-from-the-game.md)) | | exits 0 |
| `purge` | CronJob, hourly. Blizzard data past its expiry, then ended sessions, tokens and unused agent registrations, then the record of gear uploads older than 30 days | | exits 0 |
| `feed` | CronJob (see below) | | exits 0; non-zero when a market failed |
| `seed` | one-off Job, optional (made-up sample data) | | exits 0 |
| `remove-uploads` | one-off Job when someone's uploads must go (see below) | | exits 0 |

Both long-running roles share one public origin. Route `PathPrefix(/mcp)` to the `mcp` service and everything else to `web`.

## Environment

| Variable | Roles | Secret | Value |
| --- | --- | --- | --- |
| `DATABASE_URL` | all | yes | `postgres://<user>:<password>@<host>:5432/<db>` (Postgres 16) |
| `SITE_URL` | web, mcp | no | `https://wowforever.haynesnetwork.com`; an origin, no path, https in production |
| `AUTH_SECRET` | web | yes | at least 32 random characters. Signs sessions, and encrypts the stored Authentik refresh tokens and the key that signs alerts; changing it signs everyone out, turns alerts off on every device and ends the PCs that send files by themselves |
| `AUTH_ALLOWED_GROUP` | web | no | the value the `groups` claim must contain: `wowforever`, which the provider's scope mapping adds for everyone. It is not an Authentik group. No default: unset means nobody gets in |
| `OIDC_ISSUER` | web | no | `https://authentik.haynesnetwork.com/application/o/wowforever/` |
| `OIDC_CLIENT_ID` | web | no | `wowforever` |
| `OIDC_CLIENT_SECRET` | web | yes | the Authentik provider's client secret |
| `PORT` | web, mcp | no | 3000 for web (image default), 8081 for mcp |
| `HOSTNAME` | web | no | `0.0.0.0` (image default) |
| `NODE_ENV` | all | no | `production` (image default). Keeps the development issuer out |
| `FEED_HOUSES` | feed | no | each market's Blizzard auction house id: `us-normal-alliance=<id>`, comma-separated for more. No default; a missing or malformed value stops the run |
| `BLIZZARD_CLIENT_ID`, `BLIZZARD_CLIENT_SECRET` | feed | yes | the Blizzard API client. Give them to the `feed` role only |
| `FEED_MIN_LISTINGS`, `FEED_MIN_RATIO`, `FEED_RATIO_GRACE_HOURS`, `FEED_NAME_BUDGET`, `FEED_NAME_PAUSE_MS` | feed | no | optional: the minimum auctions and the minimum commodities (each, default 1000), the share of the last snapshot required (0.5), how many hours older than the new data the last snapshot may be before a lasting drop is accepted (3), items to look up per run (2500) and the pause between lookups in ms (50). See [ADR-003](adr/003-blizzard-auction-feed.md) and [ADR-005](adr/005-item-details.md) |

If any `web` variable is missing or invalid, the site starts, logs which ones, and refuses every sign-in.

The site can start before Authentik does. Sign-in works from the moment Authentik answers, without a restart; until then each attempt logs `[auth] authentik_unavailable`.

## Authentik

One OAuth2/OpenID provider and one application, slug `wowforever`:

- Client type confidential, client id `wowforever`.
- Redirect URI, strict: `https://wowforever.haynesnetwork.com/api/auth/callback/authentik`.
- Grant types: `authorization_code` and `refresh_token`. The site re-checks membership with the refresh token every five minutes, so without this grant members are signed out every five minutes.
- Scope mappings: the managed `openid`, `profile`, `email` and `offline_access` mappings, plus a `profile`-scope mapping that returns `{"groups": ["wowforever"]}`. Authentik merges it with the managed `profile` mapping, so every account's `groups` claim carries `wowforever`.
- Signing key: an RSA key (the ID token is verified against the provider's JWKS). Subject mode: user UUID. Include claims in the ID token.
- Access code validity 1 minute, access token 5 minutes, refresh token 30 days (an idle member signs in again after this).
- No policy binding and no group: anyone who can sign in to Authentik may use the site, a Plex login included.
- To shut one person out, deactivate their Authentik account. Within five minutes the site's re-check gets `invalid_grant` and ends their web sessions and agent tokens.

## Scan uploads

Members and their agents send Auctioneer exports to the `web` role, at `/auctions/upload/*` ([ADR-008](adr/008-export-uploads-and-records.md)). There is nothing to configure. The path to `web` must allow:

- **Body size:** 100 MB, Cloudflare's limit per request on its Free and Pro plans. The page compresses first: 300,000 listings are about 64 MB of text and 8 MB compressed. Do not put a buffering or body-limit middleware in front.
- **Time:** no read timeout below 10 minutes at the ingress (Traefik v3 defaults `respondingTimeouts.readTimeout` to 60 seconds). The answer follows the last byte within seconds, well inside Cloudflare's 125 seconds.
- **Memory:** with uploads of 300,000 listings the `web` process peaked at 370 MB for one at a time and 503 MB for two at once, the most it accepts, so its 1 GiB limit is enough.
- **Database:** a scan adds roughly 20,000 permanent rows.

Requests that are refused are read to the end before they are answered, within limits, because the proxies lose an answer that comes earlier (ADR-008 decision 1). A 502 on a large upload therefore means that a limit was reached, or that something new answers early.

Agents that were connected before the `upload` or the `personal` scope existed keep reading. To upload, or to change a watchlist or professions ([ADR-010](adr/010-deals-and-watchlist.md)), their owner connects them again.

To remove everything one person uploaded: `workingDir: /app/auctions`, command `["/sbin/tini","--","node","--import","tsx","src/scripts/remove-uploads.ts","--email","<address>"]`. It only reports what would go until `--yes` is added.

Logs are `[uploads]` lines with ids, counts and reasons. They never carry a link, a name or anything read from a file.

## Gear uploads

Members and their agents also send the GearLedger addon's file, at `/gear/upload/*` ([ADR-015](adr/015-gear.md)). There is nothing to configure, and the path needs less than a scan does: at most 10 MB, usually under 1 MB of plain text. The largest file adds about 20 MB to the `web` process for under a second. A person's gear replaces itself, so the tables do not grow with uploads: about 300 rows per character.

Logs are `[uploads]` lines with `"section":"gear"`, ids, counts and reasons, never a name.

## Automatic uploads

People's Windows PCs send both files by themselves ([ADR-016](adr/016-automatic-uploads.md)). There is nothing to configure. The path to `web` must allow:

- **No challenge:** `/uploads/pc.ps1`, `/uploads/pc`, `/gear/upload/pc` and `/auctions/upload/pc` are asked by a script, not a browser. A bot check in front of them stops the uploads.
- **The `Authorization` header** carries the PC's key. It must reach `web` and must not be written to access logs (Traefik drops it from them by default).
- `/uploads/pc.ps1` is public, as the source is. Do not cache it past a release: script and site fit together.

`web` asks Authentik about everyone who has a PC once a day. Logs are the `[uploads]` lines of each section, and `pc.set_up` with the PC's id.

## Alerts

The `web` role sends alerts to phones and desktops ([ADR-012](adr/012-alerts.md)). There is nothing to configure: it makes its own key pair in the database. It needs outbound https to the push services: `fcm.googleapis.com`, `*.push.services.mozilla.com`, `*.push.apple.com` and `*.notify.windows.com`.

Two `web` processes can run side by side during a release; each message still goes out once. Logs are `[alerts]` lines with ids, counts and the service's host and answer, never an item, a name or an address.

## The Blizzard feed

The `feed` role ([ADR-003](adr/003-blizzard-auction-feed.md)) fetches each configured market's auction house from Blizzard and stores a per-item summary that expires within 30 days. It also looks up what items do ([ADR-005](adr/005-item-details.md)), those the favor page shows first, then those the crafting page shows, then those people own. Run it as a CronJob:

New auction snapshots expire 29 days and 12 hours after fetch ([ADR-019](adr/019-price-expiry.md)). Older snapshots retain their original expiry. Check the hourly purge promptly after any failure because only 12 hours separate expiry from the 30-day limit. At one fresh update an hour this is about 708 snapshots per market, with only the newest price levels and item totals retained. Allow for the larger price history and the cost of the usual-price query over 14 days of hourly observations; the earlier storage estimate in ADR-003 was about 3 GB for one market over 30 days, not a measurement of today's database.

- `workingDir: /app/auctions` (it holds `apps/jobs`; the path stays for the deployed jobs), command `["/sbin/tini","--","node","--import","tsx","src/scripts/feed.ts"]`.
- `concurrencyPolicy: Forbid` and `activeDeadlineSeconds: 900`; a run takes a few seconds, plus up to ten minutes of paced item lookups.
- Resources: request 256Mi, limit 512Mi. Parsing and summarising the busiest Alliance house (141,206 auctions and 98,204 commodities, 23 MB of JSON) peaked at 168 MiB on 2026-12-22.
- Schedule: `25 * * * *`. On 2026-12-22 the houses' `Last-Modified` moved from 19:15:56 to 20:15:56 UTC and did not change at four conditional checks in between, so Blizzard updates hourly at about 16 minutes past the hour. The run comes nine minutes later. A run that finds nothing new costs two conditional requests and writes nothing, so a shift in Blizzard's timing costs at most an hour of delay.
- Exit codes: 0 when every market was written or unchanged, 1 when one failed (the last good data stays), 2 for configuration errors.
- After each snapshot it looks for deals ([ADR-010](adr/010-deals-and-watchlist.md)), which takes under a second. If only that fails, the prices are in, the log says `feed.deals_failed`, and the run exits 1.
- Logs are JSON lines (`feed.snapshot`, `feed.deals`, `feed.unchanged`, `feed.failed`, `feed.ratio_override`, `feed.bad_last_modified`, `feed.names`, `feed.multi_bonus`, `feed.done` with `peakRssMiB`) and never carry the key or the token. `feed.names` counts the items looked up, with `stoppedBy` when it ended early (`time` is normal in the first runs). It also looks up the items people own; `feed.gear_items_failed` means that it could not read which ones, and only that is missing from the run. `feed.ratio_override` means a lasting drop in listings was accepted (ADR-003 decision 11).
