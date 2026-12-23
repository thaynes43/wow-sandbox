import { afterEach, expect, it, vi } from "vitest";
import { defaultPersonas, startFakeOidc, type FakeOidc } from "@wow/fake-oidc";

// Work without a visitor, such as alerts, may start before Authentik does. It
// must not leave the site without a way to sign in.

const GROUP = "wowforever-test";
const start = (port?: number) =>
  startFakeOidc({ port, client: { clientId: "c", clientSecret: "s", redirectUris: ["http://localhost:3000/api/auth/callback/authentik"] }, personas: defaultPersonas(GROUP) });

let idp: FakeOidc | undefined;
afterEach(() => idp?.stop());

it("makes the runtime only once Authentik answers, so that sign-in has its provider", async () => {
  idp = await start();
  const { issuer } = idp;
  await idp.stop();
  Object.assign(process.env, {
    SITE_URL: "http://localhost:3000",
    AUTH_SECRET: "test-secret-that-is-at-least-thirty-two-characters",
    AUTH_ALLOWED_GROUP: GROUP,
    OIDC_ISSUER: issuer,
    OIDC_CLIENT_ID: "c",
    OIDC_CLIENT_SECRET: "s",
    DATABASE_URL: "postgres://nobody@127.0.0.1:1/none",
  });
  vi.resetModules();
  const { getAuthRuntimeOnceReachable } = await import("./index.js");
  expect(await getAuthRuntimeOnceReachable()).toBeNull();
  expect(await getAuthRuntimeOnceReachable()).toBeNull();

  idp = await start(Number(new URL(issuer).port));
  const runtime = await getAuthRuntimeOnceReachable();
  const { socialProviders } = await runtime!.auth.$context;
  expect(socialProviders.map((provider) => provider.id)).toEqual(["authentik"]);
});
