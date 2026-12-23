// The browser's side of alerts (ADR-012): what this device can do, and its
// subscription at its push service. Browser code only; nothing here talks to
// the site.

export type Support =
  | "ready"
  /** An iPhone or iPad gives push only to a site opened from the Home Screen. */
  | "home_screen_first"
  /** The person, or their device's settings, said no. Only they can undo it. */
  | "blocked"
  | "none";

/** iPads call themselves Macs; a Mac has no touch screen. */
const isAppleMobile = (n: Pick<Navigator, "userAgent" | "maxTouchPoints">): boolean =>
  /iPhone|iPad|iPod/.test(n.userAgent) || (/Macintosh/.test(n.userAgent) && n.maxTouchPoints > 1);

export function pushSupport(w: Window & typeof globalThis = window): Support {
  if (!("serviceWorker" in w.navigator) || !("PushManager" in w) || !("Notification" in w)) {
    const opened = w.matchMedia("(display-mode: standalone)").matches || (w.navigator as Navigator & { standalone?: boolean }).standalone === true;
    return isAppleMobile(w.navigator) && !opened ? "home_screen_first" : "none";
  }
  return w.Notification.permission === "denied" ? "blocked" : "ready";
}

const WORKER = "/sw.js";

async function currentSubscription(): Promise<PushSubscription | null> {
  const registration = await navigator.serviceWorker.getRegistration("/");
  return (await registration?.pushManager.getSubscription()) ?? null;
}

async function fingerprint(endpoint: string): Promise<string> {
  const hash = new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(endpoint)));
  return btoa(String.fromCharCode(...hash)).replaceAll("+", "-").replaceAll("/", "_").replaceAll("=", "");
}

/**
 * Which of the person's devices this browser is, by fingerprint, or null. A
 * subscription that is not among theirs is ended: alerts were turned off for it
 * elsewhere, or it belongs to someone else who used this browser.
 */
export async function findThisDevice(fingerprints: readonly string[]): Promise<string | null> {
  const subscription = await currentSubscription();
  if (!subscription) return null;
  const own = await fingerprint(subscription.endpoint);
  if (fingerprints.includes(own)) return own;
  await subscription.unsubscribe();
  return null;
}

export interface NewSubscription {
  endpoint: string;
  p256dh: string;
  auth: string;
  fingerprint: string;
}

/** Asks for permission, which has to happen right inside a tap, and subscribes. Null when the person said no. */
export async function subscribe(publicKey: string): Promise<NewSubscription | null> {
  if ((await Notification.requestPermission()) !== "granted") return null;
  await navigator.serviceWorker.register(WORKER, { scope: "/" });
  const registration = await navigator.serviceWorker.ready;
  // One from an earlier time may be tied to another key.
  await (await registration.pushManager.getSubscription())?.unsubscribe();
  const key = Uint8Array.from(atob(publicKey.replaceAll("-", "+").replaceAll("_", "/")), (c) => c.charCodeAt(0));
  const subscription = await registration.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: key });
  const { keys } = subscription.toJSON();
  return { endpoint: subscription.endpoint, p256dh: keys?.p256dh ?? "", auth: keys?.auth ?? "", fingerprint: await fingerprint(subscription.endpoint) };
}

/** Ends this browser's subscription, whoever it was for. */
export async function unsubscribe(): Promise<void> {
  if (!("serviceWorker" in navigator) || !("PushManager" in window)) return;
  await (await currentSubscription())?.unsubscribe();
}
