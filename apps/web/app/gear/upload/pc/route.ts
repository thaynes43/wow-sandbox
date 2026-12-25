import { db } from "@wow/db";
import { requireGearUploadAllowance, runGearUpload, startGearUpload, takeGearUploadSlot } from "@wow/gear";
import { pcRoute } from "@/lib/uploads/pcs";

// Gear files that a person's PC sends by itself.
export const dynamic = "force-dynamic";

export const { GET, PUT } = pcRoute({
  allowance: (pc) => requireGearUploadAllowance(db, pc.userId),
  start: (pc) => startGearUpload(db, pc.userId, pc.id),
  takeSlot: takeGearUploadSlot,
  run: (upload, body, options) => runGearUpload(db, upload, body, options),
});
