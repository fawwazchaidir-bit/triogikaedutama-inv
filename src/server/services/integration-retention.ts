import "server-only";
import { Prisma, type PrismaClient } from "@prisma/client";
import { prisma } from "../db";

/**
 * ═══════════ RETENSI DATA PRIBADI INTEGRASI (R7-E7; keputusan CEO #120, usulan W-4 opsi A) ═══════════
 * Pekerja terjadwal HARIAN (`scripts/integration-retention.ts`, dipanggil cron — tidak bergantung lalu lintas) yang melakukan dua hal, hanya pada tabel INTEGRASI:
 *
 *  (a) `integration_events.requestBody`: untuk baris yang sudah DITUTUP (RESOLVED atau DISMISSED) LEBIH DARI 90 hari, empat bidang pribadi peserta
 *      (`registration.participant.name`, `.email`, `.phone`, `.institution`) diganti penanda tetap `[dikaburkan]`. Bagian non-pribadi (orderId, tanggal bayar, nominal,
 *      program, harga, id pembayaran Midtrans) DIPERTAHANKAN. Baris OPEN tidak pernah disentuh, seberapa pun tuanya. Saat dikaburkan, kunci penanda `_retensi` ditambahkan
 *      ke badan itu sehingga run berikutnya melewatinya (idempoten: run ulang = 0 baris). Waktu penutupan = `resolvedAt` (diisi saat penutupan otomatis, "Proses ulang",
 *      dan "Tandai selesai"; CHECK `integration_events_status_shape` menjamin baris yang ditutup selalu punya `resolvedAt`). Penolakan baru atas ID yang sama membuka kembali baris itu DAN menimpa badannya dengan
 *      isi baru yang utuh (`recordIntegrationException`) — penanda hilang bersama badan lamanya, jadi jam 90 hari mulai dari penutupan berikutnya.
 *      Badan yang sudah dikaburkan TIDAK PERNAH dapat dikirim ulang: "Proses ulang" hanya untuk baris OPEN (dan baris OPEN tidak pernah dikaburkan), dan seandainya status
 *      dipaksa, email `[dikaburkan]` tidak lolos skema pembayaran sehingga ditolak `STORED_PAYLOAD_INVALID` sebelum ada yang dikirim.
 *  (b) `api_idempotency.responseBody`: jawaban tersimpan (memuat nama & email pelanggan) untuk kunci yang sudah LEBIH DARI 7 hari (`createdAt`, sama dengan pembersihan
 *      oportunistik `pruneIntegrationLogs`) dikosongkan (NULL; kolom memang `Json?`, bukan perubahan skema). BARIS TIDAK DIHAPUS dan `requestHash`/`state`/`responseStatus`
 *      tidak diubah: kunci yang sama dengan isi berbeda tetap `422 IDEMPOTENCY_KEY_REUSED`. Kunci yang sama dengan isi yang sama sesudah itu diperlakukan sebagai kunci
 *      kedaluwarsa oleh `machine-route.ts` (dijalankan lagi; kunci alami `externalId` menjaga agar tidak ganda) — tidak pernah memutar `null`.
 *
 * Tidak menyentuh tabel buku/jurnal/pembayaran/invoice/pelanggan (hanya `integration_events` dan `api_idempotency`) dan tidak mengubah skema. Setiap run (kecuali dry-run)
 * menulis SATU baris audit `integration.retention.run` (pelaku `cli:integration-retention`, bukan pengguna manusia) berisi jumlah baris dan batas waktu — sekaligus
 * jejak "pekerja ini sudah berjalan" (`getLastRetentionRun`, `db:integration-retention -- --status`).
 *
 * Batas waktu dihitung di aplikasi dari `now` yang diberikan (bukan `now()` basis data) dan dibandingkan secara KETAT: tepat 90 hari / tepat 7 hari BELUM kedaluwarsa.
 * Pekerjaan dipecah dalam batch (satu pernyataan = satu transaksi singkat, `FOR UPDATE SKIP LOCKED`) agar tidak mengunci lama dan aman bila dua run bertumpuk.
 */

