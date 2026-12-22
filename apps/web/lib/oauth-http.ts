import { OAuthError } from "@wow/oauth";

// Response helpers for the OAuth endpoints (ported from Cigar Journal). MCP
// clients may call them cross-origin, so they carry permissive CORS; token
// responses are never cached.

export function cors(): Record<string, string> {
  return {
    "access-control-allow-origin": "*",
    "access-control-allow-methods": "GET, POST, OPTIONS",
    "access-control-allow-headers": "Content-Type, Authorization, mcp-protocol-version",
  };
}

export function preflight(): Response {
  return new Response(null, { status: 204, headers: cors() });
}

export function json(body: unknown, init: { status?: number; cache?: string } = {}): Response {
  return new Response(JSON.stringify(body), {
    status: init.status ?? 200,
    headers: { "content-type": "application/json", "cache-control": init.cache ?? "no-store", ...cors() },
  });
}

export function oauthErrorResponse(error: unknown): Response {
  if (error instanceof OAuthError) return json(error.toBody(), { status: error.status });
  console.error("[oauth] unexpected error", error instanceof Error ? error.message : error);
  return json({ error: "server_error", error_description: "Unexpected error" }, { status: 500 });
}

export function str(value: FormDataEntryValue | null): string | undefined {
  return typeof value === "string" ? value : undefined;
}

/** Client credentials from the body or an HTTP Basic header. */
export function parseClientAuth(req: Request, form: FormData): { clientId?: string; clientSecret?: string } {
  const bodyId = str(form.get("client_id"));
  if (bodyId) return { clientId: bodyId, clientSecret: str(form.get("client_secret")) };
  const auth = req.headers.get("authorization");
  if (auth?.startsWith("Basic ")) {
    const decoded = Buffer.from(auth.slice(6), "base64").toString("utf8");
    const index = decoded.indexOf(":");
    if (index >= 0) {
      try {
        return {
          clientId: decodeURIComponent(decoded.slice(0, index)),
          clientSecret: decodeURIComponent(decoded.slice(index + 1)),
        };
      } catch {
        // A malformed escape is a bad credential (401 invalid_client), not a server fault.
        return {};
      }
    }
  }
  return {};
}

export async function readForm(req: Request): Promise<FormData> {
  try {
    return await req.formData();
  } catch {
    throw new OAuthError("invalid_request", "Request body must be application/x-www-form-urlencoded");
  }
}

export function escapeHtml(s: string): string {
  return s.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
}
