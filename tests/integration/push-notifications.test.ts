import { beforeEach, afterEach, describe, expect, it, vi } from "vitest";
import { randomUUID } from "node:crypto";

// Kunci VAPID sungguhan (dibuat sekali per proses tes) harus ada SEBELUM env() pertama dibaca.
vi.hoisted(async () => {
  const webpush = (await import("web-push")).default;
  const k = webpush.generateVAPIDKeys();
  process.env.VAPID_PUBLIC_KEY = k.publicKey;
  process.env.VAPID_PRIVATE_KEY = k.privateKey;
  process.env.VAPID_SUBJECT = "mailto:admin@test.local";
});

import { prisma, transaction } from "@/server/db";
import { resetDb, seedFixtures, demiChefInput, TEST_PASSWORD, type Fixtures } from "../helpers/db";
import { createDraft, issueInvoice, rejectInvoice, submitInvoice } from "@/server/services/invoices";
import { approveEntry, createEntry, rejectEntry } from "@/server/services/cash-entries";
import { beginLogin } from "@/server/services/auth";
import {
  __setPushSenderForTests, drainOutbox, enqueueOverdueDigest, getNotificationSettings, pruneOutbox, pushConfig, queueNotification,
  removePushSubscription, savePushSubscription, sendTestNotification, setNotificationPreference, type PushSender,
} from "@/server/services/push";
import { createApiClient } from "@/server/services/integration-clients";
import { AppError } from "@/server/errors";

let fx: Fixtures;
const err = async (p: Promise<unknown>) => (await p.then(() => null, (e: unknown) => e)) as AppError;
const FCM = () => `https://fcm.googleapis.com/fcm/send/${randomUUID()}`;
const KEY = { p256dh: "BNcRdreALRFXTkOOUHK1EtK2wtaz5Ry4YfYCA_0QTpQtUbVlUls0VJXg7A8u-Ts1XbjhazAkj7I99e8QcYP7DkM", auth: "tBHItJI5svbpez7KI4CCXg" };

interface Call { endpoint: string; payload: Record<string, string> }
let calls: Call[] = [];
let respond: (endpoint: string) => number | Error = () => 201;
const fakeSender: PushSender = async (t, payload) => {
  calls.push({ endpoint: t.endpoint, payload: JSON.parse(payload) as Record<string, string> });
  const r = respond(t.endpoint);
  if (r instanceof Error) throw r;
  return { status: r };
};

/** Daftarkan satu perangkat langsung ke DB (jalur layanan diuji terpisah). */
const device = async (userId: string, endpoint = FCM()) => (await prisma.pushSubscription.create({ data: { userId, endpoint, ...KEY, label: "Chrome di Windows" } })).endpoint;
const rows = (where: Record<string, unknown> = {}) => prisma.notificationOutbox.findMany({ where, orderBy: { createdAt: "asc" } });
const recipients = async (category: string) => (await rows({ category })).map((r) => r.userId).sort();
const ids = (...a: { userId: string }[]) => a.map((x) => x.userId).sort();

async function submitted(creator = fx.staff) {
  const d = await createDraft(creator, demiChefInput(fx));
  await submitInvoice(creator, d.id);
  return d.id;
}

beforeEach(async () => {
  await resetDb();
  fx = await seedFixtures({ finance: true });
  calls = [];
  respond = () => 201;
  __setPushSenderForTests(fakeSender);
});
afterEach(() => __setPushSenderForTests(null));

describe("konfigurasi", () => {
  it("aktif karena kunci VAPID terisi, memakai subjek mailto", () => {
    const c = pushConfig();
    expect(c.enabled).toBe(true);
    expect(c.publicKey).toMatch(/^[A-Za-z0-9_-]{87}$/);
    expect(c.subject).toBe("mailto:admin@test.local");
  });
});

