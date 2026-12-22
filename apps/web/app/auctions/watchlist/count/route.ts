import { getAuthRuntime } from "@wow/auth";
import { countWatches } from "@wow/auctions";
import { db } from "@wow/db";
import type { MarkCount } from "../../../sections";

// How many watched items qualify right now and how many are new, for the mark
// in the header. The viewer's own, from the session.
export const dynamic = "force-dynamic";

const answer = (body: unknown, status = 200) => Response.json(body, { status, headers: { "cache-control": "private, no-store" } });

export async function GET(req: Request): Promise<Response> {
  const viewer = await getAuthRuntime()?.getViewer(req.headers);
  if (!viewer || viewer.status === "unavailable") return answer({ error: "unavailable" }, 503);
  if (viewer.status !== "signed_in") return answer({ error: "signed_out" }, 401);
  const { watching, qualifying, fresh } = await countWatches(db, viewer.viewer.userId);
  return answer({ inUse: watching > 0, count: qualifying, fresh } satisfies MarkCount);
}
