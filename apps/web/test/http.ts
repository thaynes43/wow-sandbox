import http from "node:http";
import type { AddressInfo } from "node:net";
import { Readable } from "node:stream";

// For tests only: route handlers behind a real HTTP server, and behind a proxy
// that loses early answers. Nothing in the app imports this.

export interface Running {
  url: string;
  close: () => Promise<void>;
}

async function listen(server: http.Server): Promise<Running> {
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  return {
    url: `http://127.0.0.1:${(server.address() as AddressInfo).port}`,
    close: async () => {
      server.closeAllConnections();
      await new Promise((resolve) => server.close(resolve));
    },
  };
}

/** Serves a Request handler the way Next's server does: the body streams in, the answer streams out. */
export function serve(handler: (req: Request) => Promise<Response>): Promise<Running> {
  return listen(
    http.createServer(async (req, res) => {
      const hasBody = req.method !== "GET" && req.method !== "HEAD";
      const request = new Request(`http://${req.headers.host}${req.url}`, {
        method: req.method,
        headers: Object.entries(req.headers).map(([k, v]) => [k, String(v)] as [string, string]),
        ...(hasBody ? { body: Readable.toWeb(req) as ReadableStream, duplex: "half" } : {}),
      } as RequestInit);
      const answer = await handler(request);
      if (res.destroyed) return;
      res.writeHead(answer.status, Object.fromEntries(answer.headers));
      // Header first, then the body, as Next sends them.
      res.flushHeaders();
      res.end(Buffer.from(await answer.arrayBuffer()));
    }),
  );
}

/**
 * A streaming reverse proxy that does what Cloudflare, the tunnel and Traefik
 * do at their worst: when the server answers before the whole request has been
 * passed on, the connection to it goes, the answer goes with it, and the sender
 * gets a 502. On the live path that is a race; here it always happens, so a
 * test that passes does not depend on luck.
 *
 * The 502 goes out once the sender has finished. Closing a connection that
 * still has unread data resets it, and on Windows the reset also throws away
 * the 502 on its way: the sender would get ECONNRESET instead.
 */
export function startStrictProxy(target: string): Promise<Running> {
  return listen(
    http.createServer((req, res) => {
      let failed = false;
      const fail = () => {
        if (failed || res.headersSent) return;
        failed = true;
        const answer502 = () => res.writeHead(502, { "content-type": "text/plain" }).end("error code: 502");
        req.unpipe(upstream);
        if (req.readableEnded) return answer502();
        req.once("end", answer502);
        req.resume();
      };
      const headers = { ...req.headers, host: new URL(target).host };
      const upstream = http.request(new URL(req.url!, target), { method: req.method, headers, agent: false });
      upstream.on("error", fail);
      upstream.on("response", (answer) => {
        if (!upstream.writableFinished) {
          // In this order: dropping the connection can raise an error that lands here again.
          fail();
          upstream.destroy();
          return;
        }
        answer.on("error", fail);
        res.writeHead(answer.statusCode!, answer.headers);
        answer.pipe(res);
      });
      req.on("error", () => upstream.destroy());
      req.pipe(upstream);
    }),
  );
}

export interface Reply {
  status: number;
  text: string;
  /** Bytes the sender got out before the answer was complete. */
  sent: number;
}

/** Sends `body` like curl: with a Content-Length, or chunked as `curl -T -` does. */
export function send(
  url: string,
  options: { method?: string; headers?: Record<string, string>; body: Iterable<Uint8Array>; length?: number },
): Promise<Reply> {
  return new Promise((resolve, reject) => {
    let sent = 0;
    const req = http.request(url, {
      method: options.method ?? "PUT",
      headers: { ...options.headers, ...(options.length === undefined ? { "transfer-encoding": "chunked" } : { "content-length": options.length }) },
      agent: false,
    });
    req.on("response", (res) => {
      const parts: Buffer[] = [];
      res.on("data", (d: Buffer) => parts.push(d));
      res.on("end", () => resolve({ status: res.statusCode!, text: Buffer.concat(parts).toString(), sent }));
      res.on("error", reject);
    });
    req.on("error", reject);
    const closed = new Promise((r) => req.once("close", r));
    void (async () => {
      for (const piece of options.body) {
        if (req.destroyed) return;
        const room = req.write(piece);
        sent += piece.length;
        if (!room) await Promise.race([new Promise((r) => req.once("drain", r)), closed]);
      }
      req.end();
    })();
  });
}

/** `total` zero bytes in pieces, without holding them. */
export function* zeros(total: number, piece = 256 * 1024): Generator<Uint8Array> {
  const block = new Uint8Array(piece);
  for (let left = total; left > 0; left -= piece) yield left < piece ? block.subarray(0, left) : block;
}