describe("penerima ditentukan IZIN + pilihan pengguna + ada perangkat", () => {
  it("invoice diajukan staf → Finance Manager & Administrator (bukan pengaju, bukan staf lain); isi ringkas tanpa nominal", async () => {
    for (const a of [fx.admin, fx.finance, fx.staff, fx.staff2]) await device(a.userId);
    const id = await submitted();
    const r = await rows({ category: "invoice.submitted" });
    expect(r.map((x) => x.userId).sort()).toEqual(ids(fx.admin, fx.finance));
    const n = r[0]!;
    expect(n.title).toBe("Invoice menunggu verifikasi");
    expect(n.body).toContain("CV Bima Satria Jaya");
    expect(n.body).toContain("Staff Uji");
    expect(n.url).toBe(`/invoices/${id}`);
    expect(`${n.title} ${n.body}`).not.toMatch(/14\.?000\.?000|Rp/); // tanpa data keuangan rinci
  });

  it("pengguna tanpa perangkat, nonaktif, atau yang mematikan kategori itu tidak diantrekan", async () => {
    await device(fx.admin.userId); // admin: ada perangkat
    // finance: tanpa perangkat
    await setNotificationPreference(fx.admin, { category: "invoice.submitted", enabled: false });
    await submitted();
    expect(await rows({ category: "invoice.submitted" })).toHaveLength(0);

    await setNotificationPreference(fx.admin, { category: "invoice.submitted", enabled: true });
    await prisma.user.update({ where: { id: fx.admin.userId }, data: { isActive: false } });
    await submitted();
    expect(await rows({ category: "invoice.submitted" })).toHaveLength(0);

    await prisma.user.update({ where: { id: fx.admin.userId }, data: { isActive: true } });
    await submitted();
    expect(await recipients("invoice.submitted")).toEqual([fx.admin.userId]);
  });

  it("pengguna sistem integrasi (peran FINANCE, aktif, punya perangkat) tidak pernah menjadi penerima", async () => {
    const { client } = await createApiClient(fx.admin, { name: "Web utama", scopes: ["participant-payments:write"] });
    const sysId = (await prisma.apiClient.findUniqueOrThrow({ where: { id: client.id } })).systemUserId!;
    await device(sysId); await device(fx.admin.userId); await device(fx.finance.userId);
    await submitted();
    expect(await recipients("invoice.submitted")).toEqual(ids(fx.admin, fx.finance)); // tanpa pengguna sistem
    // kontrol: tanpa penanda sistem, pengguna yang sama menerima → tesnya peka terhadap filter
    await prisma.user.update({ where: { id: sysId }, data: { isSystem: false } });
    await submitted();
    expect(await recipients("invoice.submitted")).toContain(sysId);
  });

  it("dikembalikan → pembuat draft (bukan pelaku); diterbitkan → pembuat; Finance menerbitkan draft miliknya sendiri → tidak ada notifikasi", async () => {
    for (const a of [fx.admin, fx.finance, fx.staff, fx.staff2]) await device(a.userId);
    const id = await submitted();
    await rejectInvoice(fx.finance, id, { reason: "Harga belum sesuai kesepakatan" });
    const returned = await rows({ category: "invoice.returned" });
    expect(returned.map((x) => x.userId)).toEqual([fx.staff.userId]);
    expect(returned[0]!.body).toContain("Finance Uji");
    expect(returned[0]!.body).not.toContain("Harga belum sesuai"); // alasan dibaca di aplikasi, tidak dikirim lewat layanan push

    await submitInvoice(fx.staff, id);
    await issueInvoice(fx.finance, id);
    const issued = await rows({ category: "invoice.issued" });
    expect(issued.map((x) => x.userId)).toEqual([fx.staff.userId]);
    expect(issued[0]!.body).toMatch(/^00434 — CV Bima Satria Jaya$/);

    const own = await createDraft(fx.finance, demiChefInput(fx));
    await issueInvoice(fx.finance, own.id);
    expect(await rows({ category: "invoice.issued" })).toHaveLength(1); // tidak bertambah
  });

  it("pengeluaran/penerimaan menunggu → penyetuju; diputuskan → pengaju; dicatat langsung oleh penyetuju → senyap", async () => {
    for (const a of [fx.admin, fx.finance, fx.staff]) await device(a.userId);
    const common = { cashAccountId: fx.cashAcctId, counterAccountId: fx.coa["6-1600"], amount: 100_000, entryDate: "2026-03-09" };
    const e1 = await createEntry(fx.staff, { ...common, description: "ATK" });
    expect(await recipients("entry.pending")).toEqual(ids(fx.admin, fx.finance));
    expect((await rows({ category: "entry.pending" }))[0]!.url).toBe("/expenses?status=PENDING");

    await approveEntry(fx.finance, e1.id);
    const e2 = await createEntry(fx.staff, { ...common, description: "Salah catat" });
    await rejectEntry(fx.finance, e2.id, { reason: "Bukan biaya kantor" });
    const decided = await rows({ category: "entry.decided" });
    expect(decided.map((r) => [r.userId, r.title])).toEqual([[fx.staff.userId, "Pengajuan disetujui"], [fx.staff.userId, "Pengajuan ditolak"]]);
    expect(decided[1]!.body).not.toContain("Bukan biaya kantor");

    const before = (await rows({ category: "entry.pending" })).length;
    await createEntry(fx.finance, { ...common, description: "Langsung" });
    expect((await rows({ category: "entry.pending" })).length).toBe(before); // sudah disetujui saat dicatat
  });

  it("antrean ikut transaksi: rollback → tidak ada notifikasi hantu; kunci kejadian yang sama tidak ganda", async () => {
    await device(fx.finance.userId);
    const input = { category: "invoice.submitted" as const, title: "T", body: "B", url: "/invoices/x", dedupeKey: "k1" };
    await transaction(async (tx) => { await queueNotification(tx, input); throw new Error("batal"); }).catch(() => null);
    expect(await rows()).toHaveLength(0);

    expect(await queueNotification(prisma, input)).toBe(1);
    expect(await queueNotification(prisma, input)).toBe(0);
    expect(await rows()).toHaveLength(1);
  });

  it("tautan wajib lokal dan judul/isi dipotong", async () => {
    await device(fx.finance.userId);
    await expect(queueNotification(prisma, { category: "invoice.submitted", title: "T", body: "B", url: "https://evil.example", dedupeKey: "a" })).rejects.toThrow(/lokal/);
    await expect(queueNotification(prisma, { category: "invoice.submitted", title: "T", body: "B", url: "//evil.example", dedupeKey: "b" })).rejects.toThrow(/lokal/);
    await queueNotification(prisma, { category: "invoice.submitted", title: "x".repeat(200), body: "y".repeat(500), url: "/ok", dedupeKey: "c" });
    const r = (await rows())[0]!;
    expect(r.title.length).toBeLessThanOrEqual(80);
    expect(r.body.length).toBeLessThanOrEqual(160);
  });

  it("akun terkunci (kata sandi) → hanya Administrator (yang berizin kelola pengguna); akun yang terkunci & akun tak dikenal tidak memicu", async () => {
    for (const a of [fx.admin, fx.finance, fx.staff]) await device(a.userId);
    const meta = { ip: null, userAgent: "vitest" };
    for (let i = 0; i < 12; i++) await beginLogin({ email: fx.finance.email, password: "salah-salah-1" }, meta).catch(() => null);
    const r = await rows({ category: "security.lockout" });
    expect(r.map((x) => x.userId)).toEqual([fx.admin.userId]);
    expect(r).toHaveLength(1); // percobaan lanjutan saat terkunci tidak membanjiri
    expect(r[0]!.body).toContain("Finance Uji");

    for (let i = 0; i < 12; i++) await beginLogin({ email: "tidak.ada@test.local", password: TEST_PASSWORD }, meta).catch(() => null);
    expect(await rows({ category: "security.lockout" })).toHaveLength(1);
  });
});

