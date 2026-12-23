import type { AuthConfig } from "./config.js";

/** How long a request waits for Authentik. */
export const UPSTREAM_TIMEOUT_MS = 5000;

export interface Addresses {
  token_endpoint: string;
  userinfo_endpoint: string;
}

/** Where Authentik takes token and userinfo requests, from its discovery document. Throws when it does not answer. */
export async function readAddresses(config: AuthConfig, doFetch: typeof fetch, signal = AbortSignal.timeout(UPSTREAM_TIMEOUT_MS)): Promise<Addresses> {
  const res = await doFetch(config.oidc.discoveryUrl, { signal });
  if (!res.ok) throw new Error(`discovery returned ${res.status}`);
  const body = (await res.json()) as Partial<Addresses>;
  if (typeof body.token_endpoint !== "string" || typeof body.userinfo_endpoint !== "string") {
    throw new Error("discovery lacks token or userinfo endpoint");
  }
  return { token_endpoint: body.token_endpoint, userinfo_endpoint: body.userinfo_endpoint };
}
