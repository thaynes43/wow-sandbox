import type { Database } from "@wow/db";
import { readAddresses, UPSTREAM_TIMEOUT_MS } from "./addresses.js";
import { createAuth, type Auth } from "./auth.js";
import { AUTHENTIK_PROVIDER_ID, type AuthConfig } from "./config.js";
import { authLog } from "./log.js";

// The Better Auth instance that can sign people in (ADR-002, "When Authentik is
// down"). It needs Authentik's addresses and keys, and Better Auth reads those
// while it starts, without a time limit. So it is made only once Authentik has
// answered, and until then nobody can sign in. Everything else uses an instance
// that asks Authentik for nothing.

export interface SignInDeps {
  db: Database;
  config: AuthConfig;
  fetch?: typeof fetch;
  timeoutMs?: number;
}

/** Gives the instance, or null while Authentik does not answer. Whoever asks during an attempt waits for that same one. */
export function createSignIn({ db, config, fetch: doFetch = fetch, timeoutMs = UPSTREAM_TIMEOUT_MS }: SignInDeps): () => Promise<Auth | null> {
  let ready: Auth | null = null;
  let attempt: Promise<Auth | null> | null = null;

  async function connect(): Promise<Auth | null> {
    // One limit for all of it.
    const signal = AbortSignal.timeout(timeoutMs);
    try {
      await readAddresses(config, doFetch, signal);
      const auth = createAuth(config, db, { signIn: true });
      const late = new Promise<never>((_, reject) => signal.addEventListener("abort", () => reject(signal.reason as Error), { once: true }));
      const { socialProviders } = await Promise.race([auth.$context, late]);
      if (!socialProviders.some((provider) => provider.id === AUTHENTIK_PROVIDER_ID)) throw new Error("incomplete addresses");
      return auth;
    } catch (error) {
      authLog("authentik_unavailable", { error: error instanceof Error ? error.name : "unknown" });
      return null;
    }
  }

  return async () => {
    if (ready) return ready;
    attempt ??= connect().finally(() => (attempt = null));
    return (ready = (await attempt) ?? ready);
  };
}
