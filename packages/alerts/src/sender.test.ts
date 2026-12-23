import { request as httpRequest } from "node:http";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { sql } from "drizzle-orm";
import { startTestPostgres, type TestPostgres } from "@wow/db/testing";
import { startFakePush, type FakePush, type FakeSubscription } from "@wow/fake-push";
import { DEVICES_MAX, fingerprint, getSettings, listDevices, removeDevice, saveDevice, saveSettings } from "./devices.js";
import { getPushKeys } from "./keys.js";
import { ACCESS_MAX_AGE_MS, errorText, runAlerts, sendTest, type Access, type AlertRun, type AlertSource } from "./sender.js";
import { DEFAULT_SETTINGS } from "./times.js";

// Who gets a message and when, with a real Postgres and a stand-in push
// service. What is worth a message is made up here: each person has a list of
// things to be told. The watchlist's side is tested in @wow/auctions.

const SECRET = "a-test-only-secret-of-thirty-two-chars";
/** 14:00 in New York, far from anyone's quiet hours. */
const AFTERNOON = new Date("2026-12-22T19:00:00Z");
const NIGHT = new Date("2026-12-23T05:00:00Z");
const MORNING = new Date("2026-12-23T13:00:00Z");

let pg: TestPostgres;
let push: FakePush;
let ada: string;
let ben: string;
let news: Map<string, string[]>;
let access: Map<string, Access>;
let asked: { userId: string; maxAgeMs: number | undefined }[];
let logs: string[];

/** Hands out what is in `news` once; taken back when the message's row goes. */
const source: AlertSource = {
  prepare: async () => {},
  waiting: async (db, userIds) => {
    const told = new Set((await db.execute(sql`SELECT what FROM told`)).rows.map((r) => String(r.what)));
    return userIds.filter((id) => (news.get(id) ?? []).some((what) => !told.has(what)));
  },
  claim: async (tx, { userId, messageId }) => {
    const told = new Set((await tx.execute(sql`SELECT what FROM told`)).rows.map((r) => String(r.what)));
    const left = (news.get(userId) ?? []).filter((what) => !told.has(what));
    if (left.length === 0) return null;
    for (const what of left) await tx.execute(sql`INSERT INTO told (what, message_id) VALUES (${what}, ${messageId})`);
    return { title: left.join(" and "), body: "now", url: "/somewhere" };
  },
};

const run = (over: Partial<AlertRun> = {}) =>
  runAlerts({
    db: pg.db,
    secret: SECRET,
    contact: "https://wowforever.example.test",
    source,
    checkAccess: async (userId, options) => {
      asked.push({ userId, maxAgeMs: options?.maxAgeMs });
      return access.get(userId) ?? "ok";
    },
    log: (event) => logs.push(event),
    request: push.request,
    timeoutMs: 300,
    retryAfterMs: 1,
    now: () => AFTERNOON,
    ...over,
  });

async function device(userId: string, label = "Chrome on Android", host?: string): Promise<{ id: string; subscription: FakeSubscription }> {
  const subscription = await push.subscribe(host);
  const saved = await saveDevice(pg.db, { userId, subscription: { endpoint: subscription.endpoint, ...subscription.keys }, label, timeZone: "America/New_York" });
  if (saved.status !== "saved") throw new Error(saved.status);
  return { id: saved.id, subscription };
}
const titles = () => push.messages.map((m) => (m.body as { title: string }).title);
const devices = async (userId: string) => (await listDevices(pg.db, userId)).map((d) => d.label);

beforeAll(async () => {
  pg = await startTestPostgres();
  push = await startFakePush();
  await pg.db.execute(sql`CREATE TABLE told (what text PRIMARY KEY, message_id uuid NOT NULL REFERENCES alert_messages (id) ON DELETE CASCADE)`);
});
afterAll(async () => {
  await push?.stop();
  await pg?.stop();
});
beforeEach(async () => {
  await pg.db.execute(sql`TRUNCATE users, alert_keys CASCADE`);
  const made = await pg.db.execute(sql`INSERT INTO users (email) VALUES ('ada@example.test'), ('ben@example.test') RETURNING id`);
  [ada, ben] = made.rows.map((r) => String(r.id)) as [string, string];
  news = new Map();
  access = new Map();
  asked = [];
  logs = [];
  push.answer(201);
  push.messages.length = 0;
  push.requests.length = 0;
});

