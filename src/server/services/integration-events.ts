import "server-only";
import { Prisma, type PrismaClient } from "@prisma/client";
import { AppError } from "../errors";
import { toJson } from "../json";
import { queueNotification } from "./push";
import { EXCEPTION_REASONS, isExceptionReason, type ExceptionReason } from "@/lib/integration/exception-reasons";

/**
 * ═══════════ KOTAK MASUK PENGECUALIAN INTEGRASI — SISI TULIS ═══════════
 * Penolakan BISNIS atas pembayaran peserta dari web utama (buku ditutup, penomoran belum dikonfirmasi, harga tak cocok, ...) tidak boleh
 * hilang diam-diam: Finance perlu melihatnya. Satu baris per (kredensial, externalId) — kiriman ulang menambah `attempts`, bukan baris baru.
 *
 * Penulisan dilakukan di panggilan prisma TERPISAH, SETELAH transaksi pemrosesan gagal: transaksi yang di-rollback tidak dapat menyimpan apa pun,
 * dan kegagalan mencatat pengecualian tidak boleh menutupi galat aslinya (fungsi di sini tidak pernah melempar). Penutupan otomatis
 * (kiriman ulang berhasil) terjadi DI DALAM transaksi pemrosesan yang sukses — lihat `closeOpenExceptionsTx`.
 *
 * KUNCI BUKU (R7-F6, audit tahap 2 T2-7): penulisan itu sendiri satu transaksi pendek yang LEBIH DULU mengambil kunci penasihat 'books_lock' BERSAMA — kunci yang sama dengan
 * pencatatan lain (pembayaran, entri kas, transfer) dan yang dipegang EKSKLUSIF oleh tutup buku (`closePeriod`). Butir wajib tutup buku "pengecualian integrasi OPEN bertanggal ≤
 * akhir bulan" dibaca di dalam transaksi penutupan; tanpa kunci ini sebuah pengecualian dapat komit di antara pembacaan itu dan komit penutupan sehingga bulan tertutup dengan
 * pengecualian OPEN (pembetulannya hanya membuka kembali bulan itu). Dengan kunci ini hanya ada dua urutan yang mungkin: tercatat SEBELUM penutupan membaca (penutupan ditolak
 * butir wajib) atau menunggu penutupan selesai lalu tercatat SESUDAH komitnya — sama dengan pengecualian yang datang sesudah bulan ditutup (penolakan `BOOKS_CLOSED`).
 * URUTAN KUNCI: 'books_lock' (bersama) → baris pengecualian — sama dengan transaksi pemrosesan pembayaran/Proses ulang (kunci bersama dulu, baru `closeOpenExceptionsTx`):
 * pencatatan TIDAK pernah memegang kunci baris sambil menunggu kunci buku (kebalikannya membuat transaksi pemrosesan menunggu pencatatan yang antre di belakang penutupan yang
 * menunggu transaksi pemrosesan itu — siklus yang baru diurai PostgreSQL setelah `deadlock_timeout`). Kunci bersama tidak saling menghalangi; hanya penutupan/pembukaan kembali/pembekuan yang
 * membuat pencatatan menunggu (batas waktu transaksi di atas batas penutupan 90 detik, agar penolakan bisnis tidak hilang hanya karena menunggu). Notifikasi dan pencarian invoice
 * tetap di luar transaksi (kunci dipegang sesingkat mungkin).
 */

/** Alasan (dari galat bisnis 409/422 ber-`reason`) yang dicatat sebagai pengecualian; selain itu cukup audit log mesin. */
export function exceptionReasonOf(e: unknown): ExceptionReason | null {
  if (!(e instanceof AppError) || (e.status !== 409 && e.status !== 422)) return null;
  const reason = e.extra?.reason;
  return isExceptionReason(reason) ? reason : null;
}

export interface RecordExceptionInput {
  clientId: string;
  /** X-Request-Id percobaan ini (penelusuran log). */
  requestId: string | null;
  externalId: string;
  orderId: string;
  /** Badan permintaan LENGKAP (yang sudah lolos skema) — dipakai "Proses ulang" oleh Finance. */
  requestBody: unknown;
  error: AppError;
  /** Antrekan notifikasi push ke Finance/Administrator (bawaan ya). "Proses ulang" yang gagal lagi tidak perlu mengirim ulang. */
  notify?: boolean;
  /**
   * [LMS-F2] Sumber lain (checkout LMS): katalog alasan sendiri dan kunci invoice sendiri. Tanpa ini = perilaku web utama persis seperti sebelumnya.
   * `reasonOf` = alasan yang dicatat (null = tidak dicatat); `label` = judul notifikasi; `invoiceKey` = kunci alami invoice untuk tautan.
   */
  source?: { reasonOf: (e: AppError) => string | null; label: (reason: string) => string; invoiceKey: { externalSource: string; externalRef: string } };
}

