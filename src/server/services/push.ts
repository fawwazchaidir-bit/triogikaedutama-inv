import "server-only";
import webpush from "web-push";
import { createHash, randomUUID } from "node:crypto";
import { Prisma, type PrismaClient } from "@prisma/client";
import { z } from "zod";
import { prisma, transaction, type Tx } from "../db";
import { env } from "../env";
import { Errors } from "../errors";
import { parseInput } from "../validate";
import { writeAudit } from "../audit";
import { isoToDate } from "../json";
import type { Actor } from "../actor";
import { notCreditSettled } from "./credit-notes";
import { countSettlementAttention } from "./integration-settlement";
import { countLmsSettlementAttention, lmsShare } from "./lms-settlement";
import { todayIso } from "@/lib/format";
import { categoriesForRole, categoryById, rolesWithPermission, TEST_CATEGORY, type NotificationCategory } from "@/lib/notification-catalog";
import { deviceLabel, isAllowedPushEndpoint } from "@/lib/push-endpoint";

/**
 * ═══════════ NOTIFIKASI DESKTOP (Web Push) ═══════════
 * Alur: aksi bisnis memanggil `queueNotification(tx, …)` DI DALAM transaksinya → baris outbox per penerima (batal bersama aksi bila rollback; tidak ada notifikasi hantu).
 * Pengirim latar belakang (`startPushDispatcher`, lihat instrumentation.ts) mengklaim baris dengan `FOR UPDATE SKIP LOCKED` + sewa waktu (aman untuk banyak proses, pulih bila proses mati),
 * mengenkripsi dan mengirim ke tiap perangkat penerima lewat layanan push peramban (VAPID), mencoba ulang dengan jeda bertambah, dan menghapus langganan yang sudah kedaluwarsa (404/410).
 * Prinsip: (1) kegagalan push TIDAK PERNAH menggagalkan aksi bisnis; (2) penerima ditentukan IZIN (bukan nama peran) + pilihan pengguna; (3) isi ringkas tanpa rincian keuangan;
 * (4) endpoint hanya host layanan push resmi (anti-SSRF); (5) tanpa kunci VAPID fitur nonaktif total (tidak ada yang diantrekan).
 */

type Client = Tx | PrismaClient;

export interface PushConfig { enabled: boolean; publicKey: string | null; subject: string }
export function pushConfig(): PushConfig {
  const e = env();
  if (!e.VAPID_PUBLIC_KEY || !e.VAPID_PRIVATE_KEY) return { enabled: false, publicKey: null, subject: "" };
  return { enabled: true, publicKey: e.VAPID_PUBLIC_KEY, subject: e.VAPID_SUBJECT ?? e.APP_URL };
}

// ───────────────────────────── Pengirim (dapat diganti untuk tes) ─────────────────────────────
export interface PushTarget { endpoint: string; p256dh: string; auth: string }
export type PushSender = (target: PushTarget, payload: string) => Promise<{ status: number }>;
let senderOverride: PushSender | null = null;
/** Hanya untuk tes: ganti pengirim jaringan dengan tiruan. `null` = kembali ke pengirim sungguhan. */
export function __setPushSenderForTests(fn: PushSender | null): void { senderOverride = fn; }

async function defaultSender(t: PushTarget, payload: string): Promise<{ status: number }> {
  const c = pushConfig();
  try {
    const res = await webpush.sendNotification({ endpoint: t.endpoint, keys: { p256dh: t.p256dh, auth: t.auth } }, payload, {
      TTL: 86_400, urgency: "normal", timeout: 10_000,
      vapidDetails: { subject: c.subject, publicKey: c.publicKey!, privateKey: env().VAPID_PRIVATE_KEY! },
    });
    return { status: res.statusCode };
  } catch (e) {
    const status = (e as { statusCode?: number }).statusCode;
    if (typeof status === "number") return { status }; // layanan push menjawab non-2xx
    throw e; // jaringan/timeout
  }
}