describe("a message", () => {
  it("goes to every device of the person it is for, once, and to nobody else", async () => {
    const [phone, desktop] = [await device(ada), await device(ada, "Firefox on Windows", "updates.push.services.mozilla.com")];
    await device(ben);
    news.set(ada, ["a sword"]);
    expect(await run()).toEqual({ sent: 1, failed: 0 });
    expect(push.messages.map((m) => m.endpoint).sort()).toEqual([phone, desktop].map((d) => d.subscription.endpoint).sort());
    expect(push.messages[0]!.body).toMatchObject({ title: "a sword", body: "now", url: "/somewhere" });
    expect(await run()).toEqual({ sent: 0, failed: 0 });
    expect(push.messages).toHaveLength(2);
    expect((await listDevices(pg.db, ada)).every((d) => d.lastSentAt !== null)).toBe(true);
  });

  it("holds all that is new, and is one even when two processes look at once", async () => {
    await device(ada);
    news.set(ada, ["a sword", "a ring"]);
    const results = await Promise.all([run(), run()]);
    expect(results.map((r) => r.sent).sort()).toEqual([0, 1]);
    expect(titles()).toEqual(["a sword and a ring"]);
  });

  it("is not made for someone without a device", async () => {
    news.set(ada, ["a sword"]);
    expect(await run()).toEqual({ sent: 0, failed: 0 });
    expect((await pg.db.execute(sql`SELECT count(*)::int AS n FROM alert_messages`)).rows).toEqual([{ n: 0 }]);
    expect(asked).toEqual([]);
  });
});

describe("quiet hours and the daily limit", () => {
  it("wait for the morning, and then send what is still there", async () => {
    await device(ada);
    news.set(ada, ["a sword", "a ring"]);
    await run({ now: () => NIGHT });
    expect(titles()).toEqual([]);
    news.set(ada, ["a ring"]); // the sword was sold overnight
    await run({ now: () => MORNING });
    expect(titles()).toEqual(["a ring"]);
  });

  it("go by the person's own clock", async () => {
    await device(ada);
    await saveSettings(pg.db, ada, { ...DEFAULT_SETTINGS, timeZone: "Asia/Tokyo" }); // 04:00 there
    news.set(ada, ["a sword"]);
    await run();
    expect(titles()).toEqual([]);
    await saveSettings(pg.db, ada, { ...DEFAULT_SETTINGS, timeZone: "Asia/Tokyo", quietFrom: 0, quietTo: 0 });
    await run();
    expect(titles()).toEqual(["a sword"]);
  });

  it("stop at the limit, say so with the last one, and start again the next day", async () => {
    await device(ada);
    await saveSettings(pg.db, ada, { ...DEFAULT_SETTINGS, dailyLimit: 2 });
    for (const what of ["one", "two", "three"]) {
      news.set(ada, [what]);
      await run();
    }
    expect(titles()).toEqual(["one", "two"]);
    expect(push.messages.map((m) => /last alert today/.test((m.body as { body: string }).body))).toEqual([false, true]);
    await run({ now: () => MORNING });
    expect(titles()).toEqual(["one", "two", "three"]);
  });
});

describe("someone who lost access", () => {
  it("gets nothing, and their devices are forgotten", async () => {
    await device(ada);
    await device(ben);
    news.set(ada, ["a sword"]);
    news.set(ben, ["a ring"]);
    access.set(ada, "revoked");
    expect(await run()).toEqual({ sent: 1, failed: 0 });
    expect(titles()).toEqual(["a ring"]);
    expect([await devices(ada), await devices(ben)]).toEqual([[], ["Chrome on Android"]]);
  });

  it("gets nothing while nobody can say, and hears it later if it is still there", async () => {
    await device(ada);
    news.set(ada, ["a sword"]);
    access.set(ada, "unavailable");
    await run();
    expect(push.requests).toEqual([]);
    access.set(ada, "ok");
    await run();
    expect(titles()).toEqual(["a sword"]);
  });

  it("is noticed within a day even when there is nothing to send, and freshly before every message", async () => {
    await device(ada);
    await run();
    expect(asked).toEqual([{ userId: ada, maxAgeMs: ACCESS_MAX_AGE_MS }]);
    asked.length = 0;
    news.set(ada, ["a sword"]);
    await run();
    expect(asked).toEqual([{ userId: ada, maxAgeMs: ACCESS_MAX_AGE_MS }, { userId: ada, maxAgeMs: undefined }]);
  });
});

describe("one person's trouble", () => {
  it("does not keep the others from hearing", async () => {
    await device(ada);
    await device(ben);
    news.set(ada, ["a sword"]);
    news.set(ben, ["a ring"]);
    const checkAccess = async (userId: string): Promise<Access> => {
      if (userId === ada) throw new Error("no answer");
      return "ok";
    };
    expect(await run({ checkAccess })).toEqual({ sent: 1, failed: 0 });
    expect(titles()).toEqual(["a ring"]);
    expect(await devices(ada)).toEqual(["Chrome on Android"]);
  });

  it("is logged without what the query was about", async () => {
    const error = await pg.db.execute(sql`SELECT ${"https://fcm.googleapis.com/a-made-up-address"}::int`).catch((e: unknown) => e);
    expect(String(error)).toContain("a-made-up-address");
    const failed = await pg.db.execute(sql`SELECT nothing FROM alert_devices WHERE endpoint = ${"a-made-up-address"}`).catch((e: unknown) => e);
    expect(errorText(failed)).toBe('column "nothing" does not exist');
  });
});

