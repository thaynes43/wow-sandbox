import { defineConfig } from "vitest/config";

// Shared test settings. The dev pod and CI share nodes with other work, so a
// suite never runs more than two workers (each test file that needs Postgres
// starts its own embedded server).
export default defineConfig({
  test: {
    maxWorkers: 2,
    testTimeout: 30_000,
    hookTimeout: 120_000,
    include: ["src/**/*.test.ts", "app/**/*.test.ts", "lib/**/*.test.ts"],
  },
});
