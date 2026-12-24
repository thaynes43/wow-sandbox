import { exampleLedger, fakeLedger } from "./ledger-file.js";

// Prints a made-up GearLedger file, to try an upload with:
//   pnpm --silent --filter @wow/gear made-up-file > /tmp/made-up-gear.lua
process.stdout.write(fakeLedger(exampleLedger(Math.floor(Date.now() / 1000))));
