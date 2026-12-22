import path from "node:path";
import { fileURLToPath } from "node:url";
import { defineConfig, mergeConfig } from "vitest/config";
import shared from "@wow/config/vitest";

export default mergeConfig(
  shared,
  defineConfig({
    resolve: { alias: { "@": path.dirname(fileURLToPath(import.meta.url)) } },
  }),
);
