import { expect, test, type BrowserContext, type Page } from "@playwright/test";
import { PrismaClient } from "@prisma/client";
import { login, openUserMenu } from "./helpers";

/**
 * Notifikasi desktop pada build produksi: halaman pengaturan, izin peramban, pendaftaran perangkat, pilihan kategori per peran, uji kirim,
 * dan penerimaan push oleh service worker NYATA (CDP `ServiceWorker.deliverPushMessage`). Layanan push peramban (FCM/Mozilla/Apple) tidak dapat dijangkau dari CI,
 * sehingga `PushManager.subscribe` digantikan langganan tiruan berendpoint FCM; enkripsi + pengiriman server diuji di tes integrasi/unit.
 */
test.describe.configure({ mode: "serial" });
// Wajib Chromium PENUH (headless baru), bukan chrome-headless-shell bawaan Playwright: headless shell selalu melaporkan izin notifikasi "denied" (tidak ada UI notifikasi),
// sehingga tombol Aktifkan memang nonaktif dan service worker tidak dapat menampilkan notifikasi. Di CI `playwright install chromium` memasang kedua varian.
test.use({ channel: "chromium" });
const ORIGIN = { Origin: "http://127.0.0.1:3100" };
const KEYS = { p256dh: "BNcRdreALRFXTkOOUHK1EtK2wtaz5Ry4YfYCA_0QTpQtUbVlUls0VJXg7A8u-Ts1XbjhazAkj7I99e8QcYP7DkM", auth: "tBHItJI5svbpez7KI4CCXg" };

/** Ganti PushManager.subscribe/getSubscription dengan langganan tiruan yang bertahan antar-muat-ulang (localStorage). */
async function fakePushManager(ctx: BrowserContext, tag: string) {
  await ctx.addInitScript(({ tag, keys }) => {
    const K = `e2e-push-${tag}`;
    const make = (endpoint: string) => ({
      endpoint,
      toJSON: () => ({ endpoint, keys }),
      unsubscribe: async () => { localStorage.removeItem(K); return true; },
    });
    PushManager.prototype.getSubscription = async () => { const e = localStorage.getItem(K); return e ? (make(e) as unknown as PushSubscription) : null; };
    PushManager.prototype.subscribe = async () => {
      const e = `https://fcm.googleapis.com/fcm/send/e2e-${tag}-${Math.random().toString(36).slice(2)}`;
      localStorage.setItem(K, e);
      return make(e) as unknown as PushSubscription;
    };
  }, { tag, keys: KEYS });
}

const db = new PrismaClient({ datasources: { db: { url: process.env.TEST_DATABASE_URL! } } });
test.afterAll(async () => { await db.$disconnect(); });
/** Bersihkan perangkat milik pengguna yang sedang masuk + antrean sisa (layanan push sungguhan mungkin menolak langganan tiruan dan memicu percobaan ulang di latar belakang). */
async function cleanup(page: Page) {
  const list = (await (await page.request.get("/api/account/notifications")).json()).data.devices as { id: string }[];
  for (const d of list) expect((await page.request.delete(`/api/account/notifications/subscriptions/${d.id}`, { headers: ORIGIN })).status()).toBe(200);
  await db.notificationOutbox.deleteMany();
}

/** Id kategori notifikasi yang ditawarkan SERVER kepada pengguna yang sedang masuk (menurut izin perannya). */
const categoryIds = async (page: Page) => ((await (await page.request.get("/api/account/notifications")).json()).data.categories as { id: string }[]).map((c) => c.id);

const toast = (page: Page, re: RegExp) => expect(page.locator("[aria-live=polite]").getByText(re)).toBeVisible();

