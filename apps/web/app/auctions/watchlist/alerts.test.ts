import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { runInNewContext } from "node:vm";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { sql } from "drizzle-orm";
import { fingerprint, getSettings, listDevices, saveSettings } from "@wow/alerts";
import { countWatches, saveWatch } from "@wow/auctions";
import { writeListings } from "@wow/auctions/testing/market";
import { startTestPostgres, type TestPostgres } from "@wow/db/testing";
import { defaultPersonas, startFakeOidc, type FakeOidc } from "@wow/fake-oidc";
import { startFakePush, type FakePush } from "@wow/fake-push";
import { pushSupport } from "@/lib/push-device";

// Alerts through the web app: a member signs in at the stand-in Authentik,
// turns alerts on, and the app's own sender reaches the stand-in push service,
// which opens the message with the browser's key. Someone who lost access gets
// nothing. The service worker and what a browser can do are at the end.

const BASE = "http://localhost:3000";
const GROUP = "wowforever-test";
const CLIENT = { clientId: "wowforever-test", clientSecret: "test-only-client-secret" };
const BLADE = 900_001;

let signedIn: string | null = null;
vi.mock("@/lib/session", () => ({
  requireViewer: async (next: string) => {
    if (!signedIn) throw new Error(`redirect to sign-in, then ${next}`);
    return { userId: signedIn };
  },
}));
vi.mock("next/cache", () => ({ revalidatePath: () => {} }));
vi.mock("next/headers", () => ({ headers: async () => new Headers({ "user-agent": "Mozilla/5.0 (Linux; Android 10; K) AppleWebKit/537.36 Chrome/143.0.0.0 Mobile Safari/537.36" }) }));

let pg: TestPostgres;
let idp: FakeOidc;
let push: FakePush;
let actions: typeof import("./alert-actions");
let web: typeof import("@/alerts");
let auth: typeof import("../../api/auth/[...all]/route");
let start: typeof import("../../signin/start/route");
let ada: string;
let marketId: number;

/** Through the real sign-in, so that the site holds a grant it can ask Authentik with. */
async function signIn(persona: string): Promise<string> {
  const jar = new Map<string, string>();
  const keep = (res: Response) => {
    for (const line of res.headers.getSetCookie()) {
      const [name, ...value] = line.split(";")[0]!.split("=");
      jar.set(name!, value.join("="));
    }
  };
  const begun = await start.POST(
    new Request(`${BASE}/signin/start`, { method: "POST", headers: { "content-type": "application/x-www-form-urlencoded", origin: BASE }, body: new URLSearchParams({ next: "/" }) }),
  );
  keep(begun);
  const authorize = new URL(begun.headers.get("location")!);
  authorize.searchParams.set("persona", persona);
  const back = (await fetch(authorize, { redirect: "manual" })).headers.get("location")!;
  await auth.GET(new Request(back, { headers: { cookie: [...jar].map(([k, v]) => `${k}=${v}`).join("; ") } }));
  return String((await pg.db.execute(sql`SELECT id FROM users ORDER BY created_at DESC LIMIT 1`)).rows[0]!.id);
}
const staleCheck = () => pg.db.execute(sql`UPDATE users SET membership_checked_at = now() - interval '10 minutes'`);
const turnOn = async () => {
  const { endpoint, keys } = await push.subscribe();
  return { endpoint, ...(await actions.turnOnAlerts({ endpoint, ...keys, timeZone: "UTC" })) };
};
const titles = () => push.messages.map((m) => (m.body as { title: string }).title);

beforeAll(async () => {
  pg = await startTestPostgres();
  push = await startFakePush();
  idp = await startFakeOidc({ client: { ...CLIENT, redirectUris: [`${BASE}/api/auth/callback/authentik`] }, personas: defaultPersonas(GROUP) });
  Object.assign(process.env, {
    SITE_URL: BASE,
    DATABASE_URL: pg.url,
    AUTH_SECRET: "test-secret-that-is-at-least-thirty-two-characters",
    AUTH_ALLOWED_GROUP: GROUP,
    OIDC_ISSUER: idp.issuer,
    OIDC_CLIENT_ID: CLIENT.clientId,
    OIDC_CLIENT_SECRET: CLIENT.clientSecret,
    DEV_PUSH_SERVICE: push.origin,
  });
  auth = await import("../../api/auth/[...all]/route");
  start = await import("../../signin/start/route");
  actions = await import("./alert-actions");
  web = await import("@/alerts");
  ({ marketId } = await writeListings(pg.db, { at: new Date(Date.now() - 5 * 60_000), listings: [[BLADE, [500, 900]]] }));
});
afterAll(async () => {
  await idp?.stop();
  await push?.stop();
  await pg?.stop();
});
beforeEach(async () => {
  await pg.db.execute(sql`TRUNCATE users, rate_limit CASCADE`);
  push.messages.length = 0;
  push.requests.length = 0;
  idp.setOutage(false);
  idp.personas.get("member")!.groups = [GROUP];
  ada = await signIn("member");
  signedIn = ada;
});

