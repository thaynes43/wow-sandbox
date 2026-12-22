import { db } from "@wow/db";
import { OAuthError, registerClient } from "@wow/oauth";
import { json, oauthErrorResponse, preflight } from "@/lib/oauth-http";

// Dynamic client registration (RFC 7591). Registering grants nothing: every
// token still needs a signed-in group member's consent.
export const dynamic = "force-dynamic";

export async function POST(req: Request): Promise<Response> {
  try {
    const body = (await req.json().catch(() => {
      throw new OAuthError("invalid_client_metadata", "Body must be JSON");
    })) as Record<string, unknown>;
    if (!body || typeof body !== "object" || Array.isArray(body)) {
      throw new OAuthError("invalid_client_metadata", "Body must be a JSON object");
    }
    return json(await registerClient(db, body), { status: 201 });
  } catch (error) {
    return oauthErrorResponse(error);
  }
}

export function OPTIONS(): Response {
  return preflight();
}
