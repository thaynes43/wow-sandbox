import type { Region } from "./config.js";

// A small client for Blizzard's Game Data API (ADR-003): client-credentials
// token, conditional GETs, and nothing else. It never logs or returns the key,
// the token or an Authorization header. Tests pass their own `fetch`.

export const TOKEN_URL = "https://oauth.battle.net/token";
export const apiHost = (region: Region) => `https://${region}.api.blizzard.com`;
export const dynamicNamespace = (region: Region) => `dynamic-forever-${region}`;
export const staticNamespace = (region: Region) => `static-forever-${region}`;

/** Biggest response body accepted. A busy house is about 15 MB today. */
export const MAX_BODY_BYTES = 200 * 1024 * 1024;

export class BlizzardError extends Error {
  override name = "BlizzardError";
  constructor(
    message: string,
    readonly status: number | null,
  ) {
    super(message);
  }
}

export type JsonResult =
  | { status: 200; body: unknown; lastModified: Date | null; bytes: number }
  | { status: 304; lastModified: Date | null }
  | { status: 404 };

export interface BlizzardClient {
  /** GET a Game Data path. 304 only when `ifModifiedSince` was given; 404 only when `allow404`. */
  get(
    region: Region,
    path: string,
    namespace: string,
    options?: { ifModifiedSince?: Date | null; allow404?: boolean },
  ): Promise<JsonResult>;
  /** Calls made so far, the token included. */
  readonly calls: number;
}

export interface ClientOptions {
  clientId: string;
  clientSecret: string;
  fetch?: typeof globalThis.fetch;
  timeoutMs?: number;
}

function parseDate(value: string | null): Date | null {
  if (!value) return null;
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? null : date;
}

export function createBlizzardClient(options: ClientOptions): BlizzardClient {
  const doFetch = options.fetch ?? globalThis.fetch;
  const timeoutMs = options.timeoutMs ?? 60_000;
  let token: string | null = null;
  let calls = 0;

  async function getToken(): Promise<string> {
    if (token) return token;
    calls++;
    const res = await doFetch(TOKEN_URL, {
      method: "POST",
      headers: {
        Authorization: "Basic " + Buffer.from(`${options.clientId}:${options.clientSecret}`).toString("base64"),
        "Content-Type": "application/x-www-form-urlencoded",
      },
      body: "grant_type=client_credentials",
      signal: AbortSignal.timeout(timeoutMs),
    });
    if (!res.ok) {
      await res.body?.cancel();
      throw new BlizzardError(`Blizzard refused the key (token endpoint answered ${res.status})`, res.status);
    }
    const body = (await res.json()) as { access_token?: unknown };
    if (typeof body.access_token !== "string" || !body.access_token) {
      throw new BlizzardError("Blizzard's token response had no access token", res.status);
    }
    token = body.access_token;
    return token;
  }

  return {
    get calls() {
      return calls;
    },
    async get(region, path, namespace, opts = {}) {
      const bearer = await getToken();
      const url = new URL(path, apiHost(region));
      url.searchParams.set("namespace", namespace);
      url.searchParams.set("locale", "en_US");
      const headers: Record<string, string> = { Authorization: `Bearer ${bearer}` };
      if (opts.ifModifiedSince) headers["If-Modified-Since"] = opts.ifModifiedSince.toUTCString();
      calls++;
      const res = await doFetch(url, { headers, signal: AbortSignal.timeout(timeoutMs) });
      const lastModified = parseDate(res.headers.get("last-modified"));
      if (res.status === 304 && opts.ifModifiedSince) {
        await res.body?.cancel();
        return { status: 304, lastModified };
      }
      if (res.status === 404 && opts.allow404) {
        await res.body?.cancel();
        return { status: 404 };
      }
      if (res.status !== 200) {
        await res.body?.cancel();
        throw new BlizzardError(`GET ${url.pathname} answered ${res.status}`, res.status);
      }
      const declared = Number(res.headers.get("content-length") ?? NaN);
      if (declared > MAX_BODY_BYTES) {
        await res.body?.cancel();
        throw new BlizzardError(`GET ${url.pathname} is too large (${declared} bytes)`, res.status);
      }
      const text = await res.text();
      if (text.length > MAX_BODY_BYTES) throw new BlizzardError(`GET ${url.pathname} is too large`, res.status);
      let body: unknown;
      try {
        body = JSON.parse(text);
      } catch {
        throw new BlizzardError(`GET ${url.pathname} returned a body that is not complete JSON (${text.length} bytes)`, res.status);
      }
      return { status: 200, body, lastModified, bytes: text.length };
    },
  };
}
