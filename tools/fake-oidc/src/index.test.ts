import { afterEach, describe, expect, it } from "vitest";
import { defaultPersonas, startFakeOidc } from "./index.js";

describe("fake-oidc", () => {
  const original = process.env.NODE_ENV;
  afterEach(() => {
    process.env.NODE_ENV = original;
  });

  it("refuses to start in production", async () => {
    process.env.NODE_ENV = "production";
    await expect(
      startFakeOidc({ client: { clientId: "c", clientSecret: "s", redirectUris: [] }, personas: [] }),
    ).rejects.toThrow(/refuses to run in production/);
  });

  it("listens only on loopback over http and publishes discovery", async () => {
    const idp = await startFakeOidc({
      client: { clientId: "c", clientSecret: "s", redirectUris: ["http://localhost/cb"] },
      personas: defaultPersonas("g"),
    });
    try {
      expect(idp.issuer).toMatch(/^http:\/\/127\.0\.0\.1:\d+\/application\/o\/wowforever\/$/);
      const discovery = (await (await fetch(`${idp.issuer}.well-known/openid-configuration`)).json()) as { issuer: string };
      expect(discovery.issuer).toBe(idp.issuer);
    } finally {
      await idp.stop();
    }
  });

  it("only makes up people with example.test addresses", () => {
    for (const persona of defaultPersonas("g")) expect(persona.email).toMatch(/@example\.test$/);
  });
});
