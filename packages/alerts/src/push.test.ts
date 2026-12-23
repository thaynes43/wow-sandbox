import { createServer, request as httpRequest } from "node:http";
import { request as httpsRequest } from "node:https";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { startFakePush, type FakePush } from "@wow/fake-push";
import { deviceLabel, readSubscription } from "./devices.js";
import { encryptMessage, generatePushKeys, MESSAGE_MAX_BYTES, type PushTarget } from "./encrypt.js";
import { checkEndpoint, isPublicAddress, publicLookup } from "./endpoint.js";
import { postMessage, type PushMessage, type PushSender } from "./post.js";
import { isQuiet, isTimeZone, localTime, minuteText, parseMinute } from "./times.js";

// The parts of sending a message, against the RFC's own example and a local
// stand-in for a push service that is as strict as the real ones.

const b64 = (text: string) => Buffer.from(text, "base64url");

describe("encryption", () => {
  it("gives RFC 8291's example byte for byte (section 5, appendix A)", () => {
    const target: PushTarget = {
      endpoint: "https://push.example.net/push/JzLQ3raZJfFBR0aqvOMsLrt54w4rJUsV",
      p256dh: "BCVxsr7N_eNgVRqvHtD0zTZsEc6-VV-JvLexhqUzORcxaOzi6-AYWXvTBHm4bjyPjs7Vd8pZGH6SRpkNtoIAiw4",
      auth: "BTBZMqHH6r4Tts7J_aSIgg",
    };
    const body = encryptMessage(target, Buffer.from("When I grow up, I want to be a watermelon"), {
      salt: b64("DGv6ra1nlYgDCS1FRnbzlw"),
      privateKey: b64("yfWPiYE-n46HLnH0KqZOF1fJJU3MYrct3AELtAQ-oRw"),
    });
    expect(body.toString("base64url")).toBe(
      "DGv6ra1nlYgDCS1FRnbzlwAAEABBBP4z9KsN6nGRTbVYI_c7VJSPQTBtkgcy27mlmlMoZIIgDll6e3vCYLocInmYWAmS6TlzAC8wEqKK6PBru3jl7A_yl95bQpu6cVPTpK4Mqgkf1CXztLVBSt2Ks3oZwbuwXPXLWyouBWLVWGNWQexSgSxsj_Qulcy4a-fN",
    );
  });

  it("uses a new key and salt for every message, and refuses one that does not fit", async () => {
    const push = await startFakePush();
    const { keys, endpoint } = await push.subscribe();
    const target = { endpoint, ...keys };
    const twice = [encryptMessage(target, Buffer.from("same")), encryptMessage(target, Buffer.from("same"))].map((b) => b.toString("hex"));
    expect(twice[0]!.slice(0, 32)).not.toBe(twice[1]!.slice(0, 32));
    expect(twice[0]).not.toBe(twice[1]);
    expect(encryptMessage(target, Buffer.alloc(MESSAGE_MAX_BYTES)).length).toBe(4096);
    expect(() => encryptMessage(target, Buffer.alloc(MESSAGE_MAX_BYTES + 1))).toThrow(/does not fit/);
    await push.stop();
  });
});