describe("kategori pengecualian integrasi (integration.exception)", () => {
  const exception = (dedupeKey: string) => ({ category: "integration.exception" as const, title: "Pengecualian integrasi baru", body: "Buku periode sudah ditutup — pesanan 9b1f2c1e", url: "/integration-exceptions?status=OPEN", tag: "integration-exceptions", dedupeKey });

  it("penerima = Administrator + Finance Manager saja (izin integration:exceptions): bukan Staf, bukan pengguna sistem integrasi", async () => {
    const { client } = await createApiClient(fx.admin, { name: "Web utama", scopes: ["participant-payments:write"] });
    const sysId = (await prisma.apiClient.findUniqueOrThrow({ where: { id: client.id } })).systemUserId!;
    for (const id of [fx.admin.userId, fx.finance.userId, fx.staff.userId, fx.staff2.userId, sysId]) await device(id);
    expect(await queueNotification(prisma, exception("integration.exception:e1:1"))).toBe(2);
    expect(await recipients("integration.exception")).toEqual(ids(fx.admin, fx.finance));
    const n = (await rows({ category: "integration.exception" }))[0]!;
    expect(n).toMatchObject({ title: "Pengecualian integrasi baru", url: "/integration-exceptions?status=OPEN", tag: "integration-exceptions" });
    expect(`${n.title} ${n.body}`).not.toMatch(/Rp|Budi|@/); // tanpa nama, email, atau nominal
  });

  it("kunci dedupe per percobaan: pengiriman ulang kunci yang sama tidak ganda; percobaan berikutnya (kunci baru) tetap diantrekan", async () => {
    await device(fx.finance.userId);
    expect(await queueNotification(prisma, exception("integration.exception:e1:1"))).toBe(1);
    expect(await queueNotification(prisma, exception("integration.exception:e1:1"))).toBe(0);
    expect(await queueNotification(prisma, exception("integration.exception:e1:2"))).toBe(1);
    expect(await rows({ category: "integration.exception" })).toHaveLength(2);
  });

  it("pilihan kategori: tampil di pengaturan Finance & Administrator, tidak untuk Staf (set → 403); mematikannya menghentikan antrean untuk pengguna itu saja", async () => {
    for (const a of [fx.finance, fx.admin]) {
      const c = (await getNotificationSettings(a)).categories.find((x) => x.id === "integration.exception");
      expect(c).toMatchObject({ label: "Pengecualian integrasi baru", enabled: true });
    }
    expect((await getNotificationSettings(fx.staff)).categories.map((c) => c.id)).not.toContain("integration.exception");
    expect((await err(setNotificationPreference(fx.staff, { category: "integration.exception", enabled: false }))).status).toBe(403);

    await device(fx.admin.userId); await device(fx.finance.userId);
    await setNotificationPreference(fx.finance, { category: "integration.exception", enabled: false });
    await queueNotification(prisma, exception("integration.exception:e2:1"));
    expect(await recipients("integration.exception")).toEqual([fx.admin.userId]);
  });

  it("terkirim ke perangkat lewat pengirim latar belakang dengan tautan ke daftar OPEN", async () => {
    await device(fx.finance.userId);
    await queueNotification(prisma, exception("integration.exception:e3:1"));
    expect(await drainOutbox()).toMatchObject({ claimed: 1, sent: 1 });
    expect(calls).toHaveLength(1);
    expect(calls[0]!.payload).toMatchObject({ t: "Pengecualian integrasi baru", u: "/integration-exceptions?status=OPEN", g: "integration-exceptions" });
  });
});