// ───────────────────────────── Antrean (di dalam transaksi aksi bisnis) ─────────────────────────────
export interface QueueInput {
  category: NotificationCategory | typeof TEST_CATEGORY;
  /** Penerima tertentu (mis. pembuat invoice). Kosong = semua pengguna aktif yang memegang izin kategori. */
  userIds?: string[];
  exceptUserId?: string;
  title: string;
  body: string;
  /** Tautan lokal (diawali "/") yang dibuka saat notifikasi diklik. */
  url: string;
  tag?: string;
  /** Kunci unik per kejadian: kejadian yang sama tidak diantrekan dua kali untuk penerima yang sama. */
  dedupeKey: string;
}

const clip = (s: string, n: number) => (s.length > n ? `${s.slice(0, n - 1)}…` : s);

/**
 * Antrekan notifikasi untuk penerima yang memenuhi: aktif, memegang izin kategori, tidak mematikan kategori itu, dan punya ≥ 1 perangkat.
 * Dipanggil DI DALAM transaksi aksi bisnis. Tidak pernah melempar karena data push (hanya mengembalikan jumlah baris diantrekan).
 */
export async function queueNotification(db: Client, n: QueueInput): Promise<number> {
  if (!pushConfig().enabled) return 0;
  if (!n.url.startsWith("/") || n.url.startsWith("//")) throw new Error("Tautan notifikasi harus lokal");
  const permission = n.category === TEST_CATEGORY ? null : categoryById(n.category)?.permission;
  if (n.category !== TEST_CATEGORY && !permission) throw new Error(`Kategori notifikasi tidak dikenal: ${n.category}`);
  const and: Prisma.UserWhereInput[] = [];
  if (n.userIds) and.push({ id: { in: n.userIds } });
  if (n.exceptUserId) and.push({ id: { not: n.exceptUserId } });
  const users = await db.user.findMany({
    where: {
      isActive: true,
      isSystem: false, // pengguna sistem (kredensial integrasi) bukan manusia: tidak pernah menerima notifikasi
      ...(permission ? { role: { in: rolesWithPermission(permission) } } : {}),
      pushSubscriptions: { some: {} },
      ...(n.category === TEST_CATEGORY ? {} : { notificationPrefs: { none: { category: n.category, enabled: false } } }),
      ...(and.length ? { AND: and } : {}),
    },
    select: { id: true },
  });
  if (users.length === 0) return 0;
  const r = await db.notificationOutbox.createMany({
    data: users.map((u) => ({ userId: u.id, category: n.category, title: clip(n.title, 80), body: clip(n.body, 160), url: n.url, tag: n.tag ?? null, dedupeKey: n.dedupeKey })),
    skipDuplicates: true,
  });
  if (r.count > 0) scheduleDrain();
  return r.count;
}

/**
 * Akun terkunci karena percobaan masuk gagal berulang → beri tahu Administrator (kategori security.lockout). Dipanggil di luar transaksi bisnis;
 * kegagalan di sini ditelan dan dicatat saja — jalur login tidak boleh berubah perilakunya karena notifikasi.
 */
export async function notifyAccountLockout(user: { id: string; name: string }, kind: "password" | "2fa"): Promise<void> {
  try {
    const windowMs = Math.max(1, env().LOGIN_LOCKOUT_MINUTES) * 60_000;
    await queueNotification(prisma, {
      category: "security.lockout", exceptUserId: user.id,
      title: "Akun terkunci sementara", body: `${user.name} terkunci setelah percobaan ${kind === "2fa" ? "kode 2FA" : "masuk"} yang gagal berulang. Periksa Audit Log bila bukan Anda atau pemilik akun yang mencoba.`,
      url: "/audit-log", tag: `lockout-${user.id}`, dedupeKey: `lockout:${user.id}:${kind}:${Math.floor(Date.now() / windowMs)}`,
    });
  } catch (err) {
    console.error("[push] lockout notification:", err);
  }
}

/** Kirim segera setelah commit (±sedetik) tanpa menunggu putaran berikutnya. Dimatikan di tes (NODE_ENV=test) agar tes deterministik. */
let kickTimer: ReturnType<typeof setTimeout> | null = null;
function scheduleDrain(delayMs = 800): void {
  if (process.env.NODE_ENV === "test" || kickTimer) return;
  kickTimer = setTimeout(() => { kickTimer = null; void drainOutbox().catch((e) => console.error("[push] drain:", e)); }, delayMs);
  kickTimer.unref?.();
}

