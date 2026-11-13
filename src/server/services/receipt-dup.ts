import "server-only";
import type { Tx } from "../db";
import { dateToIso, isoToDate } from "../json";

/**
 * ═══════════ PENGAMAN GANDA LINTAS MODUL UNTUK UANG MASUK ═══════════
 * Uang yang sama dapat dicatat lewat tiga pintu: (a) DP yang dibukukan saat invoice terbit, (b) pembayaran invoice biasa, (c) penerimaan lain (entri kas masuk).
 * Pemeriksaan "serupa" harus berlaku pada SEMUA urutan: apa pun yang dicatat belakangan membandingkan dirinya dengan yang sudah ada di kedua modul.
 *  • serupa = akun yang sama + nominal uang (setelah PPh dipotong) yang sama + tanggal dalam ±7 hari;
 *  • yang dihitung: entri kas masuk aktif (menunggu persetujuan / berlaku, belum dibalik) dan pembayaran invoice yang belum dibalik (DP termasuk);
 *  • dua pengguna hampir bersamaan: ketiga pintu mengambil KUNCI PENASIHAT yang sama (akun + nominal) sebelum membandingkan, sehingga yang kedua selalu melihat yang
 *    pertama yang sudah tercatat — tidak ada celah "dua-duanya lolos tanpa peringatan".
 *  • Pencatatan tetap dapat dilanjutkan bila memang dua penerimaan berbeda: konfirmasi + alasan (≥ 5 karakter) yang tersimpan di baris & audit log.
 */
export const RECEIPT_DUP_WINDOW_DAYS = 7;

export interface SimilarReceiptDto {
  type: "CASH_ENTRY" | "PAYMENT";
  id: string; label: string; date: string; amount: number; reference: string | null; recordedByName: string; createdAt: string;
  /** Hanya untuk PAYMENT. */
  isDownPayment?: boolean; invoiceNumber?: string | null; customerName?: string;
  /** Hanya untuk CASH_ENTRY. */
  status?: "PENDING" | "APPROVED";
}

/** Kunci penasihat tingkat transaksi untuk (akun, nominal uang). Dipakai SEMUA pintu uang masuk sebelum membandingkan, agar pemeriksaan serentak aman. */
export const lockReceiptDup = (tx: Tx, accountId: string, cash: number) =>
  tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${`receipt-dup:${accountId}:${cash}`}, 0))`;

const shift = (date: string, days: number) => isoToDate(new Date(Date.parse(`${date}T00:00:00Z`) + days * 86_400_000).toISOString().slice(0, 10));

/** Penerimaan lain yang mungkin SAMA dengan uang ini. `entries`/`payments` memilih sisi mana yang dibandingkan (pemanggil biasanya hanya sisi MODUL LAIN-nya, atau keduanya untuk DP). */
export async function findSimilarReceipts(tx: Tx, q: { accountId: string; date: string; cash: number; entries: boolean; payments: boolean }): Promise<SimilarReceiptDto[]> {
  const lo = shift(q.date, -RECEIPT_DUP_WINDOW_DAYS);
  const hi = shift(q.date, RECEIPT_DUP_WINDOW_DAYS);
  const [entries, pays] = await Promise.all([
    q.entries ? tx.cashEntry.findMany({
      where: { cashAccountId: q.accountId, direction: "IN", entryType: "ENTRY", status: { in: ["APPROVED", "PENDING"] }, reversal: { is: null }, amount: BigInt(q.cash), entryDate: { gte: lo, lte: hi } },
      include: { createdBy: { select: { name: true } } }, orderBy: { createdAt: "asc" }, take: 5,
    }) : Promise.resolve([]),
    q.payments ? tx.payment.findMany({
      where: { cashAccountId: q.accountId, entryType: "PAYMENT", reversal: { is: null }, amount: BigInt(q.cash), paymentDate: { gte: lo, lte: hi } },
      include: { recordedBy: { select: { name: true } }, invoice: { select: { number: true, customerNameSnapshot: true } } }, orderBy: { createdAt: "asc" }, take: 5,
    }) : Promise.resolve([]),
  ]);
  return [
    ...entries.map((e): SimilarReceiptDto => ({
      type: "CASH_ENTRY", id: e.id, label: e.description, date: dateToIso(e.entryDate), amount: Number(e.amount), reference: e.reference,
      recordedByName: e.createdBy.name, createdAt: e.createdAt.toISOString(), status: e.status as "PENDING" | "APPROVED",
    })),
    ...pays.map((p): SimilarReceiptDto => ({
      type: "PAYMENT", id: p.id, label: `${p.isDownPayment ? "DP" : "Pembayaran"} invoice ${p.invoice.number ?? "—"} — ${p.invoice.customerNameSnapshot}`, date: dateToIso(p.paymentDate), amount: Number(p.amount),
      reference: p.reference, recordedByName: p.recordedBy.name, createdAt: p.createdAt.toISOString(), isDownPayment: p.isDownPayment, invoiceNumber: p.invoice.number, customerName: p.invoice.customerNameSnapshot,
    })),
  ];
}
