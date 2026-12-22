import { authorizationServerMetadata } from "@wow/oauth";
import { json, preflight } from "@/lib/oauth-http";

// RFC 8414 metadata, also at the path-suffixed form some clients request.
export const dynamic = "force-dynamic";

export function GET(): Response {
  return json(authorizationServerMetadata(), { cache: "public, max-age=3600" });
}

export function OPTIONS(): Response {
  return preflight();
}
