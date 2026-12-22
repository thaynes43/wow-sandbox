// Site-wide identity and address. The name is set here and nowhere else; the
// address comes from configuration because the owner may rename it.

export const SITE_NAME = "WoW Forever tools";

export const NOT_AFFILIATED =
  "Not affiliated with or endorsed by Blizzard Entertainment. World of Warcraft is a trademark of Blizzard Entertainment, Inc.";

export function isProduction(env: NodeJS.ProcessEnv = process.env): boolean {
  return env.NODE_ENV === "production";
}

/**
 * The public origin, from SITE_URL, without a trailing slash. In production it
 * must be https. Throws when unset or invalid: every caller needs it to build
 * redirect URIs and the MCP audience, and a guess would be wrong.
 */
export function siteUrl(env: NodeJS.ProcessEnv = process.env): string {
  const raw = env.SITE_URL?.trim();
  if (!raw) throw new Error("SITE_URL is not set");
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    throw new Error("SITE_URL is not a valid URL");
  }
  if (url.protocol !== "https:" && url.protocol !== "http:") {
    throw new Error("SITE_URL must be an http(s) URL");
  }
  if (isProduction(env) && url.protocol !== "https:") {
    throw new Error("SITE_URL must use https in production");
  }
  if (url.pathname !== "/" || url.search || url.hash) {
    throw new Error("SITE_URL must be an origin with no path");
  }
  return url.origin;
}

/** The MCP server's resource identifier (RFC 8707 audience): origin + /mcp. */
export function mcpResourceUrl(env: NodeJS.ProcessEnv = process.env): string {
  return `${siteUrl(env)}/mcp`;
}
