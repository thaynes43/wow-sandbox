import { describe, expect, it } from "vitest";
import { mcpResourceUrl, siteUrl } from "./index.js";

describe("siteUrl", () => {
  it("returns the origin without a trailing slash", () => {
    expect(siteUrl({ SITE_URL: "https://wowforever.example.test/" })).toBe("https://wowforever.example.test");
    expect(mcpResourceUrl({ SITE_URL: "https://wowforever.example.test" })).toBe("https://wowforever.example.test/mcp");
  });

  it("refuses a missing, malformed or path-carrying value", () => {
    expect(() => siteUrl({})).toThrow(/not set/);
    expect(() => siteUrl({ SITE_URL: "not a url" })).toThrow(/valid URL/);
    expect(() => siteUrl({ SITE_URL: "https://example.test/app" })).toThrow(/no path/);
  });

  it("requires https in production", () => {
    expect(() => siteUrl({ SITE_URL: "http://localhost:3000", NODE_ENV: "production" })).toThrow(/https/);
    expect(siteUrl({ SITE_URL: "http://localhost:3000", NODE_ENV: "development" })).toBe("http://localhost:3000");
  });
});
