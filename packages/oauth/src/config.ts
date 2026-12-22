import { mcpResourceUrl, siteUrl } from "@wow/site";

// The MCP authorization server's settings (ADR-002), ported from Cigar Journal.
// Issuer and audience both derive from SITE_URL.

// Short access tokens bound how long a removed member's MCP client keeps
// working: each refresh re-checks membership (see @wow/auth membership.ts).
export const ACCESS_TOKEN_TTL_SECONDS = 5 * 60;
export const REFRESH_TOKEN_TTL_SECONDS = 30 * 24 * 60 * 60;
export const AUTHORIZATION_TTL_SECONDS = 10 * 60;
export const CODE_TTL_SECONDS = 60;

// Site-wide scopes: one read scope covers every tool family's read tools.
export const SUPPORTED_SCOPES = ["read", "offline_access"] as const;
export type SupportedScope = (typeof SUPPORTED_SCOPES)[number];
export const DEFAULT_SCOPES: string[] = ["read"];

export const SCOPE_DESCRIPTIONS: Record<string, string> = {
  read: "Read data on this site",
  offline_access: "Stay connected without signing in again",
};

export function issuerOrigin(): string {
  return siteUrl();
}

export function mcpResource(): string {
  return mcpResourceUrl();
}

export function resourceMatches(a: string, b: string): boolean {
  const norm = (s: string): string => s.replace(/\/+$/, "");
  return norm(a) === norm(b);
}
