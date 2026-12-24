import { fakeLedger, MADE_UP } from "./index.js";

// Prints a made-up GearLedger file, to try an upload with:
//   pnpm --silent --filter @wow/gear made-up-file > /tmp/made-up-gear.lua
// `made-up-file account` and `made-up-file newAccount` print other people's.
const name = process.argv[2] ?? "example";
const ledger = Object.entries(MADE_UP).find(([key]) => key === name)?.[1];
if (!ledger) {
  console.error(`There is no "${name}". There are: ${Object.keys(MADE_UP).join(", ")}.`);
  process.exit(1);
}
process.stdout.write(fakeLedger(ledger(Math.floor(Date.now() / 1000))));
