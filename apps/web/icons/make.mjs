// Makes the PNGs in public/icons from the two drawings here: node icons/make.mjs
// Run it by hand after changing one. sharp comes with Next.
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";

const require = createRequire(createRequire(import.meta.url).resolve("next/package.json"));
const sharp = require("sharp");
const here = (path) => fileURLToPath(new URL(path, import.meta.url));

for (const [from, to, size] of [
  ["app.svg", "app-180.png", 180], // iPhone
  ["app.svg", "app-192.png", 192],
  // Android may cut this one to a circle; the coin lies well inside the safe zone.
  ["app.svg", "app-512.png", 512],
  ["badge.svg", "badge-96.png", 96],
]) {
  await sharp(here(from), { density: 300 }).resize(size, size).png({ compressionLevel: 9 }).toFile(here(`../public/icons/${to}`));
}
