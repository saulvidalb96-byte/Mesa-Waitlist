// Mesa service worker: shows staff alerts and opens the app when one is tapped.
self.addEventListener("install", () => self.skipWaiting());
self.addEventListener("activate", e => e.waitUntil(self.clients.claim()));

self.addEventListener("push", event => {
  let m = { title: "Mesa", body: "", url: "/", tag: undefined };
  try { m = { ...m, ...event.data.json() }; } catch { if (event.data) m.body = event.data.text(); }
  event.waitUntil(self.registration.showNotification(m.title, {
    body: m.body, tag: m.tag, renotify: Boolean(m.tag), data: { url: m.url || "/" },
    icon: "/icon-512.png", badge: "/icon-180.png", vibrate: [120, 60, 120],
  }));
});

self.addEventListener("notificationclick", event => {
  event.notification.close();
  const url = new URL((event.notification.data && event.notification.data.url) || "/", self.location.origin).href;
  event.waitUntil((async () => {
    const wins = await self.clients.matchAll({ type: "window", includeUncontrolled: true });
    for (const w of wins) {
      if (new URL(w.url).origin === self.location.origin) { await w.focus(); if ("navigate" in w) w.navigate(url); return; }
    }
    await self.clients.openWindow(url);
  })());
});
