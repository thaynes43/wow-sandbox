// `[oauth] <event> {json}` lines. Never token material: ids, client ids,
// scopes and masked fingerprints only.

export type AuthEventName =
  | "client_registered"
  | "authorize_started"
  | "consent_granted"
  | "consent_denied"
  | "code_exchanged"
  | "code_replayed"
  | "refresh_rotated"
  | "refresh_replayed"
  | "access_refused"
  | "token_revoked"
  | "audience_mismatch"
  | "token_rejected";

export function authEvent(event: AuthEventName, data?: Record<string, unknown>): void {
  const line = `${new Date().toISOString()} [oauth] ${event}`;
  if (data && Object.keys(data).length > 0) console.log(line, JSON.stringify(data));
  else console.log(line);
}

export function mask(token: string): string {
  return token.length <= 8 ? "***" : `${token.slice(0, 4)}…${token.slice(-4)}`;
}
