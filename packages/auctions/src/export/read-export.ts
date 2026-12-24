import { Pacer, readFileInto } from "@wow/uploads";
import { EXPORT_LIMITS } from "./limits.js";
import { ScanFileReader, type House } from "./scan-file.js";

const FILE = { fileName: "Auc-ScanData.lua", bodyBytes: EXPORT_LIMITS.bodyBytes, textBytes: EXPORT_LIMITS.textBytes };

/** Bytes in, listings out. The file is read while it uploads and never kept. */
export async function readExport(body: AsyncIterable<Uint8Array>, pacer = new Pacer()): Promise<House[]> {
  const reader = new ScanFileReader();
  await readFileInto(body, FILE, (piece) => reader.push(piece), pacer);
  return reader.end();
}
