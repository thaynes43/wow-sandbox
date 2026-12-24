import { db } from "@wow/db";
import { claimGearUploadLink, findGearUploadLink, runGearUpload, takeGearUploadSlot } from "@wow/gear";
import { linkRoute } from "@/lib/uploads/routes";

// A one-time upload link from the gear_create_upload_link tool.
export const dynamic = "force-dynamic";

export const { GET, PUT, POST } = linkRoute({
  find: (token) => findGearUploadLink(db, token),
  claim: (token) => claimGearUploadLink(db, token),
  takeSlot: takeGearUploadSlot,
  run: (upload, body, options) => runGearUpload(db, upload, body, options),
});
