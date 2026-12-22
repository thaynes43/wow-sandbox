import { db } from "@wow/db";
import { getAuthRuntime } from "@wow/auth";
import { claimUploadLink, findUploadLink } from "@wow/auctions";
import { answer, notStarted, receiveUpload } from "../../_lib/upload-http";

// A one-time upload link from the auctions_create_upload_link tool. The link is
// the credential: it names the person it was made for, works once, and stops
// working after 15 minutes. That person's access is checked again here, so a
// link made just before someone was shut out is worth nothing.
export const dynamic = "force-dynamic";

type Context = { params: Promise<{ token: string }> };

export async function PUT(req: Request, { params }: Context): Promise<Response> {
  const { token } = await params;
  try {
    const runtime = getAuthRuntime();
    if (!runtime) return answer(503, { error: "unavailable", message: "Sign-in is not configured." });
    const { userId } = await findUploadLink(db, token);
    const access = await runtime.membership.ensureMembership(userId);
    if (access === "unavailable") {
      return answer(503, { error: "unavailable", message: "Access can't be checked right now. The link still works; try again in a minute." });
    }
    if (access !== "ok") return answer(403, { error: "forbidden", message: "This person no longer has access." });
  } catch (error) {
    return notStarted(error);
  }
  return receiveUpload(req, () => claimUploadLink(db, token));
}

export const POST = PUT;
