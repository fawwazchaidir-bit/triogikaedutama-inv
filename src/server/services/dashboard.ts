import "server-only";
import { z } from "zod";
import { Prisma } from "@prisma/client";
import { prisma } from "../db";
import { env } from "../env";
import { loadInvoicePaymentCash } from "./payment-cash";
import { creditedSum, notCreditSettled } from "./credit-notes";
import { assertCan, type Actor } from "../actor";
import { isoToDate } from "../json";
import { parseInput } from "../validate";
import { currentYearMonth, todayIso } from "@/lib/format";
import { isoDate } from "@/lib/validation/common";
import { DERIVED_STATUS_ORDER, type DerivedStatus } from "@/lib/invoice-status";

/**
 * ═══════════ DEFINISI ANGKA (agar tidak terjadi penghitungan ganda) ═══════════
 *  • NILAI INVOICE  = Σ totalAmount invoice berstatus ISSUED (menurut TANGGAL INVOICE). Draft & batal TIDAK dihitung.
 *                     Ini "penjualan yang ditagihkan", bukan uang masuk.
 *  • PENERIMAAN KAS = Σ ledger pembayaran (PAYMENT positif + REVERSAL & REFUND negatif) menurut TANGGAL PEMBAYARAN.
 *                     DP juga baris ledger → dihitung SEKALI di sini, dan TIDAK mengurangi "Nilai invoice".
 *  • PIUTANG        = Σ balanceAmount invoice ISSUED (total − Σ ledger) pada saat ini. Invoice lunas = saldo 0.
 *  • OVERDUE        = ISSUED, saldo > 0, jatuh tempo < hari ini (Asia/Jakarta). Diturunkan saat query (tanpa cron).
 *  Dasbor ini BUKAN laporan akuntansi (tanpa jurnal / pengakuan pendapatan).
 */

export const dashboardQuerySchema = z.object({
  from: isoDate.optional(),
  to: isoDate.optional(),
  customerId: z.string().uuid().optional(),
  status: z.enum(["DRAFT", "SUBMITTED", "ISSUED", "CANCELLED"]).optional(),
  paymentStatus: z.enum(["UNPAID", "PARTIALLY_PAID", "PAID", "OVERDUE"]).optional(),
  q: z.string().max(60).optional(),
});

export interface DashboardData {
  period: { from: string; to: string };
  today: string;
  /** KPI kalender (tidak terpengaruh filter periode; terpengaruh filter pelanggan/nomor) */
  monthInvoiced: number;
  yearInvoiced: number;
  /** KPI untuk periode & filter terpilih */
  issuedCount: number;
  invoicedAmount: number;
  /**
   * NETO RIWAYAT pembayaran invoice pada periode (pembayaran + DP, pembalikan & refund negatif) — BUKAN angka buku kas.
   * Jangan menamainya "penerimaan kas": bagian yang dihitung sebagai kas di buku ada di `paymentCash.countedAmount`.
   */
  receivedAmount: number;
  /** Pembayaran invoice yang dihitung sebagai kas di buku vs yang dilewati (aturan sama dengan Arus Kas). Ruang lingkup: pembayaran invoice saja. */
  paymentCash: {
    countedAmount: number;
    /** receivedAmount − countedAmount; 0 bila riwayat dan buku sepakat */
    difference: number;
    notCounted: { beforeOpening: number; noAccount: number; skippedReversal: number };
  };
  /** Sisa tagihan (Σ balanceAmount) invoice terbit pada periode/filter — tidak berubah oleh nota kredit. */
  outstandingAmount: number;
  /** B-13 (WP-05): sisa tagihan setelah Σ nota kredit terbit (himpunan sama dengan laporan Daftar Piutang). */
  outstandingAfterCreditNote: number;
  unpaidCount: number;
  partialCount: number;
  paidCount: number;
  overdueCount: number;
  /** Sisa tagihan (Σ balanceAmount) invoice jatuh tempo — tidak berubah oleh nota kredit. */
  overdueAmount: number;
  /** B-13 (WP-05): sisa tagihan invoice jatuh tempo setelah Σ nota kredit terbit. */
  overdueAmountAfterCreditNote: number;
  cancelledCount: number;
  draftCount: number;
  /** Invoice menunggu verifikasi Finance Manager */
  pendingCount: number;
  /**
   * Sebaran status yang SALING LEPAS (jumlah baris = jumlah seluruh invoice pada periode): Belum dibayar / Sebagian (belum jatuh tempo),
   * Lunas, Jatuh tempo, Menunggu verifikasi, Draft, Dibatalkan. `amount` = Σ NILAI invoice (bukan sisa tagihan).
   */
  statuses: { key: DerivedStatus; count: number; amount: number }[];
  /** Tren per bulan pada periode terpilih */
  trend: { month: string; invoiced: number; received: number; cashCounted: number }[];
}