describe("turning alerts on", () => {
  it("remembers the browser by kind only, and a test arrives at once", async () => {
    const { id, endpoint, error } = await turnOn();
    expect(error).toBeNull();
    expect(await listDevices(pg.db, ada)).toMatchObject([{ id, label: "Chrome on Android", fingerprint: fingerprint(endpoint) }]);
    expect((await getSettings(pg.db, ada)).timeZone).toBe("UTC");
    expect(await actions.testAlert(id!)).toBe("Test alert sent.");
    expect(push.messages).toMatchObject([{ endpoint, sender: await web.publicPushKey(), claims: { sub: BASE }, body: { title: "Alerts are on", url: "/auctions/watchlist" } }]);
    expect(await actions.testAlert(id!)).toMatch(/ten seconds/);
    await actions.turnOffAlerts(id!);
    expect(await listDevices(pg.db, ada)).toEqual([]);
    expect(await actions.testAlert(id!)).toMatch(/off for this device/);
  });

  it("takes no address that is not a push service, and nothing from someone who is not signed in", async () => {
    const { keys } = await push.subscribe();
    const wrong = await actions.turnOnAlerts({ endpoint: "https://10.0.0.5/x", ...keys, timeZone: "UTC" });
    expect(wrong).toMatchObject({ id: null, error: expect.stringMatching(/push service/) as string });
    expect((await actions.turnOnAlerts(null as never)).id).toBeNull();
    signedIn = null;
    await expect(turnOn()).rejects.toThrow(/sign-in/);
    await expect(actions.testAlert("x")).rejects.toThrow(/sign-in/);
    await expect(actions.turnOffAlerts("x")).rejects.toThrow(/sign-in/);
  });

  it("saves quiet hours as people write them, and says what is wrong", async () => {
    await turnOn();
    const save = (fields: Record<string, string>) => {
      const form = new FormData();
      for (const [name, value] of Object.entries({ zone: "Europe/Berlin", from: "22:30", to: "07:00", limit: "3", ...fields })) form.set(name, value);
      return actions.saveAlertSettings({ message: null, failed: false }, form);
    };
    expect(await save({})).toEqual({ message: "Saved.", failed: false });
    const saved = { timeZone: "Europe/Berlin", quietFrom: 1350, quietTo: 420, dailyLimit: 3 };
    expect(await getSettings(pg.db, ada)).toEqual(saved);
    for (const wrong of [{ from: "late" }, { to: "25:00" }, { limit: "0" }, { limit: "99" }, { limit: "" }, { zone: "Nowhere" }] as Record<string, string>[]) expect((await save(wrong)).failed).toBe(true);
    expect(await getSettings(pg.db, ada)).toEqual(saved);
  });
});

describe("the sender in the web app", () => {
  beforeEach(async () => {
    await turnOn();
    await saveSettings(pg.db, ada, { timeZone: "UTC", quietFrom: 0, quietTo: 0, dailyLimit: 5 });
    await saveWatch(pg.db, { userId: ada, marketId, itemId: BLADE, suffixId: null, target: 500 });
  });

  it("tells a member once, after asking Authentik again", async () => {
    await staleCheck();
    expect(await web.alertRound()).toEqual({ sent: 1, failed: 0 });
    expect(titles()).toEqual([`Item ${BLADE}: 5s`]);
    expect(await web.alertRound()).toEqual({ sent: 0, failed: 0 });
    expect((await countWatches(pg.db, ada)).fresh).toBe(1);
  });

  it("tells nobody who lost access, and forgets their devices", async () => {
    await staleCheck();
    idp.personas.get("member")!.groups = [];
    expect(await web.alertRound()).toEqual({ sent: 0, failed: 0 });
    expect(push.requests).toEqual([]);
    expect(await listDevices(pg.db, ada)).toEqual([]);
  });

  it("waits while Authentik is away, and tells then", async () => {
    await staleCheck();
    idp.setOutage(true);
    expect(await web.alertRound()).toEqual({ sent: 0, failed: 0 });
    expect(push.requests).toEqual([]);
    idp.setOutage(false);
    expect(await web.alertRound()).toEqual({ sent: 1, failed: 0 });
  });
});

