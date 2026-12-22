import { db } from "@wow/db";
import { getAuthRuntime } from "@wow/auth";
import { startUpload } from "@wow/auctions";
import { siteUrl } from "@wow/site";
import { answerWhenSent } from "../../_lib/answer-when-sent";
import { answer, receiveUpload } from "../../_lib/upload-http";

// The upload page's endpoint: the file is the request body, the market is in
// the query. Only for a signed-in user, and only from the site's own pages:
// another site's form or script would send another Origin.
export const dynamic = "force-dynamic";

export async function POST(req: Request): Promise<Response> {
  if (req.headers.get("origin") !== siteUrl()) {
    return answerWhenSent(req, answer(403, { error: "forbidden", message: "Upload from the site's own page." }), "stranger");
  }
  const viewer = await getAuthRuntime()?.getViewer(req.headers);
  if (viewer?.status === "unavailable") {
    // Someone with a session whose access can't be confirmed at the moment.
    return answerWhenSent(req, answer(503, { error: "unavailable", message: "Sign-in can't be checked right now. Try again in a minute." }), "person");
  }
  if (viewer?.status !== "signed_in") {
    return answerWhenSent(req, answer(401, { error: "signed_out", message: "Sign in again, then upload." }), "stranger");
  }
  const market = new URL(req.url).searchParams.get("market") ?? "";
  return receiveUpload(req, () => startUpload(db, { userId: viewer.viewer.userId, market }));
}
