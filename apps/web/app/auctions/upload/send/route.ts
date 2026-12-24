import { db } from "@wow/db";
import { runUpload, startUpload, takeUploadSlot } from "@wow/auctions";
import { pageRoute } from "@/lib/uploads/routes";

// The upload page's endpoint. The market is in the query.
export const dynamic = "force-dynamic";

export const POST = pageRoute({
  start: (userId, query) => startUpload(db, { userId, market: query.get("market") ?? "" }),
  takeSlot: takeUploadSlot,
  run: (upload, body, options) => runUpload(db, upload, body, options),
});
