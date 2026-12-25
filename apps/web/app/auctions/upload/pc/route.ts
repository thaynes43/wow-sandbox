import { db } from "@wow/db";
import { requireUploadAllowance, runUpload, startUpload, takeUploadSlot } from "@wow/auctions";
import { pcRoute } from "@/lib/uploads/pcs";

// Scans that a person's PC sends by itself, for the market chosen at its setup.
export const dynamic = "force-dynamic";

export const { GET, PUT } = pcRoute({
  allowance: (pc) => requireUploadAllowance(db, pc.userId),
  start: (pc) => startUpload(db, { userId: pc.userId, market: pc.marketSlug, pcId: pc.id }),
  takeSlot: takeUploadSlot,
  run: (upload, body, options) => runUpload(db, upload, body, options),
});
