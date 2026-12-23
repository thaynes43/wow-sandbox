# syntax=docker/dockerfile:1

# One image, one role per command (ADR-002): web (default), mcp, migrate,
# seed, purge and feed. Node 24 on Alpine, non-root, tini for signals. The pattern is
# Cigar Journal's: the web app is a Next.js standalone server, and every other
# role is a pruned `pnpm deploy` subtree that runs TypeScript through tsx.
# tools/ (the fake OIDC issuer, the dev launcher) never reaches the runtime.

FROM node:24-alpine AS base
ENV CI=1 NEXT_TELEMETRY_DISABLED=1
RUN npm install --global pnpm@12.16.1
WORKDIR /app

# --- build: install the workspace, build the web app, prune the other roles ---
FROM base AS build
COPY . .
RUN pnpm install --frozen-lockfile
RUN pnpm --filter @wow/web build
RUN pnpm --filter @wow/db deploy --prod /out/migrate \
 && pnpm --filter @wow/jobs deploy --prod /out/jobs \
 && pnpm --filter @wow/mcp deploy --prod /out/mcp \
 && find /out -name '*.test.ts' -delete

# --- runtime ---
FROM node:24-alpine AS runtime
RUN apk add --no-cache tini
ENV NODE_ENV=production PORT=3000 HOSTNAME=0.0.0.0 NEXT_TELEMETRY_DISABLED=1
WORKDIR /app
# web: the standalone server (traced node_modules included) and static assets.
COPY --from=build /app/apps/web/.next/standalone ./
COPY --from=build /app/apps/web/.next/static ./apps/web/.next/static
COPY --from=build /app/apps/web/public ./apps/web/public
# migrate: @wow/db with its SQL migrations.
COPY --from=build /out/migrate ./migrate
# seed, purge and feed: @wow/jobs, at the path the deployment's jobs already use.
COPY --from=build /out/jobs ./auctions
# mcp: the MCP server.
COPY --from=build /out/mcp ./mcp
USER node
EXPOSE 3000
HEALTHCHECK --interval=30s --timeout=3s --start-period=10s \
  CMD wget -qO- "http://127.0.0.1:${PORT}/api/health" >/dev/null 2>&1 || exit 1
ENTRYPOINT ["/sbin/tini", "--"]

# ROLE DISPATCH. The container command picks the role; each non-web role must
# set workingDir, because `--import tsx` resolves tsx from the working directory.
#   web (default)  no override. Listens on $PORT (3000). Serves the pages,
#                  /api/auth/*, /oauth/* and /.well-known/*.
#   mcp            workingDir /app/mcp
#                  command ["/sbin/tini","--","node","--import","tsx","src/index.ts"]
#                  Listens on $PORT (set it to 8081); serves /mcp and /healthz.
#   migrate        workingDir /app/migrate
#                  command ["/sbin/tini","--","node","--import","tsx","src/scripts/migrate.ts"]
#                  Applies pending migrations under an advisory lock, then exits.
#   seed           workingDir /app/auctions
#                  command ["/sbin/tini","--","node","--import","tsx","src/scripts/seed.ts"]
#                  Loads the made-up sample data; replaces only seeded scans.
#   purge          workingDir /app/auctions
#                  command ["/sbin/tini","--","node","--import","tsx","src/scripts/purge.ts"]
#                  Deletes Blizzard API data past its expiry. Run it on a schedule.
#   remove-uploads workingDir /app/auctions
#                  command ["/sbin/tini","--","node","--import","tsx","src/scripts/remove-uploads.ts","--email","<address>"]
#                  Reports what one person uploaded; with --yes, removes it (ADR-008).
#   feed           workingDir /app/auctions
#                  command ["/sbin/tini","--","node","--import","tsx","src/scripts/feed.ts"]
#                  Fetches Blizzard's auction data for FEED_HOUSES (ADR-003). Needs
#                  BLIZZARD_CLIENT_ID and BLIZZARD_CLIENT_SECRET; run it on a schedule.
CMD ["node", "apps/web/server.js"]