describe("pengirim latar belakang (outbox)", () => {
  it("terkirim ke semua perangkat penerima; muatan membawa t/b/u/g; baris ditandai SENT dan perangkat dicatat berhasil", async () => {
    const d1 = await device(fx.finance.userId);
    const d2 = await device(fx.finance.userId);
    await submitted();
    const res = await drainOutbox();
    expect(res).toMatchObject({ claimed: 1, sent: 1, failed: 0, retry: 0 });
    expect(calls.map((c) => c.endpoint).sort()).toEqual([d1, d2].sort());
    expect(Object.keys(calls[0]!.payload).sort()).toEqual(["b", "c", "g", "t", "u"]);
    expect(calls[0]!.payload.t).toBe("Invoice menunggu verifikasi");
    const row = (await rows())[0]!;
    expect(row.outcome).toBe("SENT");
    expect(row.sentAt).not.toBeNull();
    expect((await prisma.pushSubscription.findMany()).every((s) => s.lastSuccessAt !== null && s.failureCount === 0)).toBe(true);
    expect((await drainOutbox()).claimed).toBe(0); // tidak dikirim ulang
  });

  it("langganan kedaluwarsa (410/404) dihapus; bila perangkat lain berhasil tetap SENT; bila tak tersisa → NO_DEVICE tanpa mencoba ulang", async () => {
    const dead = await device(fx.finance.userId);
    const live = await device(fx.finance.userId);
    respond = (ep) => (ep === dead ? 410 : 201);
    await submitted();
    expect((await drainOutbox()).sent).toBe(1);
    expect((await prisma.pushSubscription.findMany()).map((s) => s.endpoint)).toEqual([live]);

    respond = () => 404;
    await submitted();
    const res = await drainOutbox();
    expect(res).toMatchObject({ sent: 0, noDevice: 1, retry: 0 });
    expect(await prisma.pushSubscription.count()).toBe(0);
  });

  it("gangguan sementara (5xx/jaringan) → dicoba ulang dengan jeda bertambah, lalu FAILED setelah 5 percobaan; tidak pernah melempar ke pemanggil", async () => {
    await device(fx.finance.userId);
    await submitted();
    respond = () => 503;
    const first = await drainOutbox();
    expect(first).toMatchObject({ claimed: 1, retry: 1, sent: 0 });
    let row = (await rows())[0]!;
    expect(row.attempts).toBe(1);
    expect(row.sentAt).toBeNull();
    expect(row.availableAt.getTime()).toBeGreaterThan(Date.now() + 20_000); // jeda ≥ ~30 dtk
    expect(row.lastError).toBe("HTTP 503");
    expect((await drainOutbox()).claimed).toBe(0); // belum waktunya

    respond = () => new Error("ECONNRESET");
    for (let i = 2; i <= 4; i++) {
      await prisma.notificationOutbox.update({ where: { id: row.id }, data: { availableAt: new Date() } });
      expect(await drainOutbox()).toMatchObject({ retry: 1 });
      row = (await rows())[0]!;
      expect(row.attempts).toBe(i);
    }
    await prisma.notificationOutbox.update({ where: { id: row.id }, data: { availableAt: new Date() } });
    expect(await drainOutbox()).toMatchObject({ failed: 1 });
    row = (await rows())[0]!;
    expect(row).toMatchObject({ outcome: "FAILED", attempts: 5 });
    expect(row.lastError).toContain("ECONNRESET");
    expect((await prisma.pushSubscription.findFirstOrThrow()).failureCount).toBeGreaterThanOrEqual(5);
  });

  it("dua pengirim serentak tidak pernah mengirim baris yang sama dua kali (FOR UPDATE SKIP LOCKED + sewa)", async () => {
    await device(fx.finance.userId);
    for (let i = 0; i < 30; i++) await queueNotification(prisma, { category: "invoice.submitted", title: `N${i}`, body: "b", url: "/invoices", dedupeKey: `k${i}` });
    const results = await Promise.all([drainOutbox({ limit: 100 }), drainOutbox({ limit: 100 }), drainOutbox({ limit: 100 })]);
    expect(results.reduce((s, r) => s + r.claimed, 0)).toBe(30);
    expect(calls).toHaveLength(30);
    expect(new Set(calls.map((c) => c.payload.t)).size).toBe(30);
    expect(await prisma.notificationOutbox.count({ where: { outcome: "SENT" } })).toBe(30);
  });

  it("baris yang sedang disewa pengirim lain tidak diklaim; sewa habis → tersedia lagi (pengirim mati tidak menghilangkan notifikasi)", async () => {
    await device(fx.finance.userId);
    await queueNotification(prisma, { category: "invoice.submitted", title: "T", body: "B", url: "/x", dedupeKey: "lease" });
    // Simulasikan pengirim lain yang mengklaim lalu mati: availableAt di masa depan (sewa).
    await prisma.notificationOutbox.updateMany({ data: { attempts: 1, availableAt: new Date(Date.now() + 120_000) } });
    expect((await drainOutbox()).claimed).toBe(0);
    await prisma.notificationOutbox.updateMany({ data: { availableAt: new Date(Date.now() - 1000) } });
    expect(await drainOutbox()).toMatchObject({ claimed: 1, sent: 1 });
  });

  it("jaring pengaman: endpoint bukan layanan push resmi yang masuk lewat DB tidak pernah dihubungi dan dihapus", async () => {
    // Lapis 1 (DB): constraint CHECK menolak endpoint non-https langsung di tabel.
    await expect(prisma.pushSubscription.create({ data: { userId: fx.finance.userId, endpoint: "http://169.254.169.254/latest/meta-data", ...KEY } })).rejects.toThrow(/push_subscriptions_endpoint_https/);
    // Lapis 2 (pengirim): https tetapi host bukan layanan push (mis. baris warisan/disisipkan manual) → tidak pernah dihubungi.
    await prisma.pushSubscription.create({ data: { userId: fx.finance.userId, endpoint: "https://metadata.internal.example/latest/meta-data", ...KEY } });
    await queueNotification(prisma, { category: "invoice.submitted", title: "T", body: "B", url: "/x", dedupeKey: "ssrf" });
    expect(await drainOutbox()).toMatchObject({ noDevice: 1, sent: 0 });
    expect(calls).toHaveLength(0);
    expect(await prisma.pushSubscription.count()).toBe(0);
  });

  it("pruneOutbox hanya membuang yang selesai > 14 hari", async () => {
    await device(fx.finance.userId);
    await queueNotification(prisma, { category: "invoice.submitted", title: "T", body: "B", url: "/x", dedupeKey: "old" });
    await queueNotification(prisma, { category: "invoice.submitted", title: "T", body: "B", url: "/x", dedupeKey: "new" });
    await queueNotification(prisma, { category: "invoice.submitted", title: "T", body: "B", url: "/x", dedupeKey: "pending" });
    await prisma.notificationOutbox.updateMany({ where: { dedupeKey: "old" }, data: { sentAt: new Date(Date.now() - 20 * 86_400_000), outcome: "SENT" } });
    await prisma.notificationOutbox.updateMany({ where: { dedupeKey: "new" }, data: { sentAt: new Date(Date.now() - 2 * 86_400_000), outcome: "SENT" } });
    expect(await pruneOutbox()).toBe(1);
    expect((await rows()).map((r) => r.dedupeKey).sort()).toEqual(["new", "pending"]);
  });

  it("kegagalan push tidak pernah menggagalkan aksi bisnis (pengirim melempar, invoice tetap diajukan)", async () => {
    await device(fx.finance.userId);
    respond = () => new Error("jaringan putus");
    const id = await submitted();
    expect((await prisma.invoice.findUniqueOrThrow({ where: { id } })).status).toBe("SUBMITTED");
    await expect(drainOutbox()).resolves.toMatchObject({ retry: 1 });
  });
});

