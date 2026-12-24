import path from "node:path";
import { fileURLToPath } from "node:url";
import { defineConfig, mergeConfig } from "vitest/config";
import shared from "@wow/config/vitest";

export default mergeConfig(
  shared,
  defineConfig({
    // Next compiles the JSX itself, so tsconfig leaves it as it is.
    oxc: { jsx: { runtime: "automatic" } },
    resolve: { alias: { "@": path.dirname(fileURLToPath(import.meta.url)) } },
  }),
);