describe("an endpoint from a browser", () => {
  it("is one of the known push services over https, and nothing else", () => {
    for (const good of [
      "https://fcm.googleapis.com/fcm/send/abc:def-_1",
      "https://fcm.googleapis.com/wp/abc",
      "https://updates.push.services.mozilla.com/wpush/v2/abc",
      "https://web.push.apple.com/QOabc",
      "https://wns2-by3p.notify.windows.com/w/?token=abc%3d",
    ]) expect(checkEndpoint(good), good).toBe(good);
    expect(checkEndpoint("https://FCM.googleapis.com:443/fcm/send/a")).toBe("https://fcm.googleapis.com/fcm/send/a");
    for (const bad of [
      "http://fcm.googleapis.com/fcm/send/a",
      "https://fcm.googleapis.com:8443/fcm/send/a",
      "https://fcm.googleapis.com/",
      "https://user:secret@fcm.googleapis.com/fcm/send/a",
      "https://fcm.googleapis.com.evil.example/fcm/send/a",
      "https://evil.example/https://fcm.googleapis.com/a",
      "https://evilpush.apple.com/a",
      "https://.push.apple.com/a",
      "https://fcm.googleapis.com@127.0.0.1/a",
      "https://127.0.0.1/a",
      "https://[::1]/a",
      "https://postgres16-rw.database.svc.cluster.local/a",
      "https://169.254.169.254/latest/meta-data",
      `https://fcm.googleapis.com/${"a".repeat(1000)}`,
      "file:///etc/passwd",
      "",
      null,
      7,
    ]) expect(checkEndpoint(bad), String(bad)).toBeNull();
  });

  it("comes with keys a browser could have made", async () => {
    const push = await startFakePush();
    const { endpoint, keys } = await push.subscribe();
    await push.stop();
    expect(readSubscription({ endpoint, ...keys })).toEqual({ endpoint, ...keys });
    expect(readSubscription({ endpoint, ...keys, auth: "short" })).toBeNull();
    expect(readSubscription({ endpoint, ...keys, p256dh: "A".repeat(87) })).toBeNull();
    expect(readSubscription({ endpoint: "https://evil.example/x", ...keys })).toBeNull();
    expect(readSubscription({})).toBeNull();
  });

  it("is only ever connected to on a public address", async () => {
    for (const address of ["142.250.80.10", "17.57.144.20", "2607:f8b0:4006:80f::200a"]) expect(isPublicAddress(address), address).toBe(true);
    for (const address of [
      "127.0.0.1", "10.1.2.3", "172.16.0.1", "172.31.255.255", "192.168.1.1", "169.254.169.254", "100.64.0.1", "0.0.0.0", "224.0.0.1", "255.255.255.255",
      "::1", "::", "fe80::1", "fd00::1", "::ffff:10.0.0.1", "64:ff9b::a00:1", "2002:a00:1::", "2001:db8::1", "nonsense",
    ]) expect(isPublicAddress(address), address).toBe(false);

    const ask = (addresses: string[], options = {}) =>
      new Promise((resolve) => {
        const dns = ((_name: string, _options: object, done: (e: null, a: object[]) => void) => done(null, addresses.map((address) => ({ address, family: 4 })))) as never;
        publicLookup("fcm.googleapis.com", options, (error, address) => resolve(error?.code ?? address), dns);
      });
    expect(await ask(["142.250.80.10"])).toBe("142.250.80.10");
    expect(await ask(["142.250.80.10"], { all: true })).toEqual([{ address: "142.250.80.10", family: 4 }]);
    expect(await ask(["10.0.0.5"])).toBe("EPRIVATE");
    expect(await ask(["142.250.80.10", "10.0.0.5"])).toBe("EPRIVATE");
    expect(await ask([])).toBe("EPRIVATE");
  });

  it("that resolves to this machine is not connected to by the real sender", async () => {
    // The real node:https and the real lookup, for a name that points to loopback.
    let reached = false;
    const server = createServer(() => (reached = true)).listen(0, "127.0.0.1");
    await new Promise((resolve) => server.once("listening", resolve));
    const { port } = server.address() as { port: number };
    const code = await new Promise((resolve) => {
      httpsRequest(new URL(`https://localhost:${port}/`), { lookup: publicLookup as never }, () => resolve("answered")).on("error", (e: NodeJS.ErrnoException) => resolve(e.code)).end();
    });
    server.close();
    expect([code, reached]).toEqual(["EPRIVATE", false]);
  });
});

describe("posting a message", () => {
  let push: FakePush;
  const keys = generatePushKeys();
  const message: PushMessage = { ttlSeconds: 7200, topic: "a1b2", body: { title: "Gants d’été 🌟", body: "3 for 1g", url: "/", tag: "x" } };
  beforeAll(async () => {
    push = await startFakePush();
  });
  afterAll(() => push.stop());
  beforeEach(() => {
    push.answer(201);
    push.messages.length = 0;
    push.requests.length = 0;
  });
  const sender = (over: Partial<PushSender> = {}): PushSender => ({ keys, contact: "https://wowforever.example.test", request: push.request, timeoutMs: 400, ...over });
  const target = async (host?: string): Promise<PushTarget> => {
    const { endpoint, keys: browser } = await push.subscribe(host);
    return { endpoint, ...browser };
  };

  it("arrives as it was written, signed for the service it goes to", async () => {
    const to = await target("web.push.apple.com");
    expect(await postMessage(sender(), to, message)).toEqual({ outcome: "sent", detail: "201" });
    expect(push.messages).toMatchObject([
      { endpoint: to.endpoint, ttl: 7200, urgency: "high", topic: "a1b2", sender: keys.publicKey, body: message.body, claims: { aud: "https://web.push.apple.com", sub: "https://wowforever.example.test" } },
    ]);
  });

  it("keeps one signature for a while, as Apple asks, and one per service", async () => {
    const [a, b] = [await target(), await target("updates.push.services.mozilla.com")];
    for (const to of [a, a, b]) await postMessage(sender(), to, message);
    const [first, second, other] = push.messages.map((m) => JSON.stringify(m.claims));
    expect(first).toBe(second);
    expect(first).not.toBe(other);
  });

  it("tells a dead address from a service in trouble, follows no redirect and does not wait for ever", async () => {
    const to = await target();
    const outcome = async (answer: Parameters<FakePush["answer"]>[0]) => {
      push.answer(answer);
      return postMessage(sender(), to, message);
    };
    expect(await outcome(410)).toEqual({ outcome: "gone", detail: "410" });
    expect(await outcome(404)).toEqual({ outcome: "gone", detail: "404" });
    for (const status of [400, 403, 413, 429, 500, 503]) expect(await outcome(status)).toEqual({ outcome: "failed", detail: String(status) });
    for (const status of [301, 307, 308]) expect(await outcome(status)).toEqual({ outcome: "failed", detail: String(status) });
    const started = Date.now();
    // It took all of the message, so it may still deliver it.
    expect((await outcome("hang")).outcome).toBe("unclear");
    expect(Date.now() - started).toBeLessThan(2_000);
    expect(push.requests.length).toBe(12);
    // No connection, no message.
    const nowhere: PushSender["request"] = (url, options, done) => httpRequest({ ...options, host: "127.0.0.1", port: 1, path: url.pathname, lookup: undefined }, done);
    expect(await postMessage({ ...sender(), request: nowhere }, to, message)).toEqual({ outcome: "failed", detail: "ECONNREFUSED" });
    const silent: PushSender["request"] = (_, options, done) => httpRequest({ ...options, host: "made-up.invalid", lookup: () => {} }, done);
    expect((await postMessage({ ...sender(), request: silent }, to, message)).outcome).toBe("failed");
  });

  it("sends nothing to an address that is no push service, even from the database", async () => {
    const to = await target();
    expect(await postMessage(sender(), { ...to, endpoint: "https://10.0.0.5/x" }, message)).toEqual({ outcome: "gone", detail: "not a push service" });
    expect(push.requests).toEqual([]);
  });
});

