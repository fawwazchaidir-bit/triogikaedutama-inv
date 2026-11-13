// Notifikasi desktop: halaman pengaturan per peran + menu pengguna (memuat item baru). Layanan push peramban tidak dapat dijangkau dari lingkungan pembuat gambar,
// sehingga PushManager.subscribe digantikan langganan tiruan (endpoint berhost FCM) — SEMUA langkah lain berjalan lewat UI dan server sungguhan.
// Server HARUS berkunci VAPID (VAPID_PUBLIC_KEY/VAPID_PRIVATE_KEY) agar halaman menampilkan tombol Aktifkan.
import { PrismaClient } from "@prisma/client";
import { shot, login, BASE, W, H } from "../lib.mjs";

const UA = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36";
const KEYS = { p256dh: "BNcRdreALRFXTkOOUHK1EtK2wtaz5Ry4YfYCA_0QTpQtUbVlUls0VJXg7A8u-Ts1XbjhazAkj7I99e8QcYP7DkM", auth: "tBHItJI5svbpez7KI4CCXg" };

async function peramban(browser, email, tag) {
  const ctx = await browser.newContext({ viewport: { width: W, height: H }, deviceScaleFactor: 1.25, locale: "id-ID", timezoneId: "Asia/Jakarta", colorScheme: "light", userAgent: UA, permissions: ["notifications"] });
  await ctx.addInitScript(({ tag, keys }) => {
    const K = `guide-push-${tag}`;
    const make = (endpoint) => ({ endpoint, toJSON: () => ({ endpoint, keys }), unsubscribe: async () => { localStorage.removeItem(K); return true; } });
    PushManager.prototype.getSubscription = async () => { const e = localStorage.getItem(K); return e ? make(e) : null; };
    PushManager.prototype.subscribe = async () => { const e = `https://fcm.googleapis.com/fcm/send/panduan-${tag}-${Math.random().toString(36).slice(2)}`; localStorage.setItem(K, e); return make(e); };
  }, { tag, keys: KEYS });
  const page = await ctx.newPage();
  page.setDefaultTimeout(15000);
  page.on("pageerror", (e) => console.log(`  [pageerror ${tag}]`, e.message));
  await login(page, email);
  return { ctx, page };
}

const row = (page, id) => page.getByTestId(`pref-${id}`).locator("xpath=ancestor::li[1]");

