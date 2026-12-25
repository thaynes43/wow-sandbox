import { getAuthRuntime } from "@wow/auth";
import { siteUrl } from "@wow/site";
import { UploadNotStarted } from "@wow/uploads";
import { answerWhenSent, type Sender } from "./answer-when-sent";
import { answer, notStarted, receiveUpload, type Receiver } from "./receive";

// Two of the ways a file gets here, for every section that takes one (ADR-008):
// a one-time link from an agent's tool, and the section's own page. The third,
// a PC that sends by itself, is in pcs.ts.

type Context = { params: Promise<{ token: string }> };
interface Link {
  userId: string;
  expiresAt: Date;
}

export interface LinkSection<Started, Found extends Link> extends Receiver<Started> {
  find(token: string): Promise<Found>;
  claim(token: string): Promise<Started>;
  /** What GET says about the link beside its status. */
  about?(link: Found): Record<string, unknown>;
}

/**
 * A one-time upload link. The link is the credential: it names the person it
 * was made for, works once, and stops working after 15 minutes. That person's
 * access is checked again here, so a link made just before someone was shut out
 * is worth nothing.
 *
 * PUT or POST sends the file. GET only says whether the link would work, so an
 * agent can find out before it sends a large file.
 */
export function linkRoute<Started, Found extends Link>(section: LinkSection<Started, Found>) {
  type Checked = { ok: true; link: Found } | { ok: false; response: Response; sender: Sender };

  async function check(token: string): Promise<Checked> {
    const refuse = (response: Response, sender: Sender = "person"): Checked => ({ ok: false, response, sender });
    try {
      const link = await section.find(token);
      const runtime = getAuthRuntime();
      if (!runtime) return refuse(answer(503, { error: "unavailable", message: "Sign-in is not configured." }));
      const access = await runtime.membership.ensureMembership(link.userId);
      if (access === "unavailable") {
        return refuse(answer(503, { error: "unavailable", message: "Access can't be checked right now. The link still works; try again in a minute." }));
      }
      if (access !== "ok") return refuse(answer(403, { error: "forbidden", message: "This person no longer has access." }));
      return { ok: true, link };
    } catch (error) {
      // Only a link this site made counts as a person's.
      const known = error instanceof UploadNotStarted && error.known;
      return refuse(notStarted(error), known ? "person" : "stranger");
    }
  }

  async function GET(_req: Request, { params }: Context): Promise<Response> {
    const checked = await check((await params).token);
    if (!checked.ok) return checked.response;
    return answer(200, {
      status: "waiting",
      ...section.about?.(checked.link),
      expiresAt: checked.link.expiresAt.toISOString(),
      message: "This link works. Send the file to it with PUT.",
    });
  }

  async function PUT(req: Request, { params }: Context): Promise<Response> {
    const { token } = await params;
    const checked = await check(token);
    if (!checked.ok) return answerWhenSent(req, checked.response, checked.sender);
    return receiveUpload(req, section, () => section.claim(token));
  }

  return { GET, PUT, POST: PUT };
}

/**
 * The endpoint of a section's upload page: the file is the request body. Only
 * for a signed-in user, and only from the site's own pages: another site's form
 * or script would send another Origin.
 */
export function pageRoute<Started>(section: Receiver<Started> & { start(userId: string, query: URLSearchParams): Promise<Started> }) {
  return async function POST(req: Request): Promise<Response> {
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
    const { userId } = viewer.viewer;
    return receiveUpload(req, section, () => section.start(userId, new URL(req.url).searchParams));
  };
}
