// @wow/auth: sign-in and access for the whole site (ADR-002). Site-wide; it
// knows nothing about any tool section.

import { db as ambientDb, type Database } from "@wow/db";
import { createAuth, type Auth } from "./auth.js";
import { readAuthConfig, type AuthConfig } from "./config.js";
import { createMembershipChecker, type MembershipChecker, type MembershipResult } from "./membership.js";
import { createSignIn } from "./sign-in.js";

export { createAuth, SIGN_IN_SCOPES, type Auth } from "./auth.js";
export { AUTHENTIK_PROVIDER_ID, readAuthConfig, type AuthConfig, type AuthConfigResult } from "./config.js";
export { checkGroups, type GroupVerdict } from "./groups.js";
export {
  createMembershipChecker,
  MEMBERSHIP_MAX_AGE_MS,
  revokeUserAccess,
  type MembershipChecker,
  type MembershipResult,
} from "./membership.js";

export interface Viewer {
  userId: string;
  name: string | null;
  email: string;
}

export type ViewerResult =
  | { status: "signed_in"; viewer: Viewer }
  | { status: "signed_out" }
  | { status: "unavailable" };

export interface AuthRuntime {
  /** Reads and ends sessions. Asks Authentik for nothing, and can sign nobody in. */
  auth: Auth;
  /** What can sign people in, or null while Authentik does not answer. */
  signInAuth: () => Promise<Auth | null>;
  config: AuthConfig;
  membership: MembershipChecker;
  getViewer: (headers: Headers) => Promise<ViewerResult>;
}

/** Wire Better Auth, the membership check and the viewer lookup over one database. */
export function createAuthRuntime(config: AuthConfig, db: Database, options: { fetch?: typeof fetch; timeoutMs?: number } = {}): AuthRuntime {
  const auth = createAuth(config, db, { signIn: false });
  const membership = createMembershipChecker({
    db,
    config,
    secretKey: async () => (await auth.$context).secretConfig,
    fetch: options.fetch,
  });

  async function getViewer(headers: Headers): Promise<ViewerResult> {
    const result = await auth.api.getSession({ headers });
    if (!result) return { status: "signed_out" };
    const check: MembershipResult = await membership.ensureMembership(result.user.id);
    if (check === "revoked") return { status: "signed_out" };
    if (check === "unavailable") return { status: "unavailable" };
    return {
      status: "signed_in",
      viewer: {
        userId: result.user.id,
        name: result.user.name && result.user.name.trim() ? result.user.name : null,
        email: result.user.email,
      },
    };
  }

  return { auth, signInAuth: createSignIn({ db, config, ...options }), config, membership, getViewer };
}

let runtime: AuthRuntime | null | undefined;
let configProblems: string[] = [];

/**
 * The app's runtime from the environment, or null when sign-in is not
 * configured. Null means every page that needs a viewer refuses: the site fails
 * closed rather than open.
 */
export function getAuthRuntime(): AuthRuntime | null {
  if (runtime !== undefined) return runtime;
  const result = readAuthConfig();
  if (!result.ok) {
    configProblems = result.problems;
    console.error(`[auth] sign-in is not configured: ${result.problems.join("; ")}`);
    runtime = null;
    return runtime;
  }
  runtime = createAuthRuntime(result.config, ambientDb);
  return runtime;
}

export function authConfigProblems(): string[] {
  return configProblems;
}