// ───────────────────────────── Pengirim latar belakang ─────────────────────────────
const MAX_ATTEMPTS = 5;
const LEASE_SECONDS = 180;
const backoffSeconds = (attempt: number) => Math.min(900, 30 * 2 ** Math.max(0, attempt - 1));

interface OutboxRow { id: string; userId: string; category: string; title: string; body: string; url: string; tag: string | null; attempts: number }
export interface DrainResult { claimed: number; sent: number; noDevice: number; failed: number; retry: number }

export async function drainOutbox(opts: { limit?: number; userId?: string } = {}): Promise<DrainResult> {
  const result: DrainResult = { claimed: 0, sent: 0, noDevice: 0, failed: 0, retry: 0 };
  if (!pushConfig().enabled) return result;
  const limit = Math.min(Math.max(opts.limit ?? 25, 1), 100);
  const only = opts.userId ? Prisma.sql`AND "userId" = ${opts.userId}::uuid` : Prisma.empty;
  // Klaim dengan sewa: baris yang sedang diproses proses lain dilewati; bila proses ini mati, baris kembali tersedia setelah masa sewa.
  const rows = await prisma.$queryRaw<OutboxRow[]>`
    UPDATE notification_outbox SET "attempts" = "attempts" + 1, "availableAt" = now() + ${LEASE_SECONDS} * interval '1 second'
     WHERE "id" IN (SELECT "id" FROM notification_outbox WHERE "sentAt" IS NULL AND "availableAt" <= now() ${only} ORDER BY "createdAt" LIMIT ${limit} FOR UPDATE SKIP LOCKED)
    RETURNING "id", "userId", "category", "title", "body", "url", "tag", "attempts"`;
  result.claimed = rows.length;
  const send = senderOverride ?? defaultSender;
  const extra = env().PUSH_ALLOWED_HOSTS;
  for (const row of rows) {
    const subs = await prisma.pushSubscription.findMany({ where: { userId: row.userId } });
    const payload = JSON.stringify({ t: row.title, b: row.body, u: row.url, g: row.tag ?? row.category, c: row.category });
    let ok = 0, transient = 0, lastError = "";
    for (const sub of subs) {
      if (!isAllowedPushEndpoint(sub.endpoint, extra)) { await prisma.pushSubscription.deleteMany({ where: { id: sub.id } }); continue; } // jaring pengaman: host tidak dikenal tidak pernah dihubungi
      try {
        const { status } = await send({ endpoint: sub.endpoint, p256dh: sub.p256dh, auth: sub.auth }, payload);
        if (status >= 200 && status < 300) { ok++; await prisma.pushSubscription.update({ where: { id: sub.id }, data: { lastSuccessAt: new Date(), failureCount: 0 } }); }
        else if (status === 404 || status === 410) await prisma.pushSubscription.deleteMany({ where: { id: sub.id } }); // izin dicabut / langganan kedaluwarsa
        else { transient++; lastError = `HTTP ${status}`; await markSubscriptionFailure(sub.id, sub.failureCount); }
      } catch (e) {
        transient++; lastError = e instanceof Error ? clip(e.message, 120) : "kesalahan jaringan";
        await markSubscriptionFailure(sub.id, sub.failureCount);
      }
    }
    if (ok > 0) { await finish(row.id, "SENT"); result.sent++; }
    else if (subs.length === 0 || transient === 0) { await finish(row.id, "NO_DEVICE"); result.noDevice++; }
    else if (row.attempts >= MAX_ATTEMPTS) { await finish(row.id, "FAILED", lastError); result.failed++; }
    else {
      await prisma.notificationOutbox.update({ where: { id: row.id }, data: { availableAt: new Date(Date.now() + backoffSeconds(row.attempts) * 1000), lastError } });
      result.retry++;
    }
  }
  return result;
}
const finish = (id: string, outcome: "SENT" | "NO_DEVICE" | "FAILED", lastError?: string) =>
  prisma.notificationOutbox.update({ where: { id }, data: { sentAt: new Date(), outcome, ...(lastError ? { lastError } : {}) } });
