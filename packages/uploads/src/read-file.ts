import { Readable } from "node:stream";
import { createGunzip } from "node:zlib";
import { FileRefused } from "./errors.js";
import type { Pacer } from "./pacer.js";

// Bytes in, pieces of text out. The file is read while it uploads and is never
// written to disk or kept. Plain text and gzip are both accepted; which one is
// told from the first bytes, not from a header.

const PIECE = 64 * 1024;

export interface FileLimits {
  /** What to send instead of a zip: "Auc-ScanData.lua". */
  fileName: string;
  /** Bytes sent. */
  bodyBytes: number;
  /** Bytes after decompression. */
  textBytes: number;
}

/** Hands the file's text to `push`, piece by piece, with turns for everyone else in between. */
export async function readFileInto(body: AsyncIterable<Uint8Array>, limits: FileLimits, push: (piece: Uint8Array) => void, pacer: Pacer): Promise<void> {
  const source = capped(body, limits.bodyBytes);
  let textBytes = 0;
  try {
    for await (const chunk of await unpack(source, limits.fileName)) {
      textBytes += chunk.length;
      if (textBytes > limits.textBytes) {
        throw new FileRefused("too_large", `The file is larger than ${Math.round(limits.textBytes / 1024 / 1024)} MB.`);
      }
      for (let i = 0; i < chunk.length; i += PIECE) {
        pacer.start();
        push(chunk.subarray(i, i + PIECE));
        pacer.stop();
        if (pacer.due) await pacer.pause();
      }
    }
  } finally {
    // A file refused in its first bytes leaves the source open. Not awaited: it
    // may be waiting for the sender.
    void source.return(undefined).catch(() => {});
  }
}

/** The body with its size capped, decompressed if it is gzip. */
async function unpack(source: AsyncGenerator<Uint8Array>, fileName: string): Promise<AsyncIterable<Uint8Array>> {
  // The first bytes decide; a tiny first chunk is topped up.
  let head: Uint8Array = new Uint8Array(0);
  while (head.length < 4) {
    const next = await source.next();
    if (next.done) break;
    head = head.length === 0 ? next.value : Buffer.concat([head, next.value]);
  }
  if (head.length === 0) throw new FileRefused("empty", "The file is empty.");
  if (head[0] === 0x50 && head[1] === 0x4b) {
    throw new FileRefused("zip", `This is a zip file. Upload ${fileName} itself.`);
  }
  // A UTF-8 byte order mark, as some editors add.
  const plain = head[0] === 0xef && head[1] === 0xbb && head[2] === 0xbf ? head.subarray(3) : head;
  const all = (async function* () {
    if (plain.length > 0) yield plain;
    yield* source;
  })();
  if (!(head[0] === 0x1f && head[1] === 0x8b)) return all;
  return gunzip(all);
}

async function* capped(body: AsyncIterable<Uint8Array>, limit: number): AsyncGenerator<Uint8Array> {
  let bytes = 0;
  for await (const chunk of body) {
    bytes += chunk.length;
    if (bytes > limit) {
      throw new FileRefused("too_large", `The upload is larger than ${Math.round(limit / 1e6)} MB. Compress the file with gzip first.`);
    }
    yield chunk;
  }
}

async function* gunzip(source: AsyncIterable<Uint8Array>): AsyncGenerator<Uint8Array> {
  const input = Readable.from(source, { objectMode: false });
  const unzip = createGunzip({ chunkSize: PIECE });
  // A failure of the upload itself must surface as that failure, not as bad gzip.
  let sourceError: unknown;
  input.on("error", (error) => {
    sourceError = error;
    unzip.destroy(error);
  });
  input.pipe(unzip);
  try {
    for await (const chunk of unzip) yield chunk as Buffer;
  } catch (error) {
    if (sourceError) throw sourceError;
    const code = (error as { code?: string }).code ?? "";
    if (code === "Z_BUF_ERROR") throw new FileRefused("cut_short", "The compressed file is cut short. Upload it again.");
    if (code.startsWith("Z_")) throw new FileRefused("broken", "The compressed file is damaged. Upload it again.");
    throw error;
  } finally {
    input.destroy();
    unzip.destroy();
  }
}
