import { request as httpRequest } from "node:http";
import type { SendRequest } from "./post.js";

/**
 * For `pnpm dev` only: takes messages to a stand-in push service on this
 * machine (tools/fake-push) instead of the real ones. Undefined in production,
 * whatever the environment says, and for any address but loopback.
 */
export function standInRequest(env: NodeJS.ProcessEnv = process.env): SendRequest | undefined {
  const origin = env.DEV_PUSH_SERVICE;
  if (env.NODE_ENV === "production" || !origin || !/^http:\/\/127\.0\.0\.1:\d+$/.test(origin)) return undefined;
  const { hostname, port } = new URL(origin);
  return (url, { method, headers, signal }, onResponse) =>
    httpRequest({ host: hostname, port, path: `${url.pathname}${url.search}`, method, headers: { ...(headers as Record<string, string>), host: url.host }, signal }, onResponse);
}
