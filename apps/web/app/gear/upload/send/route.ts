import { db } from "@wow/db";
import { runGearUpload, startGearUpload, takeGearUploadSlot } from "@wow/gear";
import { pageRoute } from "@/lib/uploads/routes";

// The endpoint of the gear page's upload.
export const dynamic = "force-dynamic";

export const POST = pageRoute({
  start: (userId) => startGearUpload(db, userId),
  takeSlot: takeGearUploadSlot,
  run: (upload, body, options) => runGearUpload(db, upload, body, options),
});
