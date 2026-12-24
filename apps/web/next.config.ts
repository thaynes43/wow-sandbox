import path from "node:path";
import { fileURLToPath } from "node:url";
import type { NextConfig } from "next";

const rootDir = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "..");

const securityHeaders = [
  // The consent page must never be framed (clickjacking).
  { key: "Content-Security-Policy", value: "frame-ancestors 'none'" },
  { key: "X-Frame-Options", value: "DENY" },
  { key: "X-Content-Type-Options", value: "nosniff" },
  { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
];

const config: NextConfig = {
  // Standalone server for the container image; the tracing root is the
  // monorepo root so workspace packages are traced.
  output: "standalone",
  outputFileTracingRoot: rootDir,
  poweredByHeader: false,
  // The repo keeps its own AGENTS.md; do not let `next dev` write one here.
  agentRules: false,
  experimental: { agentUpgrade: false },
  // Workspace packages ship TypeScript source.
  transpilePackages: ["@wow/alerts", "@wow/auctions", "@wow/auth", "@wow/crafting", "@wow/db", "@wow/favor", "@wow/gear", "@wow/oauth", "@wow/site", "@wow/uploads"],
  serverExternalPackages: ["pg"],
  // Built with webpack (`--webpack`): the workspace packages are NodeNext ESM
  // whose relative imports carry `.js` extensions that resolve to `.ts`
  // sources, and webpack can be taught that mapping (Cigar Journal does the same).
  webpack: (webpackConfig) => {
    webpackConfig.resolve.extensionAlias = {
      ...(webpackConfig.resolve.extensionAlias as Record<string, string[]> | undefined),
      ".js": [".ts", ".tsx", ".js"],
    };
    return webpackConfig;
  },
  async headers() {
    return [
      { source: "/:path*", headers: securityHeaders },
      // The script for PCs (ADR-016): text, so that a browser shows it and PowerShell takes it as such.
      { source: "/uploads/pc.ps1", headers: [{ key: "Content-Type", value: "text/plain; charset=utf-8" }] },
    ];
  },
};

export default config;
