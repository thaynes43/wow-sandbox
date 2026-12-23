import { sql, type SQL } from "drizzle-orm";
import type { Database } from "@wow/db";

// What sign-ins leave behind and nobody needs any more (ADR-002). The `purge`
// role runs this every hour.

/** A registration that got no token for this long is removed. An agent that comes back later registers again. */
export const CLIENT_UNUSED_DAYS = 90;
/** Everything else goes a day after it ended. */
const ENDED = sql.raw("now() - interval '1 day'");

export interface PruneResult {
  clients: number;
  authorizations: number;
  codes: number;
  refreshTokens: number;
  accessTokens: number;
  sessions: number;
}

export async function pruneSignIns(db: Database): Promise<PruneResult> {
  const remove = async (what: SQL): Promise<number> => (await db.execute(sql`DELETE FROM ${what}`)).rowCount ?? 0;
  return {
    sessions: await remove(sql`session WHERE expires_at < ${ENDED}`),
    authorizations: await remove(sql`oauth_authorization WHERE expires_at < ${ENDED}`),
    codes: await remove(sql`oauth_authorization_code WHERE expires_at < ${ENDED}`),
    accessTokens: await remove(sql`oauth_access_token WHERE expires_at < ${ENDED}`),
    // A used token stays until it expires: when it comes back it was stolen, and
    // that ends everything issued after it. A revoked one has nothing left to end.
    refreshTokens: await remove(sql`oauth_refresh_token WHERE expires_at < ${ENDED} OR revoked_at < ${ENDED}`),
    // Last, and only what holds nothing. Issuing a token updates the client's row,
    // so a token issued at this very moment keeps its client.
    clients: await remove(sql`oauth_client c
      WHERE coalesce(c.last_used_at, c.created_at) < now() - make_interval(days => ${CLIENT_UNUSED_DAYS})
        AND NOT EXISTS (SELECT 1 FROM oauth_refresh_token t WHERE t.client_id = c.client_id)
        AND NOT EXISTS (SELECT 1 FROM oauth_access_token t WHERE t.client_id = c.client_id)
        AND NOT EXISTS (SELECT 1 FROM oauth_authorization_code t WHERE t.client_id = c.client_id)
        AND NOT EXISTS (SELECT 1 FROM oauth_authorization t WHERE t.client_id = c.client_id)`),
  };
}
