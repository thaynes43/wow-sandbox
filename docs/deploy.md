# Deploying the site

What a deployment needs. Decisions and reasons are in [ADR-002](adr/002-site-stack-and-access.md).

## Image and roles

One image, `ghcr.io/thaynes43/wowforever`, tagged `main`, `sha-<short>` and, from a `v*` tag, the version. The container command picks the role; the exact commands are at the end of the [Dockerfile](../Dockerfile).

| Role | Runs as | Port | Health |
| --- | --- | --- | --- |
| `web` | Deployment (default command) | 3000 | `GET /api/health` |
| `mcp` | Deployment, `workingDir: /app/mcp` | set `PORT=8081` | `GET /healthz` |
| `migrate` | init container before `web` and `mcp` | | exits 0 |
| `purge` | CronJob, hourly | | exits 0 |
| `seed` | one-off Job, optional (made-up sample data) | | exits 0 |

Both long-running roles share one public origin. Route `PathPrefix(/mcp)` to the `mcp` service and everything else to `web`.

## Environment

| Variable | Roles | Secret | Value |
| --- | --- | --- | --- |
| `DATABASE_URL` | all | yes | `postgres://<user>:<password>@<host>:5432/<db>` (Postgres 16) |
| `SITE_URL` | web, mcp | no | `https://wowforever.haynesnetwork.com`; an origin, no path, https in production |
| `AUTH_SECRET` | web | yes | at least 32 random characters. Signs sessions and encrypts the stored Authentik refresh tokens; changing it signs everyone out |
| `AUTH_ALLOWED_GROUP` | web | no | the value the `groups` claim must contain: `wowforever`, which the provider's scope mapping adds for everyone. It is not an Authentik group. No default: unset means nobody gets in |
| `OIDC_ISSUER` | web | no | `https://authentik.haynesnetwork.com/application/o/wowforever/` |
| `OIDC_CLIENT_ID` | web | no | `wowforever` |
| `OIDC_CLIENT_SECRET` | web | yes | the Authentik provider's client secret |
| `PORT` | web, mcp | no | 3000 for web (image default), 8081 for mcp |
| `HOSTNAME` | web | no | `0.0.0.0` (image default) |
| `NODE_ENV` | all | no | `production` (image default). Keeps the development issuer out |

If any `web` variable is missing or invalid, the site starts, logs which ones, and refuses every sign-in.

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