test("Finance Manager: menu pengguna → halaman; izin diberikan → perangkat terdaftar; kategori sesuai peran; matikan satu kategori", async ({ browser }) => {
  const ctx = await browser.newContext({ baseURL: "http://127.0.0.1:3100" });
  await ctx.grantPermissions(["notifications"], { origin: "http://127.0.0.1:3100" });
  await fakePushManager(ctx, "fm");
  const page = await ctx.newPage();
  await login(page, "finance");
  expect(await page.evaluate(() => Notification.permission), "peramban uji harus Chromium penuh (headless shell menolak izin notifikasi)").toBe("granted");

  await openUserMenu(page);
  await page.getByRole("menuitem", { name: "Notifikasi desktop" }).click();
  await expect(page).toHaveURL(/\/notifications$/);
  await expect(page.getByRole("heading", { name: "Notifikasi Desktop" })).toBeVisible();
  await expect(page.getByText("Belum aktif", { exact: true })).toBeVisible();
  await expect(page.getByTestId("push-test")).toBeDisabled(); // belum ada perangkat

  // Kategori sesuai izin Finance Manager (antrean persetujuan), bukan hasil keputusan untuk staf.
  await expect(page.getByTestId("pref-invoice.submitted")).toBeChecked();
  await expect(page.getByTestId("pref-entry.pending")).toBeChecked();
  await expect(page.getByTestId("pref-overdue.digest")).toBeChecked();
  await expect(page.getByTestId("pref-integration.exception")).toBeChecked(); // pengecualian integrasi: Finance Manager & Administrator
  expect(await categoryIds(page)).toContain("integration.exception"); // sama di server (bukan hanya tampilan)
  await expect(page.getByTestId("pref-invoice.returned")).toHaveCount(0);
  await expect(page.getByTestId("pref-security.lockout")).toHaveCount(0);

  await page.getByTestId("push-enable").click();
  await toast(page, /Notifikasi desktop aktif di perangkat ini/);
  await expect(page.getByText("Aktif di perangkat ini", { exact: true })).toBeVisible();
  await expect(page.getByTestId("push-device")).toHaveCount(1);
  await expect(page.getByTestId("push-device")).toContainText("Perangkat ini");

  // Server hanya menyimpan sidik jari + label, tidak mengembalikan endpoint/kunci.
  const s = (await (await page.request.get("/api/account/notifications")).json()).data;
  expect(s.configured).toBe(true);
  expect(s.devices).toHaveLength(1);
  expect(JSON.stringify(s)).not.toContain("fcm.googleapis.com");
  expect(JSON.stringify(s)).not.toContain(KEYS.auth);

  // Muat ulang: status perangkat ini dikenali kembali dari langganan peramban.
  await page.reload();
  await expect(page.getByText("Aktif di perangkat ini", { exact: true })).toBeVisible();

  // Matikan satu kategori → tersimpan di server (bertahan setelah muat ulang).
  await page.getByTestId("pref-entry.pending").uncheck();
  await expect.poll(async () => ((await (await page.request.get("/api/account/notifications")).json()).data.categories as { id: string; enabled: boolean }[]).find((c) => c.id === "entry.pending")!.enabled).toBe(false);
  await page.reload();
  await expect(page.getByTestId("pref-entry.pending")).not.toBeChecked();
  await page.getByTestId("pref-entry.pending").check();

  // Matikan di perangkat ini → daftar kosong; tanpa perangkat, uji kirim ditolak server (409).
  await page.getByTestId("push-disable").click();
  await toast(page, /dimatikan di perangkat ini/);
  await expect(page.getByTestId("push-device")).toHaveCount(0);
  await expect(page.getByText("Belum aktif", { exact: true })).toBeVisible();
  await expect(page.getByTestId("push-test")).toBeDisabled();
  expect((await page.request.post("/api/account/notifications/test", { headers: ORIGIN, data: {} })).status()).toBe(409);

  // Daftar ulang lalu uji kirim: layanan push sungguhan menjawab langganan tiruan ini dengan penolakan/"tidak dikenal" (bergantung jaringan CI), jadi hasilnya boleh
  // "belum diterima" ATAU "perangkat dihapus" — yang dijaga: server menjawab 200 dengan bentuk yang benar dan UI menjelaskan hasilnya.
  await page.getByTestId("push-enable").click();
  await toast(page, /Notifikasi desktop aktif di perangkat ini/);
  const resp = page.waitForResponse((r) => r.url().endsWith("/api/account/notifications/test"));
  await page.getByTestId("push-test").click();
  const r = await resp;
  expect(r.status()).toBe(200);
  const body = (await r.json()).data as { delivered: boolean; devices: number; devicesRemoved: number };
  expect(typeof body.delivered).toBe("boolean");
  expect(body.devices).toBe(1);
  expect([0, 1]).toContain(body.devicesRemoved);
  await toast(page, /Notifikasi uji dikirim|belum menerima kiriman|sudah tidak berlaku/);
  await cleanup(page);
  await ctx.close();
});

test("service worker nyata menampilkan push yang diterima dan membuka tautan lokal saat diklik", async ({ browser }) => {
  const ctx = await browser.newContext({ baseURL: "http://127.0.0.1:3100" });
  await ctx.grantPermissions(["notifications"], { origin: "http://127.0.0.1:3100" });
  await fakePushManager(ctx, "sw");
  const page = await ctx.newPage();
  await login(page, "finance");
  expect(await page.evaluate(() => Notification.permission), "peramban uji harus Chromium penuh (headless shell menolak izin notifikasi)").toBe("granted");
  await page.goto("/notifications");
  await page.getByTestId("push-enable").click();
  await toast(page, /Notifikasi desktop aktif/);

  const cdp = await ctx.newCDPSession(page);
  const regIds = new Set<string>();
  cdp.on("ServiceWorker.workerRegistrationUpdated", (e: { registrations: { registrationId: string; scopeURL: string }[] }) => { for (const r of e.registrations) if (r.scopeURL.startsWith("http://127.0.0.1:3100")) regIds.add(r.registrationId); });
  await cdp.send("ServiceWorker.enable");
  await expect.poll(() => regIds.size, { timeout: 15_000 }).toBeGreaterThan(0);

  await cdp.send("ServiceWorker.deliverPushMessage", {
    origin: "http://127.0.0.1:3100", registrationId: [...regIds][0]!,
    data: JSON.stringify({ t: "Invoice menunggu verifikasi", b: "CV Uji — diajukan oleh Staf", u: "/invoices?status=SUBMITTED", g: "e2e-push", c: "invoice.submitted" }),
  });
  await expect.poll(async () => page.evaluate(async () => (await (await navigator.serviceWorker.ready).getNotifications()).map((n) => ({ title: n.title, body: n.body, url: (n.data as { url?: string } | null)?.url, tag: n.tag }))), { timeout: 15_000 })
    .toEqual([{ title: "Invoice menunggu verifikasi", body: "CV Uji — diajukan oleh Staf", url: "/invoices?status=SUBMITTED", tag: "e2e-push" }]);

  // Muatan jahat: tautan lain-origin dinetralkan ke beranda.
  await cdp.send("ServiceWorker.deliverPushMessage", { origin: "http://127.0.0.1:3100", registrationId: [...regIds][0]!, data: JSON.stringify({ t: "x", b: "y", u: "https://evil.example/phish", g: "e2e-evil" }) });
  await expect.poll(async () => page.evaluate(async () => (await (await navigator.serviceWorker.ready).getNotifications({ tag: "e2e-evil" })).map((n) => (n.data as { url?: string }).url)), { timeout: 15_000 }).toEqual(["/"]);

  await cleanup(page);
  await ctx.close();
});