/** Langganan yang gagal terus-menerus (tanpa pernah berhasil) dihapus; jangan menumpuk perangkat mati. */
async function markSubscriptionFailure(id: string, previous: number): Promise<void> {
  if (previous + 1 >= 20) { await prisma.pushSubscription.deleteMany({ where: { id } }); return; }
  await prisma.pushSubscription.update({ where: { id }, data: { failureCount: { increment: 1 }, lastFailureAt: new Date() } });
}

/** Buang riwayat antrean yang sudah selesai > 14 hari. */
export async function pruneOutbox(now = new Date()): Promise<number> {
  const r = await prisma.notificationOutbox.deleteMany({ where: { sentAt: { lt: new Date(now.getTime() - 14 * 86_400_000) } } });
  return r.count;
}

// ───────────────────────────── Ringkasan jatuh tempo harian ─────────────────────────────
const localParts = (now: Date, tz: string) => {
  const hour = Number(new Intl.DateTimeFormat("en-GB", { hour: "2-digit", hourCycle: "h23", timeZone: tz }).format(now));
  const iso = todayIso(tz, now);
  const weekday = new Date(`${iso}T12:00:00Z`).getUTCDay(); // 0 = Minggu
  return { hour, iso, weekday };
};
/** Satu ringkasan per hari kerja setelah jam PUSH_DIGEST_HOUR, bila ada invoice jatuh tempo yang belum lunas. Aman dipanggil berulang (kunci unik per hari). */
export async function enqueueOverdueDigest(now = new Date()): Promise<number> {
  if (!pushConfig().enabled) return 0;
  const e = env();
  const { hour, iso, weekday } = localParts(now, e.APP_TIMEZONE);
  if (hour < e.PUSH_DIGEST_HOUR || weekday === 0 || weekday === 6) return 0;
  const count = await prisma.invoice.count({ where: { status: "ISSUED", balanceAmount: { gt: 0n }, dueDate: { lt: isoToDate(iso) }, ...(await notCreditSettled()) } }); // selesai oleh nota kredit (WP-05) tidak dihitung
  if (!count) return 0;
  return queueNotification(prisma, {
    category: "overdue.digest", title: "Invoice jatuh tempo",
    body: `${count} invoice belum lunas melewati jatuh tempo. Buka untuk melihat daftarnya.`,
    url: "/invoices?paymentStatus=OVERDUE", tag: "overdue-digest", dedupeKey: `overdue:${iso}`,
  });
}

/**
 * R7-C2 (keputusan #113, #117): ringkasan HARIAN pencocokan settlement Midtrans — "N pembayaran web belum dicocokkan lebih dari 2 hari" dan "N selisih settlement belum ditinjau".
 * Penerima = pengguna aktif manusia pemegang izin `integration:settlement` (Administrator = pelaksana Alfina Nur Atika, Finance Manager = cadangan Elva Aditya; peran/izin, BUKAN nama
 * di kode) yang tidak mematikan kategorinya; pengguna sistem integrasi (berperan Finance Manager) tidak pernah menerima. Satu notifikasi per hari kerja setelah jam
 * PUSH_DIGEST_HOUR (kunci unik per hari: dipanggil berulang tidak menggandakan, dan hari yang bersih tidak mengirim apa pun). Tidak ada tabel baru: angkanya dihitung dari data.
 * R7-E8 (#121): angkanya = yang BELUM ditinjau (hitungan yang sama dengan lonceng: `countSettlementAttention`); pembayaran yang sudah diberi catatan tinjauan tidak dihitung selama keadaannya sama.
 */
export async function enqueueSettlementDigest(now = new Date()): Promise<number> {
  if (!pushConfig().enabled) return 0;
  const e = env();
  const { hour, iso, weekday } = localParts(now, e.APP_TIMEZONE);
  if (hour < e.PUSH_DIGEST_HOUR || weekday === 0 || weekday === 6) return 0;
  const a = await countSettlementAttention(prisma, now);
  if (a.staleUnmatched === 0 && a.mismatch === 0) return 0;
  // [LMS-F6, #130] Sumber disebut bila ada pembayaran checkout LMS di hitungan (impor settlement yang sama); tanpa LMS teksnya tetap.
  const l = await countLmsSettlementAttention(prisma, now);
  const parts = [
    a.staleUnmatched > 0 ? `${a.staleUnmatched} pembayaran web belum dicocokkan lebih dari ${a.staleDays} hari${lmsShare(l.staleUnmatched, a.staleUnmatched)}` : null,
    a.mismatch > 0 ? `${a.mismatch} selisih settlement belum ditinjau${lmsShare(l.mismatch, a.mismatch)}` : null,
  ].filter((x): x is string => x !== null);
  return queueNotification(prisma, {
    category: "integration.settlement", title: "Pencocokan settlement Midtrans",
    body: `${parts.join("; ")}. Impor laporan settlement terbaru dan tinjau daftarnya.`,
    url: a.staleUnmatched > 0 ? "/integration-settlement?tab=BELUM_DICOCOKKAN&stale=1" : "/integration-settlement?tab=SELISIH", tag: "integration-settlement", dedupeKey: `settlement-digest:${iso}`,
  });
}