describe("langganan, preferensi, dan uji kirim", () => {
  const sub = (endpoint: string) => ({ endpoint, keys: KEY });

  it("hanya endpoint layanan push resmi yang diterima; masukan rusak ditolak", async () => {
    for (const bad of ["http://127.0.0.1:9/x", "https://169.254.169.254/x", "https://evil.example/push", "https://fcm.googleapis.com.evil.example/x"]) {
      const e = await err(savePushSubscription(fx.staff, sub(bad), "UA"));
      expect(e.status, bad).toBe(422);
    }
    expect((await err(savePushSubscription(fx.staff, { endpoint: FCM(), keys: { p256dh: "!!", auth: "x" } }, "UA"))).status).toBe(422);
    expect(await prisma.pushSubscription.count()).toBe(0);
  });

  it("idempoten menurut endpoint; label dari User-Agent; audit dicatat; endpoint yang sama didaftarkan pengguna lain → kepemilikan pindah", async () => {
    const ep = FCM();
    const ua = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/126.0 Safari/537.36";
    const a = await savePushSubscription(fx.staff, sub(ep), ua);
    const b = await savePushSubscription(fx.staff, sub(ep), ua);
    expect(b.id).toBe(a.id);
    expect(a.label).toBe("Chrome di Windows");
    expect(await prisma.pushSubscription.count()).toBe(1);
    expect(await prisma.auditLog.count({ where: { action: "notification.subscribe" } })).toBe(1);

    const moved = await savePushSubscription(fx.finance, sub(ep), ua); // komputer bersama: yang terakhir masuk memegang perangkat
    expect(moved.id).toBe(a.id);
    expect((await prisma.pushSubscription.findUniqueOrThrow({ where: { id: a.id } })).userId).toBe(fx.finance.userId);
    expect((await getNotificationSettings(fx.staff)).devices).toHaveLength(0);
    expect((await getNotificationSettings(fx.finance)).devices).toHaveLength(1);
  });

  it("maksimal 10 perangkat per pengguna (yang tertua digantikan)", async () => {
    const first = await savePushSubscription(fx.staff, sub(FCM()), "UA");
    for (let i = 0; i < 10; i++) await savePushSubscription(fx.staff, sub(FCM()), "UA");
    const mine = await prisma.pushSubscription.findMany({ where: { userId: fx.staff.userId } });
    expect(mine).toHaveLength(10);
    expect(mine.some((m) => m.id === first.id)).toBe(false);
  });

  it("hanya pemilik yang dapat menghapus perangkatnya; pengguna lain mendapat 404", async () => {
    const d = await savePushSubscription(fx.staff, sub(FCM()), "UA");
    expect((await err(removePushSubscription(fx.finance, d.id))).status).toBe(404);
    expect(await prisma.pushSubscription.count()).toBe(1);
    await removePushSubscription(fx.staff, d.id);
    expect(await prisma.pushSubscription.count()).toBe(0);
  });

  it("DTO tidak membocorkan endpoint/kunci; sidik jari = SHA-256 endpoint", async () => {
    const ep = FCM();
    await savePushSubscription(fx.staff, sub(ep), "UA");
    const s = await getNotificationSettings(fx.staff);
    const { createHash } = await import("node:crypto");
    expect(s.devices[0]!.fingerprint).toBe(createHash("sha256").update(ep).digest("hex"));
    const json = JSON.stringify(s);
    expect(json).not.toContain(ep);
    expect(json).not.toContain(KEY.auth);
    expect(s.configured).toBe(true);
    expect(s.publicKey).toBe(pushConfig().publicKey);
  });

  it("pilihan kategori: hanya yang sesuai izin peran; tersimpan, terlihat di pengaturan, dan diaudit", async () => {
    expect((await err(setNotificationPreference(fx.staff, { category: "invoice.submitted", enabled: false }))).status).toBe(403);
    expect((await err(setNotificationPreference(fx.staff, { category: "tidak-ada", enabled: false }))).status).toBe(403);
    expect((await err(setNotificationPreference(fx.staff, { category: "invoice.returned", enabled: "ya" }))).status).toBe(422);

    await setNotificationPreference(fx.staff, { category: "invoice.returned", enabled: false });
    const s = await getNotificationSettings(fx.staff);
    expect(s.categories.find((c) => c.id === "invoice.returned")!.enabled).toBe(false);
    expect(s.categories.find((c) => c.id === "invoice.issued")!.enabled).toBe(true);
    expect(s.categories.map((c) => c.id)).not.toContain("invoice.submitted");
    expect(await prisma.auditLog.count({ where: { action: "notification.preference" } })).toBe(1);

    await setNotificationPreference(fx.staff, { category: "invoice.returned", enabled: true });
    expect((await getNotificationSettings(fx.staff)).categories.every((c) => c.enabled)).toBe(true);
  });

  it("preferensi mematikan kategori memengaruhi antrean berikutnya (bukan yang sudah diantrekan)", async () => {
    await device(fx.staff.userId);
    const id = await submitted(fx.staff2);
    await rejectInvoice(fx.finance, id, { reason: "Perbaiki" }); // staff2 pembuat; staff tidak berperan
    expect(await rows({ category: "invoice.returned" })).toHaveLength(0);
    await device(fx.staff2.userId);
    await setNotificationPreference(fx.staff2, { category: "invoice.returned", enabled: false });
    await submitInvoice(fx.staff2, id);
    await rejectInvoice(fx.finance, id, { reason: "Perbaiki lagi" });
    expect(await rows({ category: "invoice.returned" })).toHaveLength(0);
  });

  it("uji kirim: perlu perangkat; terkirim nyata lewat pengirim; dibatasi 3 per menit", async () => {
    expect((await err(sendTestNotification(fx.staff))).status).toBe(409);
    await device(fx.staff.userId);
    const r = await sendTestNotification(fx.staff);
    expect(r).toEqual({ delivered: true, devices: 1, devicesRemoved: 0 });
    expect(calls.at(-1)!.payload).toMatchObject({ t: "Notifikasi uji", u: "/notifications" });
    await sendTestNotification(fx.staff);
    await sendTestNotification(fx.staff);
    expect((await err(sendTestNotification(fx.staff))).status).toBe(429);

    respond = () => 503;
    await prisma.notificationOutbox.deleteMany();
    expect(await sendTestNotification(fx.staff)).toEqual({ delivered: false, devices: 1, devicesRemoved: 0 }); // jujur: layanan push belum menerima, perangkat dipertahankan
  });

  it("uji kirim ke perangkat yang sudah tidak berlaku (410): tidak terkirim, perangkat dihapus, dan pengguna diberi tahu", async () => {
    await device(fx.staff.userId);
    respond = () => 410;
    expect(await sendTestNotification(fx.staff)).toEqual({ delivered: false, devices: 1, devicesRemoved: 1 });
    expect(await prisma.pushSubscription.count()).toBe(0);
  });

  it("uji kirim hanya ke perangkat pemanggil, bukan ke pengguna lain", async () => {
    await device(fx.staff.userId);
    await device(fx.finance.userId);
    await sendTestNotification(fx.staff);
    expect((await rows({ category: "test" })).map((r) => r.userId)).toEqual([fx.staff.userId]);
  });
});