/** Batas transaksi penulisan: di atas batas penutupan buku (90 dtk, `periods.ts`) — menunggu penutupan yang sah tidak boleh membuat pengecualian hilang. */
const WRITE_TX_OPTIONS = { maxWait: 10_000, timeout: 120_000 } as const;

/**
 * Catat (atau perbarui) pengecualian untuk galat bisnis ini. Mengembalikan baris yang tersimpan, atau null bila galat bukan jenis yang dicatat
 * atau penulisan gagal. TIDAK PERNAH melempar.
 *  • baris baru → status OPEN, attempts 1;
 *  • baris sudah ada → attempts + 1, alasan/pesan/badan/waktu terbaru; baris yang sudah ditutup (RESOLVED/DISMISSED) dibuka kembali karena
 *    ada penolakan baru atas ID yang sama (riwayat keputusan sebelumnya tetap ada di audit log).
 */
export async function recordIntegrationException(db: PrismaClient, i: RecordExceptionInput): Promise<{ id: string; attempts: number; reason: string } | null> {
  const reason = i.source ? i.source.reasonOf(i.error) : exceptionReasonOf(i.error);
  if (!reason) return null;
  try {
    // Invoice pesanan ini (bila sudah ada, mis. OVERPAYMENT pada event kedua) untuk tautan di UI.
    const invoice = await db.invoice.findUnique({ where: { externalSource_externalRef: i.source?.invoiceKey ?? { externalSource: "web-utama", externalRef: i.orderId } }, select: { id: true } });
    const common = { orderId: i.orderId, reason, message: i.error.message, requestBody: toJson(i.requestBody), lastRequestId: i.requestId, ...(invoice ? { invoiceId: invoice.id } : {}) };
    // Tiap percobaan = transaksi sendiri (galat unik P2002 membatalkan transaksinya; pengulangan memulai yang baru). Kunci buku bersama diambil PERTAMA, sebelum baris disentuh.
    const write = () => db.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT pg_advisory_xact_lock_shared(hashtext('books_lock'))`;
      return tx.integrationEvent.upsert({
        where: { clientId_externalId: { clientId: i.clientId, externalId: i.externalId } },
        create: { clientId: i.clientId, externalId: i.externalId, ...common },
        update: {
          ...common, attempts: { increment: 1 }, lastSeenAt: new Date(),
          status: "OPEN", resolvedAt: null, resolvedById: null, resolution: null, resolutionNote: null,
        },
      });
    }, WRITE_TX_OPTIONS);
    let event;
    try {
      event = await write();
    } catch (e) {
      // Dua penolakan pertama bersamaan untuk ID yang sama: yang kalah mengulang sebagai pembaruan.
      if (!(e instanceof Prisma.PrismaClientKnownRequestError && e.code === "P2002")) throw e;
      event = await write();
    }
    if (i.notify !== false) {
      await queueNotification(db, {
        category: "integration.exception", title: "Pengecualian integrasi baru",
        body: `${i.source ? i.source.label(reason) : EXCEPTION_REASONS[reason as ExceptionReason].label} — pesanan ${i.orderId.slice(0, 8)}`, // tanpa nama peserta/nominal
        url: "/integration-exceptions?status=OPEN", tag: "integration-exceptions",
        dedupeKey: `integration.exception:${event.id}:${event.attempts}`,
      }).catch((e: unknown) => console.error("[integration] notifikasi pengecualian gagal:", e));
    }
    return { id: event.id, attempts: event.attempts, reason };
  } catch (e) {
    console.error("[integration] gagal mencatat pengecualian:", e);
    return null;
  }
}

/**
 * Penutupan otomatis: pemrosesan untuk (kredensial, externalId) ini BERHASIL — kiriman ulang web atau "Proses ulang" — sehingga baris OPEN-nya selesai.
 * Dipanggil DI DALAM transaksi pemrosesan agar atomik dengan pencatatan pembayarannya. Baris DISMISSED tidak disentuh (keputusan Finance dihormati).
 * `resolvedById` diisi hanya bila penutupan berasal dari tindakan manusia ("Proses ulang").
 */
export async function closeOpenExceptionsTx(
  tx: Pick<PrismaClient, "integrationEvent">, i: { clientId: string; externalId: string; invoiceId: string; resolvedById?: string | null },
): Promise<number> {
  const r = await tx.integrationEvent.updateMany({
    where: { clientId: i.clientId, externalId: i.externalId, status: "OPEN" },
    data: { status: "RESOLVED", resolvedAt: new Date(), resolvedById: i.resolvedById ?? null, resolution: "PROCESSED", invoiceId: i.invoiceId },
  });
  return r.count;
}
