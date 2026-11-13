/* Service worker notifikasi desktop FMS. Hanya menangani push + klik notifikasi; tidak menyimpan cache atau halaman (tidak ada mode offline). */
self.addEventListener("install", () => self.skipWaiting());
self.addEventListener("activate", (event) => event.waitUntil(self.clients.claim()));

self.addEventListener("push", (event) => {
  let d = {};
  try { d = event.data ? event.data.json() : {}; } catch { d = { t: "Financial Management System", b: event.data ? event.data.text() : "" }; }
  const title = typeof d.t === "string" && d.t ? d.t : "Financial Management System";
  const url = typeof d.u === "string" && d.u.charAt(0) === "/" && d.u.charAt(1) !== "/" ? d.u : "/";
  const options = { body: typeof d.b === "string" ? d.b : "", icon: "/icon.png", badge: "/icon.png", data: { url } };
  if (typeof d.g === "string" && d.g) { options.tag = d.g; options.renotify = true; }
  // Peramban mewajibkan setiap push menampilkan notifikasi (userVisibleOnly).
  event.waitUntil(self.registration.showNotification(title, options));
});

self.addEventListener("notificationclick", (event) => {
  event.notification.close();
  const target = new URL((event.notification.data && event.notification.data.url) || "/", self.location.origin).href;
  event.waitUntil((async () => {
    const windows = await self.clients.matchAll({ type: "window", includeUncontrolled: true });
    for (const w of windows) {
      if (w.url.indexOf(self.location.origin) === 0) { await w.focus(); if ("navigate" in w) await w.navigate(target); return; }
    }
    await self.clients.openWindow(target);
  })());
});