export async function run({ browser }) {
  const db = new PrismaClient({ datasources: { db: { url: process.env.TEST_DATABASE_URL } } });
  try {
    // ── Finance Manager: menu pengguna, keadaan "belum aktif", lalu aktif ──
    const fm = await peramban(browser, "finance@trilogika.test", "fm");
    const f = fm.page;
    await f.goto(`${BASE}/dashboard`);
    await f.waitForLoadState("networkidle");
    await f.getByTestId("user-menu").click();
    await f.waitForTimeout(200);
    await shot(f, "shell-usermenu", {
      title: "Menu pengguna", caption: "Dibuka dengan mengklik nama lembaga di kanan atas.",
      marks: [
        { at: f.getByRole("menu", { name: "Menu pengguna" }).getByText("Finance Manager"), text: "Nama, email, dan peran Anda." },
        { at: f.getByRole("menuitem", { name: "Password" }), text: "Ganti password kapan saja." },
        { at: f.getByRole("menuitem", { name: "Notifikasi desktop" }), text: "Aktifkan pop-up di layar komputer untuk pekerjaan yang menunggu Anda (Bab Memulai)." },
        { at: f.getByRole("menuitem", { name: "Keamanan (2FA)" }), text: "Aktifkan/kelola autentikasi dua langkah." },
        { at: f.getByRole("menuitem", { name: "Keluar" }), text: "Keluar dari aplikasi (selalu lakukan di komputer bersama)." },
      ],
    });
    await f.keyboard.press("Escape");

    await f.goto(`${BASE}/notifications`);
    await f.getByText("Belum aktif", { exact: true }).waitFor();
    await shot(f, "notif-belum", {
      title: "Notifikasi desktop — belum diaktifkan", caption: "Menu pengguna → Notifikasi desktop. Perangkat ini belum menerima pop-up; tombol uji baru dapat dipakai setelah perangkat terdaftar.",
      el: f.locator("section").first(),
      marks: [
        { at: f.getByTestId("push-enable"), text: "Aktifkan notifikasi desktop. Peramban meminta izin satu kali — pilih Izinkan." },
        { at: f.getByTestId("push-test"), text: "Kirim notifikasi uji: aktif setelah ada perangkat terdaftar." },
      ],
    });
    await f.getByTestId("push-enable").click();
    await f.getByText("Aktif di perangkat ini", { exact: true }).waitFor();
    // Ilustrasi: perangkat pernah menerima pop-up beberapa menit lalu (isi kolom "terkirim terakhir"); pengiriman sungguhan tidak dapat dijalankan di sini.
    await db.pushSubscription.updateMany({ where: { user: { email: "finance@trilogika.test" } }, data: { lastSuccessAt: new Date(Date.now() - 5 * 60_000) } });
    await f.reload();
    await f.getByText("Aktif di perangkat ini", { exact: true }).waitFor();
    await shot(f, "notif-fm", {
      title: "Notifikasi desktop — Finance Manager", caption: "Perangkat ini sudah aktif. Jenis notifikasi mengikuti wewenang Finance Manager (antrean persetujuan dan ringkasan jatuh tempo).",
      fit: true,
      marks: [
        { at: f.getByText("Aktif di perangkat ini", { exact: true }), text: "Status perangkat ini: pop-up akan muncul di komputer ini." },
        { at: f.getByTestId("push-disable"), text: "Matikan di perangkat ini (mis. sebelum meninggalkan komputer bersama)." },
        { at: f.getByTestId("push-test"), text: "Kirim notifikasi uji ke semua perangkat Anda." },
        { at: row(f, "invoice.submitted"), text: "Satu baris per jenis notifikasi; geser saklar untuk mematikan yang tidak Anda perlukan." },
        { at: f.getByTestId("push-device").first(), text: "Perangkat terdaftar beserta waktu terkirim terakhir. Hapus perangkat yang tidak lagi dipakai." },
      ],
    });
    await fm.ctx.close();

    // ── Staf Administrasi Keuangan ──
    const st = await peramban(browser, "staff@trilogika.test", "staf");
    const s = st.page;
    await s.goto(`${BASE}/notifications`);
    await s.getByTestId("push-enable").click();
    await s.getByText("Aktif di perangkat ini", { exact: true }).waitFor();
    await db.pushSubscription.updateMany({ where: { user: { email: "staff@trilogika.test" } }, data: { lastSuccessAt: new Date(Date.now() - 12 * 60_000) } });
    await s.reload();
    await s.getByText("Aktif di perangkat ini", { exact: true }).waitFor();
    await shot(s, "notif-staf", {
      title: "Notifikasi desktop — Staf Administrasi Keuangan", caption: "Staf menerima hasil keputusan atas pekerjaannya; antrean persetujuan tidak ditampilkan karena bukan wewenang Staf.",
      fit: true,
      marks: [
        { at: s.getByText("Aktif di perangkat ini", { exact: true }), text: "Status perangkat ini." },
        { at: row(s, "invoice.returned"), text: "Invoice Anda dikembalikan Finance Manager — buka invoicenya untuk membaca catatan perbaikan." },
        { at: row(s, "entry.decided"), text: "Pengeluaran/penerimaan yang Anda ajukan disetujui atau ditolak." },
        { at: s.getByTestId("push-device").first(), text: "Perangkat terdaftar." },
      ],
    });
    await st.ctx.close();

    // ── Administrator ──
    const ad = await peramban(browser, "admin@trilogika.test", "admin");
    const a = ad.page;
    await a.goto(`${BASE}/notifications`);
    await a.getByTestId("push-enable").click();
    await a.getByText("Aktif di perangkat ini", { exact: true }).waitFor();
    await db.pushSubscription.updateMany({ where: { user: { email: "admin@trilogika.test" } }, data: { lastSuccessAt: new Date(Date.now() - 3 * 60_000) } });
    await a.reload();
    await a.getByText("Aktif di perangkat ini", { exact: true }).waitFor();
    await shot(a, "notif-admin", {
      title: "Notifikasi desktop — Administrator", caption: "Administrator dapat memilih semua jenis, termasuk peringatan keamanan saat akun pengguna terkunci.",
      fit: true,
      marks: [
        { at: a.getByText("Aktif di perangkat ini", { exact: true }), text: "Status perangkat ini." },
        { at: row(a, "invoice.submitted"), text: "Antrean persetujuan juga tersedia bagi Administrator." },
        { at: row(a, "security.lockout"), text: "Khusus Administrator: ada akun terkunci karena salah masuk berulang (periksa Audit Log)." },
      ],
    });
    await ad.ctx.close();
  } finally {
    // Bersihkan: perangkat tiruan tidak boleh tertinggal di data demo.
    await db.pushSubscription.deleteMany({});
    await db.notificationOutbox.deleteMany({});
    await db.$disconnect();
  }
}