const n = (v: unknown) => Number(v ?? 0);

export async function getDashboard(actor: Actor, raw: unknown = {}): Promise<DashboardData> {
  assertCan(actor, "dashboard:view");
  const f = parseInput(dashboardQuerySchema, raw);
  const tz = env().APP_TIMEZONE;
  const today = todayIso(tz);
  const ym = currentYearMonth(tz);
  const year = today.slice(0, 4);
  const from = f.from ?? `${year}-01-01`;
  const to = f.to ?? today;

  const base: Prisma.InvoiceWhereInput = {
    ...(f.customerId ? { customerId: f.customerId } : {}),
    ...(f.q ? { number: { contains: f.q, mode: "insensitive" } } : {}),
  };
  const inPeriod: Prisma.InvoiceWhereInput = { ...base, invoiceDate: { gte: isoToDate(from), lte: isoToDate(to) } };
  // Invoice yang sisa tagihannya habis oleh nota kredit (WP-05) tidak dihitung jatuh tempo.
  const notSettled = await notCreditSettled();
  const pendingFilter = f.paymentStatus === "OVERDUE"
    ? { balanceAmount: { gt: 0n }, dueDate: { lt: isoToDate(today) }, ...notSettled }
    : f.paymentStatus ? { paymentStatus: f.paymentStatus } : {};
  const statusFilter = f.status ? { status: f.status } : {};
  const filtered: Prisma.InvoiceWhereInput = { ...inPeriod, ...statusFilter, ...(f.paymentStatus ? { status: f.status ?? "ISSUED" } : {}), ...pendingFilter };
  const issued: Prisma.InvoiceWhereInput = { ...filtered, status: "ISSUED" };
  // Sebaran status pembayaran memakai himpunan invoice terbit pada periode/pelanggan terpilih, TANPA filter
  // status pembayaran — agar tile "Belum dibayar / Sebagian / Lunas / Jatuh tempo" selalu saling konsisten.
  const issuedBase: Prisma.InvoiceWhereInput = { ...inPeriod, status: "ISSUED" };

  // "Bulan/tahun berjalan" = dari awal bulan/tahun kalender SAMPAI HARI INI (batas awal DAN akhir), sama dengan periode bawaan dashboard yang berakhir hari ini:
  // invoice bertanggal masa depan (bulan/tahun depan, atau lebih akhir di bulan ini) baru masuk angka ini ketika tanggalnya tiba.
  const monthStart = isoToDate(`${ym}-01`);
  const yearStart = isoToDate(`${year}-01-01`);
  const todayDate = isoToDate(today);

  const customerSql = f.customerId ? Prisma.sql`AND i."customerId" = ${f.customerId}::uuid` : Prisma.empty;
  const qSql = f.q ? Prisma.sql`AND i."number" ILIKE ${"%" + f.q + "%"}` : Prisma.empty;

  const sumTotal = { _sum: { totalAmount: true }, _count: { _all: true } } as const;
  // Sebaran status = partisi: invoice lewat jatuh tempo yang sisa tagihannya habis oleh nota kredit (bukan "Jatuh tempo") tetap dihitung pada
  // Belum dibayar / Sebagian menurut status pembayarannya (sama dengan derivedStatus).
  const settledIds = "id" in notSettled ? (notSettled.id as { notIn: string[] }).notIn : [];
  const notYetDue: Prisma.InvoiceWhereInput = settledIds.length
    ? { OR: [{ dueDate: { gte: isoToDate(today) } }, { id: { in: settledIds } }] }
    : { dueDate: { gte: isoToDate(today) } };
  const [monthAgg, yearAgg, issuedAgg, unpaid, partial, paid, overdueAgg, cancelled, drafts, pending, pc, invTrend, unpaidOnly, partialOnly, paidAgg, cancelledAgg, draftAgg, pendingAgg] = await Promise.all([
    prisma.invoice.aggregate({ where: { ...base, status: "ISSUED", invoiceDate: { gte: monthStart, lte: todayDate } }, _sum: { totalAmount: true } }),
    prisma.invoice.aggregate({ where: { ...base, status: "ISSUED", invoiceDate: { gte: yearStart, lte: todayDate } }, _sum: { totalAmount: true } }),
    prisma.invoice.aggregate({ where: issued, _sum: { totalAmount: true, balanceAmount: true }, _count: { _all: true } }),
    prisma.invoice.count({ where: { ...issuedBase, paymentStatus: "UNPAID" } }),
    prisma.invoice.count({ where: { ...issuedBase, paymentStatus: "PARTIALLY_PAID" } }),
    prisma.invoice.count({ where: { ...issuedBase, paymentStatus: "PAID" } }),
    prisma.invoice.aggregate({ where: { ...issuedBase, balanceAmount: { gt: 0n }, dueDate: { lt: isoToDate(today) }, ...notSettled }, _sum: { balanceAmount: true, totalAmount: true }, _count: { _all: true } }),
    prisma.invoice.count({ where: { ...inPeriod, status: "CANCELLED" } }),
    prisma.invoice.count({ where: { ...inPeriod, status: "DRAFT" } }),
    prisma.invoice.count({ where: { ...inPeriod, status: "SUBMITTED" } }),
    // Pembayaran invoice pada periode: neto RIWAYAT vs yang DIHITUNG sebagai kas di buku (satu aturan dengan Arus Kas & Rekap Pembayaran; lihat payment-cash.ts).
    loadInvoicePaymentCash({ from, to, customerId: f.customerId, q: f.q }),
    prisma.$queryRaw<{ m: string; amount: bigint }[]>`
      SELECT to_char(i."invoiceDate", 'YYYY-MM') AS m, SUM(i."totalAmount") AS amount FROM invoices i
       WHERE i."status" = 'ISSUED' AND i."invoiceDate" BETWEEN ${isoToDate(from)} AND ${isoToDate(to)} ${customerSql} ${qSql}
       GROUP BY 1`,
    prisma.invoice.aggregate({ where: { ...issuedBase, paymentStatus: "UNPAID", ...notYetDue }, ...sumTotal }),
    prisma.invoice.aggregate({ where: { ...issuedBase, paymentStatus: "PARTIALLY_PAID", ...notYetDue }, ...sumTotal }),
    prisma.invoice.aggregate({ where: { ...issuedBase, paymentStatus: "PAID" }, ...sumTotal }),
    prisma.invoice.aggregate({ where: { ...inPeriod, status: "CANCELLED" }, ...sumTotal }),
    prisma.invoice.aggregate({ where: { ...inPeriod, status: "DRAFT" }, ...sumTotal }),
    prisma.invoice.aggregate({ where: { ...inPeriod, status: "SUBMITTED" }, ...sumTotal }),
  ]);
  // B-13: Σ nota kredit terbit untuk sisa setelah nota kredit (dua agregat, tanpa N+1).
  const [creditedOutstanding, creditedOverdue] = await Promise.all([
    creditedSum(prisma, issued),
    creditedSum(prisma, { ...issuedBase, balanceAmount: { gt: 0n }, dueDate: { lt: isoToDate(today) }, ...notSettled }),
  ]);

  // Deret bulan kontinu (bulan tanpa transaksi tetap tampil sebagai 0).
  const months: string[] = [];
  const [fy, fm] = from.split("-").map(Number) as [number, number];
  const [ty, tm] = to.split("-").map(Number) as [number, number];
  for (let y = fy, m = fm; y < ty || (y === ty && m <= tm); m === 12 ? (y++, (m = 1)) : m++) {
    months.push(`${y}-${String(m).padStart(2, "0")}`);
    if (months.length > 60) break;
  }
  const inv = new Map(invTrend.map((r) => [r.m, n(r.amount)]));
  const rec = new Map([...pc.byMonth].map(([m, v]) => [m, { history: v.history, counted: v.counted.amount }]));

  return {
    period: { from, to }, today,
    monthInvoiced: n(monthAgg._sum.totalAmount), yearInvoiced: n(yearAgg._sum.totalAmount),
    issuedCount: issuedAgg._count._all, invoicedAmount: n(issuedAgg._sum.totalAmount),
    receivedAmount: pc.total.history,
    paymentCash: {
      countedAmount: pc.total.counted.amount, difference: pc.total.difference,
      notCounted: { beforeOpening: pc.total.notCounted.BEFORE_OPENING.amount, noAccount: pc.total.notCounted.NO_ACCOUNT.amount, skippedReversal: pc.total.notCounted.SKIPPED_REVERSAL.amount },
    },
    outstandingAmount: n(issuedAgg._sum.balanceAmount), outstandingAfterCreditNote: n(issuedAgg._sum.balanceAmount) - creditedOutstanding,
    unpaidCount: unpaid, partialCount: partial, paidCount: paid,
    overdueCount: overdueAgg._count._all, overdueAmount: n(overdueAgg._sum.balanceAmount), overdueAmountAfterCreditNote: n(overdueAgg._sum.balanceAmount) - creditedOverdue,
    cancelledCount: cancelled, draftCount: drafts, pendingCount: pending,
    statuses: DERIVED_STATUS_ORDER.map((key) => {
      const a = { UNPAID: unpaidOnly, PARTIAL: partialOnly, PAID: paidAgg, OVERDUE: overdueAgg, PENDING: pendingAgg, DRAFT: draftAgg, CANCELLED: cancelledAgg }[key];
      return { key, count: a._count._all, amount: n(a._sum.totalAmount) };
    }),
    trend: months.map((m) => ({ month: m, invoiced: inv.get(m) ?? 0, received: rec.get(m)?.history ?? 0, cashCounted: rec.get(m)?.counted ?? 0 })),
  };
}