describe("ringkasan jatuh tempo harian", () => {
  const THU_10WIB = new Date("2026-11-12T03:00:00Z"); // Kamis 12 Nov 2026 10:00 WIB
  async function overdueInvoice() {
    const d = await createDraft(fx.finance, demiChefInput(fx)); // jatuh tempo 17 Jan 2026, belum dibayar
    await issueInvoice(fx.finance, d.id);
  }

  it("satu kali per hari kerja setelah jam ringkasan, ke peran yang boleh melihat pembayaran; isi hanya jumlah invoice", async () => {
    for (const a of [fx.admin, fx.finance, fx.staff]) await device(a.userId);
    expect(await enqueueOverdueDigest(THU_10WIB)).toBe(0); // tidak ada yang jatuh tempo
    await overdueInvoice();
    expect(await enqueueOverdueDigest(THU_10WIB)).toBe(3);
    expect(await enqueueOverdueDigest(THU_10WIB)).toBe(0); // idempoten per hari
    const r = await rows({ category: "overdue.digest" });
    expect(r[0]!.body).toMatch(/^1 invoice belum lunas melewati jatuh tempo/);
    expect(r[0]!.body).not.toMatch(/Rp|14\.?000/);
    expect(await enqueueOverdueDigest(new Date("2026-11-13T03:00:00Z"))).toBe(3); // hari kerja berikutnya
  });

  it("tidak dikirim akhir pekan maupun sebelum jam ringkasan", async () => {
    await device(fx.finance.userId);
    await overdueInvoice();
    expect(await enqueueOverdueDigest(new Date("2026-11-14T03:00:00Z"))).toBe(0); // Sabtu
    expect(await enqueueOverdueDigest(new Date("2026-11-15T03:00:00Z"))).toBe(0); // Minggu
    expect(await enqueueOverdueDigest(new Date("2026-11-11T22:00:00Z"))).toBe(0); // 05:00 WIB, sebelum jam 08
    expect(await enqueueOverdueDigest(THU_10WIB)).toBe(1);
  });
});