/** Baris pengecualian yang ditutup lebih dari sekian hari dikaburkan (#120). */
export const RETENTION_EVENTS_DAYS = 90;
/** Jawaban idempotensi yang lebih tua dari sekian hari dikosongkan (#120). */
export const RETENTION_IDEMPOTENCY_DAYS = 7;
/** Baris per batch (satu transaksi per batch). */
export const RETENTION_BATCH_SIZE = 500;
/** Penanda tetap pengganti nama, email, telepon, dan instansi. Bukan email sah (sengaja): badan yang sudah dikaburkan tidak lolos skema pembayaran. */
export const RETENTION_PLACEHOLDER = "[dikaburkan]";
/** Kunci penanda di akar `requestBody` yang menandai badan sudah dikaburkan. */
export const RETENTION_MARKER_KEY = "_retensi";
export const RETENTION_AUDIT_ACTION = "integration.retention.run";
/** Pelaku audit untuk pekerjaan sistem tanpa sesi pengguna (pola `cli` seperti skrip `create-user`). */
export const RETENTION_ACTOR = "cli:integration-retention";
/** Pemeriksaan kesehatan: run terakhir lebih tua dari ini (cron harian terlewat) = peringatan. */
export const RETENTION_STALE_HOURS = 36;

const DAY_MS = 86_400_000;
const MAX_BATCHES = 10_000;

export interface RetentionOptions {
  /** Waktu acuan (bawaan: sekarang). Batas dihitung dari sini. */
  now?: Date;
  retentionDays?: number;
  idempotencyDays?: number;
  /** Hanya menghitung yang AKAN berubah; tidak menulis apa pun (termasuk audit). */
  dryRun?: boolean;
  batchSize?: number;
}

export interface RetentionResult {
  dryRun: boolean;
  now: string;
  retentionDays: number;
  idempotencyDays: number;
  eventsCutoff: string;
  idempotencyCutoff: string;
  /** Jumlah baris `integration_events` dikaburkan (dry-run: yang AKAN dikaburkan). */
  eventsObscured: number;
  /** Jumlah baris `api_idempotency` yang jawabannya dikosongkan (dry-run: yang AKAN dikosongkan). */
  idempotencyCleared: number;
  batches: number;
  /** Id baris audit (null pada dry-run). */
  auditId: string | null;
}

function positiveInt(v: number, name: string, max: number): number {
  if (!Number.isInteger(v) || v < 1 || v > max) throw new RangeError(`${name} harus bilangan bulat 1–${max}, bukan ${String(v)}`);
  return v;
}

const sqlTs = (d: Date) => d.toISOString();

/** Syarat baris `integration_events` yang harus dikaburkan: ditutup (RESOLVED/DISMISSED), LEBIH tua dari batas (`resolvedAt`), belum bertanda `_retensi`. Satu definisi untuk hitungan, pemilihan batch, dan pengecekan ulang saat UPDATE. */
const eventsDue = (cutoffIso: string) => Prisma.sql`
  "status" IN ('RESOLVED', 'DISMISSED')
  AND "resolvedAt" < ${cutoffIso}::timestamp
  AND ("requestBody" -> '_retensi') IS NULL`;

/** Syarat baris `api_idempotency` yang jawabannya dikosongkan: sudah SELESAI (DONE), masih punya jawaban, dibuat LEBIH dari batas lalu. */
const idempotencyDue = (cutoffIso: string) => Prisma.sql`
  "state" = 'DONE' AND "responseBody" IS NOT NULL AND "createdAt" < ${cutoffIso}::timestamp`;

async function countEventCandidates(db: PrismaClient, cutoffIso: string): Promise<number> {
  const rows = await db.$queryRaw<{ n: number }[]>`SELECT count(*)::int AS n FROM "integration_events" WHERE ${eventsDue(cutoffIso)}`;
  return rows[0]?.n ?? 0;
}

async function countIdempotencyCandidates(db: PrismaClient, cutoffIso: string): Promise<number> {
  const rows = await db.$queryRaw<{ n: number }[]>`SELECT count(*)::int AS n FROM "api_idempotency" WHERE ${idempotencyDue(cutoffIso)}`;
  return rows[0]?.n ?? 0;
}

