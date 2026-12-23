// The site's service worker (ADR-012). It shows alerts and opens the page they
// are about, and does nothing else: it caches nothing and touches no request.
// Plain JavaScript, served as it is.
/* global self */

self.addEventListener("install", () => self.skipWaiting());
self.addEventListener("activate", (event) => event.waitUntil(self.clients.claim()));

self.addEventListener("push", (event) => {
  let message = {};
  try {
    message = event.data.json();
  } catch {
    // Something always has to be shown: a browser takes the permission away from a site that stays silent.
  }
  const text = (value, otherwise) => (typeof value === "string" && value ? value : otherwise);
  event.waitUntil(
    self.registration.showNotification(text(message.title, "Your watchlist"), {
      body: text(message.body, "Something you watch can be bought."),
      // The same alert arriving twice shows once.
      tag: text(message.tag, "alert"),
      icon: "/icons/app-192.png",
      badge: "/icons/badge-96.png",
      data: { url: text(message.url, "/auctions/watchlist") },
    }),
  );
});

self.addEventListener("notificationclick", (event) => {
  event.notification.close();
  const asked = new URL(event.notification.data?.url ?? "/", self.location.origin);
  // Only ever a page of this site.
  const url = asked.origin === self.location.origin ? asked.href : self.location.origin;
  event.waitUntil(
    (async () => {
      const windows = await self.clients.matchAll({ type: "window", includeUncontrolled: true });
      const open = windows.find((client) => client.url === url) ?? windows[0];
      if (!open) return self.clients.openWindow(url);
      await open.focus();
      if (open.url !== url) {
        // A window this worker does not control cannot be sent anywhere; open a new one then.
        await open.navigate(url).catch(() => self.clients.openWindow(url));
      }
    })(),
  );
});
