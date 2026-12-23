import "server-only";
import { prisma, type Tx } from "../db";
import { loadSettlementAttention } from "./integration-settlement";

/**
 * [LMS-F6, #130] Satu akun merchant Midtrans → satu akun penampung dan SATU impor laporan settlement harian untuk web utama dan checkout LMS: baris pencocokan pembayaran LMS
 * dibuat di tabel yang sama (`integration_settlement_matches`, dicocokkan per `order_id`), jadi impor yang sama langsung mengenalinya. Sumber dibedakan dari ID eksternal
 * pencocokan: pembayaran LMS = `lms-tx:<id>` (web = `midtrans:<uuid>`).
 *
 * Fungsi ini hanya MENAMBAH rincian sumber pada lonceng dan ringkasan harian: definisi "perlu perhatian" tetap `loadSettlementAttention` (satu untuk semua pemakai), dan
 * hitungan total `countSettlementAttention` tidak berubah.
 */
export const LMS_MATCH_PREFIX = "lms-tx:";

export interface LmsSettlementAttention { staleUnmatched: number; mismatch: number }

export async function countLmsSettlementAttention(
  db: Pick<Tx, "integrationSettlementMatch" | "integrationSettlementReview"> = prisma, now: Date = new Date(), opts: { paidThrough?: string } = {},
): Promise<LmsSettlementAttention> {
  const rows = (await loadSettlementAttention(db, now, opts)).filter((r) => r.needsAttention);
  if (rows.length === 0) return { staleUnmatched: 0, mismatch: 0 };
  const lms = new Set((await db.integrationSettlementMatch.findMany({
    where: { id: { in: rows.map((r) => r.matchId) }, externalId: { startsWith: LMS_MATCH_PREFIX } }, select: { id: true },
  })).map((m) => m.id));
  const mine = rows.filter((r) => lms.has(r.matchId));
  return { staleUnmatched: mine.filter((r) => r.status === "BELUM_DICOCOKKAN").length, mismatch: mine.filter((r) => r.status === "SELISIH").length };
}

/** Rincian sumber untuk teks lonceng/ringkasan: kosong bila tidak ada pembayaran LMS di hitungan itu (teks lama tidak berubah). */
export const lmsShare = (lms: number, total: number): string => (lms > 0 ? ` (${lms === total ? "semuanya" : `${lms} di antaranya`} dari checkout LMS)` : "");
