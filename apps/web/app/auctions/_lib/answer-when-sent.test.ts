import { afterEach, describe, expect, it } from "vitest";
import { send, serve, startStrictProxy, zeros, type Running } from "../../../test/http";
import { answerWhenSent, PATIENCE, type Patience } from "./answer-when-sent";

// The wait before an answer, over real HTTP and behind a proxy that loses every
// early answer, and its bounds.

const running: Running[] = [];
afterEach(async () => {
  for (const server of running.splice(0).reverse()) await server.close();
});
async function behindProxy(handler: (req: Request) => Promise<Response>): Promise<{ proxy: string; server: string }> {
  const server = await serve(handler);
  const proxy = await startStrictProxy(server.url);
  running.push(server, proxy);
  return { proxy: proxy.url, server: server.url };
}
const no = () => new Response("no such link", { status: 404 });
const MB = 1_000_000;

describe("an answer that comes while the sender is still sending", () => {
  it("is lost behind the proxy: this is the bug", async () => {
    const { proxy } = await behindProxy(async () => no());
    // Sent in full: the sender's connection is never reset under it.
    const lost = { status: 502, text: "error code: 502", sent: 20 * MB };
    expect(await send(proxy, { body: zeros(20 * MB) })).toEqual(lost);
    expect(await send(proxy, { body: zeros(20 * MB), length: 20 * MB })).toEqual(lost);
  });

  it("arrives when it waits, chunked or with a known length", async () => {
    const { proxy } = await behindProxy((req) => answerWhenSent(req, no(), "stranger"));
    expect(await send(proxy, { body: zeros(60 * MB) })).toEqual({ status: 404, text: "no such link", sent: 60 * MB });
    expect(await send(proxy, { body: zeros(60 * MB), length: 60 * MB })).toEqual({ status: 404, text: "no such link", sent: 60 * MB });
    expect(await send(proxy, { body: [] })).toMatchObject({ status: 404 });
  });
});

describe("the wait", () => {
  /** Straight to the server: what it reads, and when it stops. */
  async function answers(patience: Patience) {
    let read = 0;
    const { server } = await behindProxy(async (req) => {
      const counted = req.body!.pipeThrough(new TransformStream<Uint8Array, Uint8Array>({ transform(c, out) { read += c.length; out.enqueue(c); } }));
      const copy = new Request(req.url, { method: "PUT", headers: req.headers, body: counted, duplex: "half" } as RequestInit);
      return answerWhenSent(copy, no(), "stranger", patience);
    });
    return { server, read: () => read };
  }

  it("ends at the byte limit, declared or not, and closes the connection", async () => {
    const { server, read } = await answers({ atOnce: 4, bytes: 2 * MB, ms: 60_000 });
    // The server closes on a sender that is still sending. The sender gets the
    // answer or a broken connection, and which one differs between systems.
    const answeredOrCut = (body: Parameters<typeof send>[1]) =>
      send(server, body).then(
        (r) => expect(r.status).toBe(404),
        (e: NodeJS.ErrnoException) => expect(e.code).toMatch(/^(ECONNRESET|ECONNABORTED|EPIPE)$/),
      );
    await answeredOrCut({ body: zeros(80 * MB) });
    expect(read()).toBeLessThan(4 * MB);
    const before = read();
    await answeredOrCut({ body: zeros(80 * MB), length: 80 * MB });
    expect(read() - before).toBeLessThan(1 * MB);
  });

  it("ends at the time limit when the sender stalls", async () => {
    const started = Date.now();
    let open!: ReadableStreamDefaultController<Uint8Array>;
    const stalled = new ReadableStream<Uint8Array>({ start(c) { (open = c).enqueue(new Uint8Array(10)); } });
    const req = new Request("http://x.test/", { method: "PUT", body: stalled, duplex: "half" } as RequestInit);
    const res = await answerWhenSent(req, no(), "stranger", { atOnce: 4, bytes: MB, ms: 80 });
    expect(Date.now() - started).toBeLessThan(5000);
    expect(res.headers.get("connection")).toBe("close");
    open.close();
  });

  it("is for a few strangers at a time, and never takes a person's place", async () => {
    const held: ReadableStreamDefaultController<Uint8Array>[] = [];
    const waiting = () => new Request("http://x.test/", { method: "PUT", body: new ReadableStream({ start: (c) => void held.push(c) }), duplex: "half" } as RequestInit);
    const finished = () => new Request("http://x.test/", { method: "PUT", body: "small" });
    const first = Array.from({ length: PATIENCE.stranger.atOnce }, () => answerWhenSent(waiting(), no(), "stranger"));
    await new Promise((r) => setTimeout(r, 20));
    expect((await answerWhenSent(finished(), no(), "stranger")).headers.get("connection")).toBe("close");
    expect((await answerWhenSent(finished(), no(), "person")).headers.get("connection")).toBeNull();
    for (const c of held) c.close();
    for (const res of await Promise.all(first)) expect(res.headers.get("connection")).toBeNull();
    expect((await answerWhenSent(finished(), no(), "stranger")).headers.get("connection")).toBeNull();
  });

  it("is tighter for strangers than for people", () => {
    expect(PATIENCE.stranger.atOnce).toBeLessThan(PATIENCE.person.atOnce);
    expect(PATIENCE.stranger.ms).toBeLessThan(PATIENCE.person.ms);
  });
});