test("izin ditolak peramban: dijelaskan jelas dan tidak ada perangkat yang terdaftar", async ({ browser }) => {
  const ctx = await browser.newContext({ baseURL: "http://127.0.0.1:3100" });
  await ctx.addInitScript(() => {
    Notification.requestPermission = async () => "denied";
    Object.defineProperty(Notification, "permission", { get: () => "default" });
  });
  await fakePushManager(ctx, "deny");
  const page = await ctx.newPage();
  await login(page, "finance");
  await page.goto("/notifications");
  await page.getByTestId("push-enable").click();
  await toast(page, /Izin notifikasi ditolak/);
  await expect(page.getByText(/diblokir di peramban|Pengaturan situs/)).toBeVisible();
  await expect(page.getByTestId("push-enable")).toBeDisabled();
  expect(((await (await page.request.get("/api/account/notifications")).json()).data.devices as unknown[]).length).toBe(0);
  await ctx.close();
});

test("Staf: hanya kategori hasil keputusan atas pekerjaannya; tidak dapat memilih kategori peran lain (403)", async ({ page }) => {
  await login(page, "staff");
  await page.goto("/notifications");
  await expect(page.getByTestId("pref-invoice.returned")).toBeChecked();
  await expect(page.getByTestId("pref-invoice.issued")).toBeChecked();
  await expect(page.getByTestId("pref-entry.decided")).toBeChecked();
  await expect(page.getByTestId("pref-invoice.submitted")).toHaveCount(0);
  await expect(page.getByTestId("pref-entry.pending")).toHaveCount(0);
  await expect(page.getByTestId("pref-security.lockout")).toHaveCount(0);
  await expect(page.getByTestId("pref-integration.exception")).toHaveCount(0);
  expect(await categoryIds(page)).not.toContain("integration.exception");

  const bad = await page.request.patch("/api/account/notifications/preferences", { headers: ORIGIN, data: { category: "invoice.submitted", enabled: false } });
  expect(bad.status()).toBe(403);
  // kategori pengecualian integrasi hanya untuk Finance Manager & Administrator: Staf tidak dapat memilihnya (ditolak, bukan diam-diam disimpan)
  const badException = await page.request.patch("/api/account/notifications/preferences", { headers: ORIGIN, data: { category: "integration.exception", enabled: false } });
  expect(badException.status()).toBe(403);
});

test("Administrator: semua kategori termasuk peringatan keamanan; endpoint selain layanan push resmi ditolak server (anti-SSRF)", async ({ page }) => {
  await login(page, "admin");
  await page.goto("/notifications");
  await expect(page.getByTestId("pref-security.lockout")).toBeChecked();
  await expect(page.getByTestId("pref-integration.exception")).toBeChecked();
  await expect(page.getByTestId("pref-invoice.submitted")).toBeChecked();
  expect(await categoryIds(page)).toContain("integration.exception");

  for (const endpoint of ["http://127.0.0.1:9/x", "https://169.254.169.254/latest", "https://evil.example/push"]) {
    const r = await page.request.post("/api/account/notifications/subscriptions", { headers: ORIGIN, data: { endpoint, keys: KEYS } });
    expect(r.status(), endpoint).toBe(422);
  }
  // Tanpa Origin (CSRF) ditolak seperti endpoint lain.
  const noOrigin = await page.request.post("/api/account/notifications/subscriptions", { data: { endpoint: "https://fcm.googleapis.com/fcm/send/x", keys: KEYS } });
  expect(noOrigin.status()).toBe(403);
});

test("tanpa login: semua endpoint notifikasi 401", async ({ request }) => {
  expect((await request.get("/api/account/notifications")).status()).toBe(401);
  expect((await request.post("/api/account/notifications/test", { headers: ORIGIN, data: {} })).status()).toBe(401);
  expect((await request.patch("/api/account/notifications/preferences", { headers: ORIGIN, data: {} })).status()).toBe(401);
});
