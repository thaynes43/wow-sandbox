import { db } from "@wow/db";
import { claimUploadLink, findUploadLink, runUpload, takeUploadSlot } from "@wow/auctions";
import { linkRoute } from "@/lib/uploads/routes";

// A one-time upload link from the auctions_create_upload_link tool.
export const dynamic = "force-dynamic";

export const { GET, PUT, POST } = linkRoute({
  find: (token) => findUploadLink(db, token),
  claim: (token) => claimUploadLink(db, token),
  about: (link) => ({ market: link.marketSlug }),
  takeSlot: takeUploadSlot,
  run: (upload, body, options) => runUpload(db, upload, body, options),
});
