import config from "@wow/config/eslint";

export default [
  { ignores: ["docs/**"] },
  ...config,
  {
    // The stand-in Authentik is for tests and `pnpm dev` only (ADR-002).
    files: ["apps/**/*.{ts,tsx}", "packages/*/src/**/*.ts"],
    ignores: ["**/*.test.ts", "apps/web/test/**"],
    rules: {
      "no-restricted-imports": [
        "error",
        {
          paths: [
            { name: "@wow/fake-oidc", message: "tools/fake-oidc is for tests and pnpm dev only." },
            { name: "@wow/fake-push", message: "tools/fake-push is for tests and pnpm dev only." },
            { name: "@wow/auctions/testing/market", message: "The made-up auction house is for tests and pnpm dev only." },
          ],
        },
      ],
    },
  },
  {
    // Site-wide code never depends on a tool section (ADR-002).
    files: [
      "packages/{site,db,auth,oauth,alerts,uploads}/src/**/*.ts",
      "apps/web/lib/**/*.ts",
      "apps/web/pcs.ts",
      "apps/web/app/*.{ts,tsx}",
      "apps/web/app/{_components,api,oauth,signin,signout}/**/*.{ts,tsx}",
    ],
    ignores: ["**/*.test.ts"],
    rules: {
      "no-restricted-imports": [
        "error",
        {
          paths: [
            { name: "@wow/fake-oidc", message: "tools/fake-oidc is for tests and pnpm dev only." },
            { name: "@wow/fake-push", message: "tools/fake-push is for tests and pnpm dev only." },
            { name: "@wow/auctions", message: "Site-wide code must not depend on a tool section." },
            { name: "@wow/favor", message: "Site-wide code must not depend on a tool section." },
            { name: "@wow/crafting", message: "Site-wide code must not depend on a tool section." },
            { name: "@wow/gear", message: "Site-wide code must not depend on a tool section." },
          ],
          patterns: [{ group: ["@wow/auctions/*", "@wow/favor/*", "@wow/crafting/*", "@wow/gear/*", "**/auctions/**", "**/favor/**", "**/crafting/**", "**/gear/**"], message: "Site-wide code must not depend on a tool section." }],
        },
      ],
    },
  },
];
