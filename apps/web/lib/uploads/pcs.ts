import { getAuthRuntime } from "@wow/auth";
import { db } from "@wow/db";
import { claimPcCode, findPc, findPcCode, notePcSent, notePcVersion, type PcKey } from "@wow/uploads";
import { answerWhenSent, type Sender } from "./answer-when-sent";
import { answer, notStarted, receiveUpload, type Receiver } from "./receive";

// The third way a file gets here (ADR-016): a PC of the person's sends it by
// itself, with a key of its own in the Authorization header. The key can send
// files and ask whether it still may. It reads nothing.

/** Every key that is not in use gets this, whatever became of it, so the answer tells nobody anything about a key. */
const badKey = () => answer(401, { error: "bad_key", message: "This PC's key is wrong or was removed." });
const unavailable = (message: string) => answer(503, { error: "unavailable", message });

const bearer = (req: Request): string => /^Bearer (\S+)$/.exec(req.headers.get("authorization") ?? "")?.[1] ?? "";

/** What the script says its version is, or null. */
function scriptVersion(req: Request): number | null {
  const raw = req.headers.get("x-script-version") ?? "";
  return /^[1-9]\d{0,3}$/.test(raw) ? Number(raw) : null;
}

export interface PcSection<Started> extends Receiver<Started> {
  /** Throws UploadNotStarted when this person may not start another upload now. */
  allowance(pc: PcKey): Promise<void>;
  start(pc: PcKey): Promise<Started>;
}

/**
 * A section's endpoint for PCs. PUT sends the file. GET says whether the site
 * would take one now, so that a PC finds out before it sends a large file.
 * The access of the key's owner is checked every time.
 */
export function pcRoute<Started>(section: PcSection<Started>) {
  type Checked = { ok: true; pc: PcKey } | { ok: false; response: Response; sender: Sender };

  async function check(req: Request): Promise<Checked> {
    const refuse = (response: Response, sender: Sender): Checked => ({ ok: false, response, sender });
    try {
      const pc = await findPc(db, bearer(req));
      if (!pc) return refuse(badKey(), "stranger");
      const runtime = getAuthRuntime();
      const access = runtime ? await runtime.membership.ensureMembership(pc.userId) : "unavailable";
      if (access === "unavailable") return refuse(unavailable("Access can't be checked right now. Try again later."), "person");
      // Their PCs went with their access.
      if (access !== "ok") return refuse(badKey(), "person");
      const version = scriptVersion(req);
      if (version !== null) await notePcVersion(db, pc.id, version);
      await section.allowance(pc);
      return { ok: true, pc };
    } catch (error) {
      return refuse(notStarted(error), "person");
    }
  }

  async function GET(req: Request): Promise<Response> {
    const checked = await check(req);
    return checked.ok ? answer(200, { status: "ready" }) : checked.response;
  }

  async function PUT(req: Request): Promise<Response> {
    const checked = await check(req);
    if (!checked.ok) return answerWhenSent(req, checked.response, checked.sender);
    const { pc } = checked;
    return receiveUpload(
      req,
      {
        takeSlot: () => section.takeSlot(),
        // What came of it and nothing more about the file or the site's data.
        run: async (started: Started, body, options) => {
          const { status, reason, message } = await section.run(started, body, options);
          return { status, reason, message };
        },
      },
      async () => {
        const started = await section.start(pc);
        await notePcSent(db, pc.id);
        return started;
      },
    );
  }

  return { GET, PUT };
}

/**
 * Trades a setup code for the PC's key, once. The code is in the Authorization
 * header like the key, so neither is ever in an address. `describe` says what
 * the person at the PC is told, so that they notice when the command was
 * somebody else's.
 */
export function setUpRoute(describe: (pc: PcKey) => Promise<Record<string, unknown>>) {
  return async function POST(req: Request): Promise<Response> {
    const badCode = () => answer(404, { error: "bad_code", message: "This setup command is wrong, was used or ran out. Get a new one on the site." });
    try {
      const code = bearer(req);
      const pc = await findPcCode(db, code);
      if (!pc) return badCode();
      const access = (await getAuthRuntime()?.membership.ensureMembership(pc.userId)) ?? "unavailable";
      if (access === "unavailable") return unavailable("Access can't be checked right now. The command still works: run it again in a minute.");
      if (access !== "ok") return badCode();
      // Before the code is used up: nothing may fail after that.
      const about = await describe(pc);
      const key = await claimPcCode(db, code, scriptVersion(req));
      if (!key) return badCode();
      console.log("[uploads]", JSON.stringify({ event: "pc.set_up", pc: pc.id }));
      return answer(200, { key, ...about });
    } catch (error) {
      return notStarted(error);
    }
  };
}
