import { spawn, type ChildProcess } from "node:child_process";
import { randomBytes } from "node:crypto";
import { DEFAULT_MARKET_SLUG, seedSampleData } from "@wow/auctions";
import { madeUpItems, writeMadeUpDetails, writeMadeUpMarket } from "@wow/auctions/testing/market";
import { startTestPostgres } from "@wow/db/testing";
import { defaultPersonas, startFakeOidc } from "@wow/fake-oidc";
import { startFakePush } from "@wow/fake-push";
import { writeMadeUpCraftingPrices } from "./crafting-prices.js";
import { storeMadeUpGear } from "./gear.js";
import { storeMadeUpDetails } from "./item-details.js";

// `pnpm dev`: the whole site on this machine with nothing real in it. A
// throwaway Postgres with the made-up seed data, the stand-in Authentik
// (pick a made-up person on its page), the web app on :3000 and the MCP
// server on :8081. Everything is discarded on exit. To run a second one beside
// it, set DEV_WEB_PORT, DEV_MCP_PORT and FAKE_OIDC_PORT (default 9400).
// DEV_AUCTIONS=full adds a made-up Blizzard auction house of real size, which
// the auction browser needs to show anything.

if (process.env.NODE_ENV === "production") {
  console.error("pnpm dev is for development only");
  process.exit(1);
}

const WEB_PORT = process.env.DEV_WEB_PORT ?? "3000";
const MCP_PORT = process.env.DEV_MCP_PORT ?? "8081";
const SITE_URL = `http://localhost:${WEB_PORT}`;
const GROUP = "wowforever";
const CLIENT = { clientId: "wowforever-dev", clientSecret: randomBytes(16).toString("hex") };

const pg = await startTestPostgres({ reference: true });
const seeded = await seedSampleData(pg.db);
const details = await storeMadeUpDetails(pg.db);
const priced = await writeMadeUpCraftingPrices(pg.db, DEFAULT_MARKET_SLUG);
console.log(`[dev] postgres ready, sample data: ${seeded.scans} scans, made-up details for ${details} items, made-up prices for ${priced} crafting items`);

const personas = defaultPersonas(GROUP);
const characters = await storeMadeUpGear(pg.db, personas.find((p) => p.id === "member")!);
console.log(`[dev] ${characters} made-up characters with their gear for Test Member; Test Newcomer has none`);

if (process.env.DEV_AUCTIONS === "full") {
  // Details first: the deals look at what vendors pay.
  await writeMadeUpDetails(pg.db, madeUpItems());
  const market = await writeMadeUpMarket(pg.db, { days: 9 });
  console.log(`[dev] made-up auction house: ${market.items.length} items, ten days of prices`);
}

const idp = await startFakeOidc({
  port: Number(process.env.FAKE_OIDC_PORT ?? 9400),
  client: { ...CLIENT, redirectUris: [`${SITE_URL}/api/auth/callback/authentik`] },
  personas,
});
console.log(`[dev] fake Authentik at ${idp.issuer}`);

// Takes the site's alerts in place of Google's or Apple's push service.
// GET /subscribe stands in for the browser's own subscription.
const push = await startFakePush({ onMessage: ({ body }) => console.log("[dev] alert:", JSON.stringify(body)) });
console.log(`[dev] fake push service at ${push.origin}`);

const env = {
  ...process.env,
  NODE_ENV: "development",
  DEV_PUSH_SERVICE: push.origin,
  SITE_URL,
  DATABASE_URL: pg.url,
  AUTH_SECRET: randomBytes(32).toString("hex"),
  AUTH_ALLOWED_GROUP: GROUP,
  OIDC_ISSUER: idp.issuer,
  OIDC_CLIENT_ID: CLIENT.clientId,
  OIDC_CLIENT_SECRET: CLIENT.clientSecret,
};

const children: ChildProcess[] = [
  spawn("pnpm", ["--filter", "@wow/web", "exec", "next", "dev", "--webpack", "--port", WEB_PORT], { env, stdio: "inherit" }),
  spawn("pnpm", ["--filter", "@wow/mcp", "exec", "tsx", "src/index.ts"], { env: { ...env, PORT: MCP_PORT }, stdio: "inherit" }),
];

let stopping = false;
async function stop(): Promise<void> {
  if (stopping) return;
  stopping = true;
  for (const child of children) child.kill("SIGTERM");
  await idp.stop();
  await push.stop();
  await pg.stop();
  process.exit(0);
}
process.on("SIGINT", () => void stop());
process.on("SIGTERM", () => void stop());
for (const child of children) child.on("exit", () => void stop());