// ───────────────────────────── Pengaturan pengguna (halaman Notifikasi desktop) ─────────────────────────────
/** `fingerprint` = SHA-256(endpoint) heksadesimal: klien menghitung hal yang sama untuk mengenali "perangkat ini" tanpa server membocorkan alamat endpoint. */
export interface DeviceDto { id: string; label: string; fingerprint: string; createdAt: string; lastSuccessAt: string | null; failureCount: number }
const endpointFingerprint = (endpoint: string) => createHash("sha256").update(endpoint).digest("hex");
const toDeviceDto = (d: { id: string; label: string | null; endpoint: string; createdAt: Date; lastSuccessAt: Date | null; failureCount: number }): DeviceDto =>
  ({ id: d.id, label: d.label ?? "Perangkat", fingerprint: endpointFingerprint(d.endpoint), createdAt: d.createdAt.toISOString(), lastSuccessAt: d.lastSuccessAt?.toISOString() ?? null, failureCount: d.failureCount });

export interface NotificationSettingsDto {
  configured: boolean;
  publicKey: string | null;
  categories: { id: string; label: string; description: string; enabled: boolean }[];
  devices: DeviceDto[];
}

export async function getNotificationSettings(actor: Actor): Promise<NotificationSettingsDto> {
  const [prefs, devices] = await Promise.all([
    prisma.notificationPreference.findMany({ where: { userId: actor.userId } }),
    prisma.pushSubscription.findMany({ where: { userId: actor.userId }, orderBy: { createdAt: "asc" } }),
  ]);
  const off = new Set(prefs.filter((p) => !p.enabled).map((p) => p.category));
  const cfg = pushConfig();
  return {
    configured: cfg.enabled, publicKey: cfg.publicKey,
    categories: categoriesForRole(actor.role).map((c) => ({ id: c.id, label: c.label, description: c.description, enabled: !off.has(c.id) })),
    devices: devices.map(toDeviceDto),
  };
}

const b64url = z.string().regex(/^[A-Za-z0-9_-]{8,200}$/, "Kunci langganan tidak valid");
export const subscriptionSchema = z.object({
  endpoint: z.string().max(2048),
  keys: z.object({ p256dh: b64url, auth: b64url }),
});
const MAX_DEVICES = 10;

/** Daftarkan/perbarui perangkat ini. Idempoten menurut endpoint; endpoint yang sama dipakai pengguna lain → kepemilikan pindah ke pengguna yang sekarang masuk. */
export async function savePushSubscription(actor: Actor, raw: unknown, userAgent: string | null): Promise<DeviceDto> {
  if (!pushConfig().enabled) throw Errors.conflict("Notifikasi desktop belum diaktifkan di server oleh Administrator.", { reason: "PUSH_DISABLED" });
  const input = parseInput(subscriptionSchema, raw);
  if (!isAllowedPushEndpoint(input.endpoint, env().PUSH_ALLOWED_HOSTS)) {
    throw Errors.validation("Layanan push peramban ini tidak dikenali (hanya Chrome, Edge, Firefox, dan Safari yang didukung).", { endpoint: "Endpoint tidak diizinkan" });
  }
  const label = deviceLabel(userAgent);
  const d = await transaction(async (tx) => {
    const prev = await tx.pushSubscription.findUnique({ where: { endpoint: input.endpoint } });
    const row = prev
      ? await tx.pushSubscription.update({ where: { id: prev.id }, data: { userId: actor.userId, p256dh: input.keys.p256dh, auth: input.keys.auth, label, failureCount: 0 } })
      : await tx.pushSubscription.create({ data: { userId: actor.userId, endpoint: input.endpoint, p256dh: input.keys.p256dh, auth: input.keys.auth, label } });
    const mine = await tx.pushSubscription.findMany({ where: { userId: actor.userId }, orderBy: { createdAt: "asc" }, select: { id: true } });
    if (mine.length > MAX_DEVICES) await tx.pushSubscription.deleteMany({ where: { id: { in: mine.slice(0, mine.length - MAX_DEVICES).filter((m) => m.id !== row.id).map((m) => m.id) } } });
    if (!prev || prev.userId !== actor.userId) {
      await writeAudit(tx, actor, { action: "notification.subscribe", entityType: "User", entityId: actor.userId, summary: `Notifikasi desktop diaktifkan di ${label}`, after: { device: label, movedFromOtherUser: !!prev } });
    }
    return row;
  });
  return toDeviceDto(d);
}

