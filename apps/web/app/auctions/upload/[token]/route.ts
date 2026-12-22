import { db } from "@wow/db";
import { getAuthRuntime } from "@wow/auth";
import { claimUploadLink, findUploadLink, UploadNotStarted } from "@wow/auctions";
import { answerWhenSent, type Sender } from "../../_lib/answer-when-sent";
import { answer, notStarted, receiveUpload } from "../../_lib/upload-http";

// A one-time upload link from the auctions_create_upload_link tool. The link is
// the credential: it names the person it was made for, works once, and stops
// working after 15 minutes. That person's access is checked again here, so a
// link made just before someone was shut out is worth nothing.
//
// PUT or POST sends the file. GET only says whether the link would work, so an
// agent can find out before it sends a large file.
export const dynamic = "force-dynamic";

type Context = { params: Promise<{ token: string }> };
type Checked =
  | { ok: true; marketSlug: string; expiresAt: Date }
  | { ok: false; response: Response; sender: Sender };

async function check(token: string): Promise<Checked> {
  const refuse = (response: Response, sender: Sender = "person"): Checked => ({ ok: false, response, sender });
  try {
    const link = await findUploadLink(db, token);
    const runtime = getAuthRuntime();
    if (!runtime) return refuse(answer(503, { error: "unavailable", message: "Sign-in is not configured." }));
    const access = await runtime.membership.ensureMembership(link.userId);
    if (access === "unavailable") {
      return refuse(answer(503, { error: "unavailable", message: "Access can't be checked right now. The link still works; try again in a minute." }));
    }
    if (access !== "ok") return refuse(answer(403, { error: "forbidden", message: "This person no longer has access." }));
    return { ok: true, marketSlug: link.marketSlug, expiresAt: link.expiresAt };
  } catch (error) {
    // Only a link this site made counts as a person's.
    const known = error instanceof UploadNotStarted && error.known;
    return refuse(notStarted(error), known ? "person" : "stranger");
  }
}

export async function GET(_req: Request, { params }: Context): Promise<Response> {
  const link = await check((await params).token);
  if (!link.ok) return link.response;
  return answer(200, {
    status: "waiting",
    market: link.marketSlug,
    expiresAt: link.expiresAt.toISOString(),
    message: "This link works. Send the file to it with PUT.",
  });
}

export async function PUT(req: Request, { params }: Context): Promise<Response> {
  const { token } = await params;
  const link = await check(token);
  if (!link.ok) return answerWhenSent(req, link.response, link.sender);
  return receiveUpload(req, () => claimUploadLink(db, token));
}

export const POST = PUT;