describe("a person's clock", () => {
  const at = (text: string) => new Date(text);
  it("knows their day and hour, also across a change of the clocks", () => {
    expect(localTime(at("2026-12-23T04:30:00Z"), "America/New_York")).toEqual({ day: "2026-12-22", minute: 23 * 60 + 30 });
    expect(localTime(at("2026-12-23T05:00:00Z"), "America/New_York")).toEqual({ day: "2026-12-23", minute: 0 });
    expect(localTime(at("2027-03-14T07:00:00Z"), "America/New_York").minute).toBe(3 * 60);
    expect(localTime(at("2026-12-23T04:30:00Z"), "Asia/Kolkata")).toEqual({ day: "2026-12-23", minute: 10 * 60 });
  });

  it("keeps quiet over midnight, in the daytime, or never", () => {
    const quiet = (quietFrom: number, quietTo: number, minute: number) =>
      isQuiet(new Date(Date.UTC(2026, 11, 22, 0, minute)), { timeZone: "UTC", quietFrom, quietTo, dailyLimit: 5 });
    const night = [23 * 60, 8 * 60] as const;
    expect([22 * 60 + 59, 23 * 60, 0, 7 * 60 + 59, 8 * 60].map((m) => quiet(...night, m))).toEqual([false, true, true, true, false]);
    expect([599, 600, 719, 720].map((m) => quiet(600, 720, m))).toEqual([false, true, true, false]);
    expect([0, 600, 1439].some((m) => quiet(600, 600, m))).toBe(false);
  });

  it("reads and writes times, and knows a time zone when it sees one", () => {
    expect(["23:00", " 08:05 ", "24:00", "8:00", "x"].map(parseMinute)).toEqual([1380, 485, null, null, null]);
    expect([0, 485, 1439].map(minuteText)).toEqual(["00:00", "08:05", "23:59"]);
    expect(["America/New_York", "UTC", "Mars/Olympus", "", null, "x".repeat(80)].map(isTimeZone)).toEqual([true, true, false, false, false, false]);
  });
});

it("names a device by browser and system only", () => {
  const label = (ua: string) => deviceLabel(ua);
  expect(label("Mozilla/5.0 (iPhone; CPU iPhone OS 26_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148")).toBe("Safari on iPhone");
  expect(label("Mozilla/5.0 (iPhone; CPU iPhone OS 26_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) CriOS/143.0 Mobile/15E148 Safari/604.1")).toBe("Chrome on iPhone");
  expect(label("Mozilla/5.0 (Linux; Android 10; K) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/143.0.0.0 Mobile Safari/537.36")).toBe("Chrome on Android");
  expect(label("Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/143.0.0.0 Safari/537.36 Edg/143.0.0.0")).toBe("Edge on Windows");
  expect(label("Mozilla/5.0 (X11; Linux x86_64; rv:146.0) Gecko/20100101 Firefox/146.0")).toBe("Firefox on Linux");
  expect(label("Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/26.1 Safari/605.1.15")).toBe("Safari on Mac");
  expect(deviceLabel("<script>alert(1)</script>")).toBe("A browser");
  expect(deviceLabel(null)).toBe("A browser");
});