export async function removePushSubscription(actor: Actor, id: string): Promise<void> {
  z.string().uuid().parse(id);
  await transaction(async (tx) => {
    const r = await tx.pushSubscription.deleteMany({ where: { id, userId: actor.userId } });
    if (r.count === 0) throw Errors.notFound("Perangkat");
    await writeAudit(tx, actor, { action: "notification.unsubscribe", entityType: "User", entityId: actor.userId, summary: "Perangkat notifikasi desktop dihapus" });
  });
}

export const preferenceSchema = z.object({ category: z.string().max(60), enabled: z.boolean() });
export async function setNotificationPreference(actor: Actor, raw: unknown): Promise<void> {
  const input = parseInput(preferenceSchema, raw);
  if (!categoriesForRole(actor.role).some((c) => c.id === input.category)) throw Errors.forbidden("Kategori ini tidak tersedia untuk peran Anda.");
  await transaction(async (tx) => {
    await tx.notificationPreference.upsert({ where: { userId_category: { userId: actor.userId, category: input.category } }, create: { userId: actor.userId, category: input.category, enabled: input.enabled }, update: { enabled: input.enabled } });
    await writeAudit(tx, actor, { action: "notification.preference", entityType: "User", entityId: actor.userId, summary: `Notifikasi "${input.category}" ${input.enabled ? "diaktifkan" : "dimatikan"}`, after: input });
  });
}

/** Kirim satu notifikasi uji ke SEMUA perangkat pengguna ini dan laporkan hasilnya (menunggu sampai selesai, agar pengguna melihat apakah berhasil). */
/** `devicesRemoved` > 0 bila layanan push menyatakan perangkat sudah tidak berlaku (404/410) dan server menghapusnya — pengguna perlu mengaktifkan ulang. */
export async function sendTestNotification(actor: Actor): Promise<{ delivered: boolean; devices: number; devicesRemoved: number }> {
  if (!pushConfig().enabled) throw Errors.conflict("Notifikasi desktop belum diaktifkan di server oleh Administrator.", { reason: "PUSH_DISABLED" });
  const devices = await prisma.pushSubscription.count({ where: { userId: actor.userId } });
  if (devices === 0) throw Errors.conflict("Belum ada perangkat terdaftar. Aktifkan notifikasi di perangkat ini lebih dulu.", { reason: "NO_DEVICE" });
  const recent = await prisma.notificationOutbox.count({ where: { userId: actor.userId, category: TEST_CATEGORY, createdAt: { gt: new Date(Date.now() - 60_000) } } });
  if (recent >= 3) throw Errors.rateLimited("Terlalu sering mengirim uji. Tunggu sebentar lalu coba lagi.");
  await queueNotification(prisma, { category: TEST_CATEGORY, userIds: [actor.userId], title: "Notifikasi uji", body: "Notifikasi desktop FMS berfungsi di perangkat ini.", url: "/notifications", tag: "test", dedupeKey: `test:${randomUUID()}` });
  const r = await drainOutbox({ userId: actor.userId });
  const after = await prisma.pushSubscription.count({ where: { userId: actor.userId } });
  return { delivered: r.sent > 0, devices, devicesRemoved: Math.max(0, devices - after) };
}