describe("a push service in trouble", () => {
  it("that takes a message and never answers is not given the same news again", async () => {
    await device(ada);
    news.set(ada, ["a sword"]);
    push.answer("hang");
    expect(await run()).toEqual({ sent: 0, failed: 1 });
    expect(push.requests).toHaveLength(2);
    push.answer(201);
    await pg.db.execute(sql`UPDATE alert_devices SET failing_since = NULL, last_failed_at = NULL`);
    expect(await run()).toEqual({ sent: 0, failed: 0 });
    expect(titles()).toEqual([]);
  });

  it("that cannot be reached at all leaves the news for later", async () => {
    await device(ada);
    news.set(ada, ["a sword"]);
    const closed: AlertRun["request"] = (url, { method, headers, signal }, done) =>
      httpRequest({ host: "127.0.0.1", port: 1, path: url.pathname, method, headers, signal, agent: false }, done);
    expect(await run({ request: closed })).toEqual({ sent: 0, failed: 1 });
    expect((await pg.db.execute(sql`SELECT count(*)::int AS n FROM alert_messages`)).rows).toEqual([{ n: 0 }]);
  });

  it("gets a second try, then the news waits and nothing counts as told or as sent", async () => {
    await device(ada);
    await saveSettings(pg.db, ada, { ...DEFAULT_SETTINGS, quietFrom: 0, quietTo: 0 }); // this test runs on the real clock
    news.set(ada, ["a sword"]);
    push.answer(503);
    expect(await run()).toEqual({ sent: 0, failed: 1 });
    expect(push.requests).toHaveLength(2);
    expect((await pg.db.execute(sql`SELECT count(*)::int AS n FROM alert_messages`)).rows).toEqual([{ n: 0 }]);
    // Not again at once: a failing device is tried after a minute, then less and less often.
    push.answer(201);
    await run({ now: () => new Date() });
    expect(titles()).toEqual([]);
    await run({ now: () => new Date(Date.now() + 61_000) });
    expect(titles()).toEqual(["a sword"]);
    const row = (await pg.db.execute(sql`SELECT failing_since, last_failed_at FROM alert_devices`)).rows[0];
    expect(row).toEqual({ failing_since: null, last_failed_at: null });
  });

  it("does not keep the person's other devices or other people from hearing", async () => {
    const broken = await device(ada);
    await device(ada, "Safari on iPhone", "web.push.apple.com");
    await device(ben);
    news.set(ada, ["a sword"]);
    news.set(ben, ["a ring"]);
    push.answer("hang", broken.subscription.endpoint);
    expect(await run()).toEqual({ sent: 2, failed: 0 });
    expect(titles().sort()).toEqual(["a ring", "a sword"]);
  });

  it("says when a browser is gone, and that device is removed; so is one that fails for a week", async () => {
    const [gone, failing] = [await device(ada, "Chrome on Android"), await device(ada, "Edge on Windows")];
    await device(ada, "Firefox on Linux");
    push.answer(410, gone.subscription.endpoint);
    await pg.db.execute(sql`UPDATE alert_devices SET failing_since = now() - interval '8 days', last_failed_at = now() WHERE id = ${failing.id}`);
    news.set(ada, ["a sword"]);
    await run();
    expect(await devices(ada)).toEqual(["Firefox on Linux"]);
    expect(logs).toContain("device_removed");
  });
});

describe("a browser that changes hands during a round", () => {
  it("does not show the message of the person before", async () => {
    const { subscription } = await device(ada);
    news.set(ada, ["a sword"]);
    const handedOver: AlertSource = {
      ...source,
      claim: async (tx, input) => {
        await saveDevice(pg.db, { userId: ben, subscription: { endpoint: subscription.endpoint, ...subscription.keys }, label: "Chrome on Android" });
        return source.claim(tx, input);
      },
    };
    expect(await run({ source: handedOver })).toEqual({ sent: 0, failed: 1 });
    expect(push.requests).toEqual([]);
    expect(await devices(ben)).toEqual(["Chrome on Android"]);
  });
});

