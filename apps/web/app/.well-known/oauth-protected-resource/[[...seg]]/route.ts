import { protectedResourceMetadata } from "@wow/oauth";
import { json, preflight } from "@/lib/oauth-http";

// RFC 9728 metadata for the MCP server at /mcp (the 401 from /mcp points here).
export const dynamic = "force-dynamic";

export function GET(): Response {
  return json(protectedResourceMetadata(), { cache: "public, max-age=3600" });
}

export function OPTIONS(): Response {
  return preflight();
}
