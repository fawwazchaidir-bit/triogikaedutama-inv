import "server-only";
import { Prisma, type PrismaClient } from "@prisma/client";
import { prisma, type Tx } from "../db";
import { dateToIso, isoToDate } from "../json";
import { loadExcludedReversalIds } from "./reversal-review";
import type { ReportSummary } from "../export";
import {
  addToPaymentCashSummary, classifyPaymentForBook, emptyPaymentCashSummary,
  type PaymentBookStatus, type PaymentCashSummary,
} from "@/lib/accounting/payment-cash";

type Client = PrismaClient | Tx;

export interface PaymentCashFilters {
  from: string;
  to: string;
  customerId?: string;
  /** potongan nomor invoice (pencarian dashboard) */
  q?: string;
}

export interface ClassifiedPayment { id: string; date: string; month: string; amount: number; accountId: string | null; status: PaymentBookStatus }

export interface InvoicePaymentCash {
  rows: ClassifiedPayment[];
  /** id pembayaran → nasibnya di buku (untuk menandai baris laporan) */
  statusById: Map<string, PaymentBookStatus>;
  total: PaymentCashSummary;
  /** per bulan kalender (YYYY-MM) menurut tanggal pembayaran */
  byMonth: Map<string, PaymentCashSummary>;
}

/**
 * Pembayaran invoice pada rentang tanggal PEMBAYARAN (invoice draft/diajukan tidak punya pembayaran), diklasifikasikan oleh SATU aturan buku (`payment-cash.ts` — yang sama dengan Arus Kas):
 * `total.history` = neto riwayat (semua baris, termasuk pembalikan & refund negatif); `total.counted` = yang dihitung sebagai kas; sisanya "tidak dihitung" menurut sebabnya.
 * Dipakai Rekap Pembayaran, Rekap Bulanan, dan Dashboard agar ketiganya tidak pernah berbeda definisi.
 */
export async function loadInvoicePaymentCash(f: PaymentCashFilters, db: Client = prisma): Promise<InvoicePaymentCash> {
  const customer = f.customerId ? Prisma.sql`AND i."customerId" = ${f.customerId}::uuid` : Prisma.empty;
  const q = f.q ? Prisma.sql`AND i."number" ILIKE ${"%" + f.q + "%"}` : Prisma.empty;
  const [raw, accounts, excluded] = await Promise.all([
    db.$queryRaw<{ id: string; paymentDate: Date; amount: bigint; cashAccountId: string | null }[]>`
      SELECT p."id", p."paymentDate", p."amount", p."cashAccountId"
        FROM payments p JOIN invoices i ON i."id" = p."invoiceId"
       WHERE p."paymentDate" BETWEEN ${isoToDate(f.from)} AND ${isoToDate(f.to)} AND i."status" NOT IN ('DRAFT','SUBMITTED') ${customer} ${q}
       ORDER BY p."paymentDate", p."createdAt"`,
    db.cashAccount.findMany({ select: { id: true, openingDate: true } }),
    loadExcludedReversalIds(db), // pembalikan salah catat atas pembayaran pra-pembukuan: dilewati bersama aslinya
  ]);
  const openings = new Map(accounts.map((a) => [a.id, dateToIso(a.openingDate)]));

  const rows: ClassifiedPayment[] = [];
  const statusById = new Map<string, PaymentBookStatus>();
  const total = emptyPaymentCashSummary();
  const byMonth = new Map<string, PaymentCashSummary>();
  for (const r of raw) {
    const date = dateToIso(r.paymentDate);
    const amount = Number(r.amount);
    const status = classifyPaymentForBook({ date, accountId: r.cashAccountId, ...(excluded.has(r.id) ? { excluded: true } : {}) }, openings);
    const month = date.slice(0, 7);
    rows.push({ id: r.id, date, month, amount, accountId: r.cashAccountId, status });
    statusById.set(r.id, status);
    addToPaymentCashSummary(total, amount, status);
    addToPaymentCashSummary(byMonth.get(month) ?? byMonth.set(month, emptyPaymentCashSummary()).get(month)!, amount, status);
  }
  return { rows, statusById, total, byMonth };
}

/** Keterangan ruang lingkup yang SAMA di laporan, dashboard, dan panduan: yang dibandingkan adalah pembayaran invoice, bukan seluruh kas. */
export const PAYMENT_CASH_SCOPE_NOTE =
  "Ruang lingkup: hanya pembayaran invoice. Bandingkan \"Dihitung sebagai kas\" dengan baris \"Penerimaan dari invoice\" pada Laporan Keuangan → Arus Kas untuk periode yang sama; " +
  "buku kas juga memuat penerimaan lain, pengeluaran, dan transfer. Yang tidak dihitung dijelaskan menurut sebabnya, bukan dihilangkan.";

/** Ringkasan pemisah di bawah Rekap Pembayaran / Rekap Bulanan: riwayat (neto semua baris) vs yang dihitung sebagai kas di buku, beserta sebab selisihnya. */
export function paymentCashReportSummary(s: PaymentCashSummary): ReportSummary {
  const rowCount = s.counted.count + s.notCounted.BEFORE_OPENING.count + s.notCounted.NO_ACCOUNT.count + s.notCounted.SKIPPED_REVERSAL.count;
  return {
    heading: "Riwayat pembayaran vs uang yang dihitung sebagai kas",
    lines: [
      { label: "Neto riwayat pembayaran invoice (seluruh baris periode ini, pembalikan & refund negatif)", count: rowCount, amount: s.history, emphasis: true },
      { label: "Dihitung sebagai kas di buku (pembayaran invoice)", count: s.counted.count, amount: s.counted.amount, emphasis: true },
      { label: "Tidak dihitung — sebelum saldo awal akun (bagian saldo awal; belum tentu terbukti)", count: s.notCounted.BEFORE_OPENING.count, amount: s.notCounted.BEFORE_OPENING.amount },
      { label: "Tidak dihitung — belum berakun (belum di saldo rekening mana pun)", count: s.notCounted.NO_ACCOUNT.count, amount: s.notCounted.NO_ACCOUNT.amount },
      { label: "Tidak dihitung — pembalikan salah catat (dilewati bersama pembayaran aslinya)", count: s.notCounted.SKIPPED_REVERSAL.count, amount: s.notCounted.SKIPPED_REVERSAL.amount },
    ],
    note: PAYMENT_CASH_SCOPE_NOTE,
  };
}