describe("the site's key pair", () => {
  it("is made once, also by two at the same time, and is unreadable without AUTH_SECRET", async () => {
    const [a, b] = await Promise.all([getPushKeys(pg.db, SECRET), getPushKeys(pg.db, SECRET)]);
    expect(a).toEqual(b);
    expect(await getPushKeys(pg.db, SECRET)).toEqual(a);
    const stored = (await pg.db.execute(sql`SELECT * FROM alert_keys`)).rows;
    expect(stored).toHaveLength(1);
    expect(stored[0]!.public_key).toBe(a.publicKey);
    expect(JSON.stringify(stored)).not.toContain(a.privateKey);
  });

  it("is replaced when AUTH_SECRET changes, which turns every device off", async () => {
    await device(ada);
    const before = await getPushKeys(pg.db, SECRET);
    const after = await getPushKeys(pg.db, "another-test-only-secret-of-32-characters");
    expect(after.publicKey).not.toBe(before.publicKey);
    expect(await devices(ada)).toEqual([]);
  });
});

describe("devices and settings", () => {
  it("belong to one person: nobody lists, removes or tests another's", async () => {
    const { id, subscription } = await device(ada);
    expect(await listDevices(pg.db, ben)).toEqual([]);
    expect(await removeDevice(pg.db, { userId: ben, id })).toBe(false);
    const content = { title: "Test", body: "", url: "/" };
    const test = (userId: string, deviceId = id) => sendTest({ db: pg.db, secret: SECRET, contact: "https://x.example.test", request: push.request, log: () => {} }, { userId, id: deviceId, content });
    expect(await test(ben)).toBe("not_yours");
    expect(await test(ada, "nonsense")).toBe("not_yours");
    expect(push.requests).toEqual([]);
    expect(await test(ada)).toBe("sent");
    expect(await test(ada)).toBe("too_soon");
    expect(push.messages).toMatchObject([{ endpoint: subscription.endpoint, body: { title: "Test", tag: "test" } }]);
    await saveSettings(pg.db, ben, { ...DEFAULT_SETTINGS, dailyLimit: 9 });
    expect((await getSettings(pg.db, ada)).dailyLimit).toBe(DEFAULT_SETTINGS.dailyLimit);
    expect((await listDevices(pg.db, ada))[0]!.fingerprint).toBe(fingerprint(subscription.endpoint));
    expect(await removeDevice(pg.db, { userId: ada, id })).toBe(true);
  });

  it("a browser changes hands with whoever turns alerts on last", async () => {
    const { subscription } = await device(ada);
    await saveDevice(pg.db, { userId: ben, subscription: { endpoint: subscription.endpoint, ...subscription.keys }, label: "Chrome on Android" });
    expect([await devices(ada), await devices(ben)]).toEqual([[], ["Chrome on Android"]]);
    news.set(ada, ["a sword"]);
    await run();
    expect(push.messages).toEqual([]);
  });

  it("are at most ten, and a page cannot add an address that is no push service", async () => {
    for (let i = 0; i < DEVICES_MAX; i++) await device(ada);
    const more = await push.subscribe();
    const save = (endpoint: string) => saveDevice(pg.db, { userId: ada, subscription: { endpoint, ...more.keys }, label: "x" });
    expect(await save(more.endpoint)).toEqual({ status: "full" });
    expect(await save("https://10.0.0.5/admin")).toEqual({ status: "bad_subscription" });
  });

  it("start with the browser's time zone, keep what the person chose, and refuse nonsense", async () => {
    const subscription = await push.subscribe();
    await saveDevice(pg.db, { userId: ada, subscription: { endpoint: subscription.endpoint, ...subscription.keys }, label: "x", timeZone: "Europe/Berlin" });
    expect(await getSettings(pg.db, ada)).toEqual({ ...DEFAULT_SETTINGS, timeZone: "Europe/Berlin" });
    await device(ada); // from New York this time
    expect((await getSettings(pg.db, ada)).timeZone).toBe("Europe/Berlin");
    for (const wrong of [{ timeZone: "Mars/Olympus" }, { quietFrom: 1440 }, { quietTo: -1 }, { dailyLimit: 0 }, { dailyLimit: 21 }, { dailyLimit: 1.5 }]) {
      expect(await saveSettings(pg.db, ada, { ...DEFAULT_SETTINGS, ...wrong }), JSON.stringify(wrong)).toBe(false);
    }
  });

  it("go with the person", async () => {
    await device(ada);
    await getPushKeys(pg.db, SECRET);
    await pg.db.execute(sql`DELETE FROM users WHERE id = ${ada}`);
    const left = await pg.db.execute(sql`SELECT (SELECT count(*) FROM alert_devices)::int AS devices, (SELECT count(*) FROM alert_settings)::int AS settings`);
    expect(left.rows).toEqual([{ devices: 0, settings: 0 }]);
  });
});
