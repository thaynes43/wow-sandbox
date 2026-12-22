import { db } from "@wow/db";
import { OAuthError, registerClient } from "@wow/oauth";
import { json, oauthErrorResponse, preflight } from "@/lib/oauth-http";

// Dynamic client registration (RFC 7591). Registering grants nothing: every
// token still needs a signed-in group member's consent. Anyone may call it, so
// the body is capped before it is read and @wow/oauth bounds what is stored.
export const dynamic = "force-dynamic";

const MAX_BODY_BYTES = 16 * 1024;

async function readCapped(req: Request): Promise<string> {
  const declared = Number(req.headers.get("content-length") ?? "0");
  if (declared > MAX_BODY_BYTES) throw new OAuthError("invalid_client_metadata", "Body too large", 413);
  if (!req.body) return "";
  const reader = req.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > MAX_BODY_BYTES) {
      await reader.cancel();
      throw new OAuthError("invalid_client_metadata", "Body too large", 413);
    }
    chunks.push(value);
  }
  return Buffer.concat(chunks).toString("utf8");
}

export async function POST(req: Request): Promise<Response> {
  try {
    const text = await readCapped(req);
    let body: unknown;
    try {
      body = JSON.parse(text);
    } catch {
      throw new OAuthError("invalid_client_metadata", "Body must be JSON");
    }
    if (!body || typeof body !== "object" || Array.isArray(body)) {
      throw new OAuthError("invalid_client_metadata", "Body must be a JSON object");
    }
    return json(await registerClient(db, body as Record<string, unknown>), { status: 201 });
  } catch (error) {
    return oauthErrorResponse(error);
  }
}

export function OPTIONS(): Response {
  return preflight();
}
