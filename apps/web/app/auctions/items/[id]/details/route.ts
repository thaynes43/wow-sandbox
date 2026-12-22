import { getAuthRuntime } from "@wow/auth";
import { findItemDetails } from "@wow/auctions";
import { db } from "@wow/db";

// What one item does, for the floating card. Signed-in people only, like every
// page: 401 without a session, 503 when access cannot be confirmed right now.
export const dynamic = "force-dynamic";

const answer = (body: unknown, status = 200) => Response.json(body, { status, headers: { "cache-control": "private, no-store" } });

export async function GET(req: Request, { params }: { params: Promise<{ id: string }> }): Promise<Response> {
  const viewer = await getAuthRuntime()?.getViewer(req.headers);
  if (!viewer || viewer.status === "unavailable") return answer({ error: "unavailable" }, 503);
  if (viewer.status !== "signed_in") return answer({ error: "signed_out" }, 401);
  const { id } = await params;
  if (!/^[1-9]\d{0,9}$/.test(id)) return answer({ error: "bad_id" }, 400);
  return answer(await findItemDetails(db, Number(id)));
}