describe("the service worker", () => {
  type Listener = (event: Record<string, unknown>) => void;
  /** The real file in a made-up worker. */
  function worker(windows: { url: string; focus: () => Promise<void>; navigate: (url: string) => Promise<void> }[] = []) {
    const listeners = new Map<string, Listener>();
    const shown: [string, { body: string; tag: string; data: { url: string } }][] = [];
    const opened: string[] = [];
    const self = {
      location: { origin: "https://site.example.test" },
      addEventListener: (type: string, listener: Listener) => listeners.set(type, listener),
      registration: { showNotification: async (...args: (typeof shown)[number]) => void shown.push(args) },
      clients: { matchAll: async () => windows, openWindow: async (url: string) => void opened.push(url) },
    };
    runInNewContext(readFileSync(fileURLToPath(new URL("../../../public/sw.js", import.meta.url)), "utf8"), { self, URL });
    const fire = async (type: string, event: Record<string, unknown>) => {
      let done: unknown;
      listeners.get(type)!({ ...event, waitUntil: (work: unknown) => (done = work) });
      await done;
    };
    return { shown, opened, fire };
  }
  const click = (url: unknown) => ({ notification: { close: () => {}, data: { url } } });

  it("shows what came, and always shows something", async () => {
    const { shown, fire } = worker();
    await fire("push", { data: { json: () => ({ title: "Blade: 5s", body: "1 for 5s", url: "/auctions/items/1", tag: "t1" }) } });
    await fire("push", { data: null });
    await fire("push", { data: { json: () => ({ title: 7 }) } });
    expect(shown[0]).toEqual(["Blade: 5s", expect.objectContaining({ body: "1 for 5s", tag: "t1", data: { url: "/auctions/items/1" } })]);
    expect(shown.slice(1).map(([title]) => title)).toEqual(["Your watchlist", "Your watchlist"]);
  });

  it("opens the page a message is about, in the window that is there, and never another site", async () => {
    const fresh = worker();
    await fresh.fire("notificationclick", click("/auctions/watchlist"));
    for (const foreign of ["https://evil.example/x", "//evil.example/x", undefined]) await fresh.fire("notificationclick", click(foreign));
    expect(fresh.opened).toEqual(["https://site.example.test/auctions/watchlist", "https://site.example.test", "https://site.example.test", "https://site.example.test/"]);

    const did: string[] = [];
    const open = { url: "https://site.example.test/crafting", focus: async () => void did.push("focus"), navigate: async (url: string) => void did.push(url) };
    const used = worker([open]);
    await used.fire("notificationclick", click("/auctions/watchlist"));
    expect([did, used.opened]).toEqual([["focus", "https://site.example.test/auctions/watchlist"], []]);
  });
});

it("knows what a browser can do: an iPhone needs the Home Screen, and only a tab on one is told so", () => {
  const browser = (userAgent: string, over: { push?: boolean; permission?: string; standalone?: boolean; touch?: number } = {}) =>
    pushSupport({
      navigator: { userAgent, maxTouchPoints: over.touch ?? 0, serviceWorker: {}, standalone: over.standalone },
      matchMedia: () => ({ matches: over.standalone ?? false }),
      ...(over.push === false ? {} : { PushManager: {}, Notification: { permission: over.permission ?? "default" } }),
    } as never);
  const iphone = "Mozilla/5.0 (iPhone; CPU iPhone OS 26_1 like Mac OS X) AppleWebKit/605.1.15";
  const mac = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15";
  expect(browser(iphone, { push: false })).toBe("home_screen_first");
  expect(browser(mac, { push: false, touch: 5 })).toBe("home_screen_first"); // an iPad
  expect(browser(mac, { push: false })).toBe("none");
  expect(browser(iphone, { push: false, standalone: true })).toBe("none"); // too old for push
  expect(browser(iphone, { standalone: true })).toBe("ready");
  expect(browser("Android Chrome", { permission: "denied" })).toBe("blocked");
  expect(browser("Android Chrome", { permission: "granted" })).toBe("ready");
});