/** Satu batch pengaburan; mengembalikan jumlah baris yang berubah. Syarat diulang di UPDATE: baris yang dibuka kembali di sela pemilihan dan penulisan dilewati. */
async function obscureEventsBatch(db: PrismaClient, cutoffIso: string, nowIso: string, limit: number): Promise<number> {
  return db.$executeRaw`
    WITH picked AS (
      SELECT "id" FROM "integration_events"
       WHERE ${eventsDue(cutoffIso)}
       ORDER BY "id"
       LIMIT ${limit}
       FOR UPDATE SKIP LOCKED
    )
    UPDATE "integration_events" e
       SET "requestBody" = jsonb_set(
             CASE
               WHEN jsonb_typeof(e."requestBody" #> '{registration,participant}') = 'object' THEN
                 jsonb_set(e."requestBody", '{registration,participant}',
                   (e."requestBody" #> '{registration,participant}')
                   || jsonb_build_object('name', ${RETENTION_PLACEHOLDER}::text, 'email', ${RETENTION_PLACEHOLDER}::text,
                                         'phone', ${RETENTION_PLACEHOLDER}::text, 'institution', ${RETENTION_PLACEHOLDER}::text))
               -- [LMS-F2, #120] Badan penjualan LMS: pembeli (nama, email) dan perusahaan (nama, NPWP) dikaburkan; nominal, order_id, item, masa akses tetap.
               WHEN e."requestBody" ->> 'source' = 'lms_checkout' OR e."requestBody" ->> '_lms' = 'true' THEN
                 -- [LMS-R2] badan mentah: potongan teks _rawText ikut dikaburkan (operand kanan menang pada ||)
                 jsonb_set(
                   CASE WHEN jsonb_typeof(e."requestBody" -> 'buyer') = 'object' THEN
                     jsonb_set(e."requestBody", '{buyer}', (e."requestBody" -> 'buyer') || jsonb_build_object('name', ${RETENTION_PLACEHOLDER}::text, 'email', ${RETENTION_PLACEHOLDER}::text))
                   ELSE e."requestBody" END,
                   '{company}',
                   CASE WHEN jsonb_typeof(e."requestBody" -> 'company') = 'object' THEN
                     (e."requestBody" -> 'company') || jsonb_build_object('name', ${RETENTION_PLACEHOLDER}::text, 'npwp', ${RETENTION_PLACEHOLDER}::text)
                   ELSE coalesce(e."requestBody" -> 'company', 'null'::jsonb) END)
                 || (CASE WHEN e."requestBody" ? '_rawText' THEN jsonb_build_object('_rawText', ${RETENTION_PLACEHOLDER}::text) ELSE '{}'::jsonb END)
               WHEN jsonb_typeof(e."requestBody") = 'object' THEN e."requestBody"
               ELSE '{}'::jsonb
             END,
             '{_retensi}',
             jsonb_build_object('pribadi', 'dikaburkan', 'pada', ${nowIso}::text, 'keputusan', '#120'))
      FROM picked
     WHERE e."id" = picked."id" AND ${eventsDue(cutoffIso)}`;
}

/** Satu batch pengosongan jawaban idempotensi (hanya `responseBody`; baris, `requestHash`, `state`, dan `responseStatus` tetap). */
async function clearIdempotencyBatch(db: PrismaClient, cutoffIso: string, limit: number): Promise<number> {
  return db.$executeRaw`
    WITH picked AS (
      SELECT "id" FROM "api_idempotency"
       WHERE ${idempotencyDue(cutoffIso)}
       ORDER BY "createdAt", "id"
       LIMIT ${limit}
       FOR UPDATE SKIP LOCKED
    )
    UPDATE "api_idempotency" a
       SET "responseBody" = NULL
      FROM picked
     WHERE a."id" = picked."id" AND ${idempotencyDue(cutoffIso)}`;
}

/**
 * Jalankan retensi sekali. Idempoten: menjalankannya lagi (tanpa data baru yang kedaluwarsa) mengubah 0 baris. Melempar bila gagal (skrip keluar dengan kode ≠ 0);
 * pada kegagalan di tengah jalan, batch yang sudah selesai tetap berlaku (aman diulang) dan satu baris audit dengan `error` dicatat bila bisa.
 */
