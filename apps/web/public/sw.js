// Team PM service worker: shows push notifications and opens the task when one is clicked.
// It caches nothing, so the app always loads fresh from the server.
self.addEventListener("install", () => self.skipWaiting());
self.addEventListener("activate", (event) => event.waitUntil(self.clients.claim()));

self.addEventListener("push", (event) => {
  let msg = { title: "Team PM", body: "", url: "/", tag: "team-pm" };
  try { msg = { ...msg, ...event.data.json() }; } catch { /* keep the defaults */ }
  // Only paths inside this app are opened, whatever the message says.
  const url = typeof msg.url === "string" && msg.url.startsWith("/") && !msg.url.startsWith("//") ? msg.url : "/";
  event.waitUntil(self.registration.showNotification(String(msg.title).slice(0, 100), {
    body: String(msg.body).slice(0, 300),
    tag: String(msg.tag).slice(0, 64),
    renotify: true,
    icon: "/icon-192.png?v=2",
    badge: "/badge-96.png?v=2",
    data: { url },
  }));
});

self.addEventListener("notificationclick", (event) => {
  event.notification.close();
  const url = new URL(event.notification.data?.url || "/", self.location.origin).href;
  event.waitUntil((async () => {
    const tabs = await self.clients.matchAll({ type: "window", includeUncontrolled: true });
    const tab = tabs.find((c) => new URL(c.url).origin === self.location.origin);
    if (tab) { await tab.focus(); return tab.navigate(url); }
    return self.clients.openWindow(url);
  })());
});
