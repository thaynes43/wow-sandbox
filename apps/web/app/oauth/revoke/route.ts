import { db } from "@wow/db";
import { authenticateClient, revoke } from "@wow/oauth";
import { json, oauthErrorResponse, parseClientAuth, preflight, readForm, str } from "@/lib/oauth-http";

// Token revocation (RFC 7009). Unknown tokens answer 200 too.
export const dynamic = "force-dynamic";

export async function POST(req: Request): Promise<Response> {
  try {
    const form = await readForm(req);
    const client = await authenticateClient(db, parseClientAuth(req, form));
    const token = str(form.get("token"));
    if (token) await revoke(db, { client, token });
    return json({});
  } catch (error) {
    return oauthErrorResponse(error);
  }
}

export function OPTIONS(): Response {
  return preflight();
}