export async function runIntegrationRetention(opts: RetentionOptions = {}, db: PrismaClient = prisma): Promise<RetentionResult> {
  const now = opts.now ?? new Date();
  if (Number.isNaN(now.getTime())) throw new RangeError("now bukan tanggal sah");
  const retentionDays = positiveInt(opts.retentionDays ?? RETENTION_EVENTS_DAYS, "retentionDays", 3650);
  const idempotencyDays = positiveInt(opts.idempotencyDays ?? RETENTION_IDEMPOTENCY_DAYS, "idempotencyDays", 3650);
  const batchSize = positiveInt(opts.batchSize ?? RETENTION_BATCH_SIZE, "batchSize", 5000);
  const dryRun = opts.dryRun === true;
  const eventsCutoff = sqlTs(new Date(now.getTime() - retentionDays * DAY_MS));
  const idempotencyCutoff = sqlTs(new Date(now.getTime() - idempotencyDays * DAY_MS));
  const base = { dryRun, now: sqlTs(now), retentionDays, idempotencyDays, eventsCutoff, idempotencyCutoff };

  if (dryRun) {
    return {
      ...base, eventsObscured: await countEventCandidates(db, eventsCutoff), idempotencyCleared: await countIdempotencyCandidates(db, idempotencyCutoff), batches: 0, auditId: null,
    };
  }

  let eventsObscured = 0;
  let idempotencyCleared = 0;
  let batches = 0;
  const audit = async (error?: string) => {
    const row = await db.auditLog.create({
      data: {
        actorId: null, actorEmail: RETENTION_ACTOR, actorRole: null, action: RETENTION_AUDIT_ACTION, entityType: "IntegrationRetention", entityId: null,
        summary: error
          ? `Retensi data pribadi integrasi (#120) GAGAL di tengah jalan: ${eventsObscured} pengecualian dikaburkan, ${idempotencyCleared} jawaban idempotensi dikosongkan sebelum galat`
          : `Retensi data pribadi integrasi (#120): ${eventsObscured} pengecualian dikaburkan, ${idempotencyCleared} jawaban idempotensi dikosongkan`,
        after: { ...base, dryRun: false, batchSize, eventsObscured, idempotencyCleared, batches, ...(error ? { error: error.slice(0, 500) } : {}) } satisfies Prisma.InputJsonObject,
      },
      select: { id: true },
    });
    return row.id.toString();
  };

  try {
    for (let i = 0; i < MAX_BATCHES; i++) {
      const n = await obscureEventsBatch(db, eventsCutoff, base.now, batchSize);
      eventsObscured += n; batches += n > 0 ? 1 : 0;
      if (n < batchSize) break;
    }
    for (let i = 0; i < MAX_BATCHES; i++) {
      const n = await clearIdempotencyBatch(db, idempotencyCutoff, batchSize);
      idempotencyCleared += n; batches += n > 0 ? 1 : 0;
      if (n < batchSize) break;
    }
  } catch (e) {
    await audit(e instanceof Error ? e.message : String(e)).catch(() => undefined);
    throw e;
  }
  return { ...base, eventsObscured, idempotencyCleared, batches, auditId: await audit() };
}

export interface LastRetentionRun {
  at: Date;
  eventsObscured: number | null;
  idempotencyCleared: number | null;
  failed: boolean;
  /** Umur dalam jam dari `now`. */
  ageHours: number;
  /** Lebih tua dari `RETENTION_STALE_HOURS` (cron harian terlewat). */
  stale: boolean;
}

/** Pemeriksaan kesehatan murah: run (bukan dry-run) terakhir menurut audit log; null bila belum pernah berjalan. */
export async function getLastRetentionRun(now: Date = new Date(), db: PrismaClient = prisma): Promise<LastRetentionRun | null> {
  const row = await db.auditLog.findFirst({ where: { action: RETENTION_AUDIT_ACTION }, orderBy: { id: "desc" }, select: { createdAt: true, after: true } });
  if (!row) return null;
  const a = (typeof row.after === "object" && row.after !== null && !Array.isArray(row.after) ? row.after : {}) as Record<string, unknown>;
  const num = (v: unknown) => (typeof v === "number" ? v : null);
  const ageHours = (now.getTime() - row.createdAt.getTime()) / 3_600_000;
  return { at: row.createdAt, eventsObscured: num(a.eventsObscured), idempotencyCleared: num(a.idempotencyCleared), failed: typeof a.error === "string", ageHours, stale: ageHours > RETENTION_STALE_HOURS };
}
