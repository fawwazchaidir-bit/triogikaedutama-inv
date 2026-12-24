import "server-only";
import { z } from "zod";
import type { Prisma } from "@prisma/client";
import { prisma, transaction, type Tx } from "../db";
import { env } from "../env";
import { createHash } from "node:crypto";
import { AppError, Errors } from "../errors";
import { parseInput } from "../validate";
import { assertCan, type Actor } from "../actor";
import { writeAudit } from "../audit";
import { lockInvoice } from "./invoice-lock";
import { findSimilarReceipts, lockReceiptDup, type SimilarReceiptDto } from "./receipt-dup";
import { requireMoneyAccount } from "./cash-accounts";
import { assertClearingPaymentAllowed } from "./integration-clearing-accounts";
import { derivePaymentStatus } from "@/lib/finance/calculate";
import { vatForPayment } from "@/lib/accounting/tax";
import { isValidIsoDate } from "@/lib/finance/due-date";
import { formatRupiah } from "@/lib/finance/money";
import { refKey } from "@/lib/finance/reference";
import { todayIso } from "@/lib/format";
import { isoToDate, dateToIso } from "../json";
import { assertBooksOpen } from "./books-lock";
import { assertNotMatchedToBank } from "./bank-match-guard";
import { recordReversalDecisionTx } from "./reversal-review";
import { cancelRefundCreditNoteTx, createRefundCreditNoteTx } from "./credit-notes";
import { isoDate, optionalText, requiredText, rupiah, uuid } from "@/lib/validation/common";
import type { Paged, PaymentDto } from "@/lib/types";

/**
 * ═══════════ LEDGER PEMBAYARAN ═══════════
 *  • Setiap pembayaran = satu baris `payments` yang TIDAK PERNAH diubah/dihapus (dijaga trigger DB).
 *  • Koreksi = baris REVERSAL bernilai negatif yang menunjuk pembayaran asal (sekali saja).
 *  • Total dibayar (dilunasi) invoice = Σ (amount + withholdingAmount) semua baris (PAYMENT positif + REVERSAL negatif):
 *    `amount` = uang yang benar-benar masuk; `withholdingAmount` = PPh yang dipotong pelanggan (bukti potong) — melunasi invoice tanpa uang.
 *    `vatAmount` = bagian PPN dari nilai yang dilunasi, dibekukan saat dicatat (lihat `vatForPayment`).
 *    Kolom cache invoices.paidAmount/balanceAmount/paymentStatus diperbarui di transaksi yang SAMA,
 *    di bawah kunci baris invoice. `npm run db:reconcile` memverifikasi cache == ledger.
 *  • Pembayaran melebihi sisa tagihan DITOLAK (tidak ada mekanisme kelebihan bayar tanpa otorisasi khusus).
 *  • AKUN PENAMPUNG payment gateway (#108; R7-G3, keputusan CEO #145 (b)): `recordPayment` (pencatatan MANUAL) ke akun penampung hanya untuk invoice asal website (`externalSource` terisi) — `assertClearingPaymentAllowed`,
 *    sesudah `requireMoneyAccount`. R7-H1 (keputusan CEO #155, melengkapi #145): `refundPayment` yang dibayar KELUAR dari akun penampung juga hanya untuk invoice asal website (jalur "REFUND"; refund khusus PPh tanpa uang tidak dipagari).
 *    Tidak dipagari: pembayaran mesin integrasi (`insertPaymentRowTx` via `recordWebPayment`) dan pembalikan pembayaran/refund (memperbaiki yang sudah sah).
 */

/** SOP K-11 (8 Des 2026): pelanggan mentransfer melebihi sisa tagihan setelah nota kredit. */
const K11_SOP = "Bila pelanggan sudah mentransfer lebih: nota kredit keliru → minta Finance Manager membatalkannya lalu catat pembayarannya; nota kredit benar → kelebihan dikembalikan ke pelanggan.";

/**
 * PPN untuk pembayaran baru pada invoice ini (dipanggil di dalam transaksi, SETELAH lockInvoice).
 * Memakai total/PPN invoice dan Σ pembayaran sebelumnya; hasilnya dibekukan pada baris pembayaran.
 */
export async function vatForNewPayment(tx: Tx, invoiceId: string, settled: number): Promise<number> {
  const inv = await tx.invoice.findUniqueOrThrow({ where: { id: invoiceId }, select: { totalAmount: true, taxAmount: true } });
  if (Number(inv.taxAmount) <= 0) return 0;
  const agg = await tx.payment.aggregate({ where: { invoiceId }, _sum: { amount: true, withholdingAmount: true, vatAmount: true } });
  return vatForPayment({
    total: Number(inv.totalAmount), vat: Number(inv.taxAmount), settled,
    settledBefore: Number(agg._sum.amount ?? 0n) + Number(agg._sum.withholdingAmount ?? 0n), vatBefore: Number(agg._sum.vatAmount ?? 0n),
  });
}

/**
 * Sisa yang masih dapat dibayar setelah nota kredit (buku akrual WP-05): nota kredit terbit sudah mengurangi tagihan tetapi TIDAK mengubah cache
 * `balanceAmount` (= total − dibayar bersih). `payable = balance − Σ nota kredit terbit`. Satu agregat; dipakai pencatatan manual, jalur integrasi web,
 * dan DTO status — agar ketiganya tidak pernah berbeda pendapat tentang "sisa". Panggil SETELAH lockInvoice bila hasilnya dipakai menulis.
 */
export async function creditedAmountOf(db: Pick<Tx, "creditNote">, invoiceId: string): Promise<number> {
  return Number((await db.creditNote.aggregate({ where: { invoiceId, status: "ISSUED" }, _sum: { amount: true } }))._sum.amount ?? 0n);
}

export interface PayableAfterCredit { balance: number; credited: number; payable: number }

/**
 * Pemeriksaan "sisa setelah nota kredit" untuk pembayaran BARU senilai `settled` (uang + PPh dipotong), dipakai bersama oleh `recordPayment` (manual)
 * dan jalur integrasi web (`participant-payments.ts`):
 *  • invoice sudah lunas (sisa ledger ≤ 0) → 409 tanpa reason;
 *  • sisa ledger masih ada tetapi habis oleh nota kredit → 409 `SETTLED_BY_CREDIT_NOTE`;
 *  • `settled` melebihi sisa setelah nota kredit → 422 (field `amount`/`withholdingAmount`).
 * Pagar akhirnya trigger `payments_credit_notes` (saat COMMIT). Pesan manusia dipertahankan persis seperti sebelum diekstrak.
 * `inv` harus baris invoice yang SUDAH dikunci (lockInvoice) dan dibaca setelah kunci.
 */
export async function assertPayableAfterCredit(
  tx: Tx, inv: { id: string; balanceAmount: bigint }, settled: { amount: number; withholding?: number },
): Promise<PayableAfterCredit> {
  const balance = Number(inv.balanceAmount);
  if (balance <= 0) throw Errors.conflict("Invoice ini sudah lunas.");
  // Nota kredit terbit (buku akrual WP-05) sudah mengurangi tagihan: yang masih dapat dibayar = sisa tagihan − nota kredit. Pagar akhir: trigger payments_credit_notes.
  const credited = await creditedAmountOf(tx, inv.id);
  const payable = balance - credited;
  if (payable <= 0) throw Errors.conflict(`Sisa tagihan invoice ini sudah habis oleh nota kredit (${formatRupiah(credited, "PLAIN")}); tidak ada yang perlu dibayar. Sisa tagihan setelah nota kredit ${formatRupiah(0, "PLAIN")}. ${K11_SOP}`, { reason: "SETTLED_BY_CREDIT_NOTE" });
  const withholding = settled.withholding ?? 0;
  if (settled.amount + withholding > payable) {
    const lbl = credited > 0 ? "sisa tagihan setelah nota kredit" : "sisa tagihan";
    throw Errors.validation(`Nominal${withholding ? " + PPh dipotong" : ""} melebihi ${lbl} (${formatRupiah(payable, "PLAIN")}).${credited > 0 ? ` ${K11_SOP}` : ""}`, {
      [withholding ? "withholdingAmount" : "amount"]: `Maksimal ${formatRupiah(payable, "PLAIN")}${withholding ? " (uang + PPh dipotong)" : ""}`,
    });
  }
  return { balance, credited, payable };
}

/**
 * Langkah sisip baris pembayaran yang DIPAKAI BERSAMA pencatatan manual dan integrasi web: PPN pembayaran dibekukan (`vatForNewPayment`), baris `payments`
 * dibuat, lalu cache invoice dihitung ulang dari ledger. Pemanggil sudah memegang kunci invoice dan memeriksa semua syarat (buku, sisa, akun, duplikat).
 * `data` = kolom khas pemanggil (tanggal, nominal, metode, akun, pencatat, kunci eksternal, ...); `settled` = uang + PPh dipotong (dasar PPN).
 */
export async function insertPaymentRowTx(
  tx: Tx, a: { invoiceId: string; settled: number; data: Omit<Prisma.PaymentUncheckedCreateInput, "invoiceId" | "entryType" | "vatAmount"> },
): Promise<{ payment: Prisma.PaymentGetPayload<Record<string, never>>; vatAmount: number; after: Awaited<ReturnType<typeof applyLedger>> }> {
  const vatAmount = await vatForNewPayment(tx, a.invoiceId, a.settled);
  const payment = await tx.payment.create({ data: { ...a.data, invoiceId: a.invoiceId, entryType: "PAYMENT", vatAmount: BigInt(vatAmount) } });
  const after = await applyLedger(tx, a.invoiceId);
  return { payment, vatAmount, after };
}

/** Hitung ulang cache invoice dari ledger. Panggil di dalam transaksi, SETELAH lockInvoice. */
export async function applyLedger(tx: Tx, invoiceId: string): Promise<{ paid: number; balance: number; status: "UNPAID" | "PARTIALLY_PAID" | "PAID" }> {
  const agg = await tx.payment.aggregate({ where: { invoiceId }, _sum: { amount: true, withholdingAmount: true } });
  const inv = await tx.invoice.findUniqueOrThrow({ where: { id: invoiceId }, select: { totalAmount: true } });
  const paid = Number(agg._sum.amount ?? 0n) + Number(agg._sum.withholdingAmount ?? 0n);
  const total = Number(inv.totalAmount);
  const status = derivePaymentStatus(total, paid);
  await tx.invoice.update({
    where: { id: invoiceId },
    data: { paidAmount: BigInt(paid), balanceAmount: BigInt(total - paid), paymentStatus: status },
  });
  return { paid, balance: total - paid, status };
}

type PaymentRow = Prisma.PaymentGetPayload<{
  include: { invoice: { select: { number: true; customerNameSnapshot: true } }; recordedBy: { select: { name: true } }; reversal: { select: { id: true } }; cashAccount: { select: { name: true; openingDate: true } }; refunds: { select: { amount: true; withholdingAmount: true } } };
}>;

const paymentInclude = {
  invoice: { select: { number: true, customerNameSnapshot: true } },
  recordedBy: { select: { name: true } },
  reversal: { select: { id: true } },
  cashAccount: { select: { name: true, openingDate: true } },
  refunds: { select: { amount: true, withholdingAmount: true } },
} satisfies Prisma.PaymentInclude;

export const toPaymentDto = (p: PaymentRow): PaymentDto => ({
  id: p.id, invoiceId: p.invoiceId, invoiceNumber: p.invoice.number, customerName: p.invoice.customerNameSnapshot,
  entryType: p.entryType, paymentDate: dateToIso(p.paymentDate), amount: Number(p.amount), method: p.method,
  withholdingAmount: Number(p.withholdingAmount), withholdingRef: p.withholdingRef, vatAmount: Number(p.vatAmount),
  reference: p.reference, note: p.note, reason: p.reason, isDownPayment: p.isDownPayment, proofFileId: p.proofFileId,
  recordedByName: p.recordedBy.name, createdAt: p.createdAt.toISOString(),
  reversedByPaymentId: p.reversal?.id ?? null, reversesPaymentId: p.reversesPaymentId,
  refundsPaymentId: p.refundsPaymentId, refundedAmount: 0 - p.refunds.reduce((a, r) => a + Number(r.amount), 0), refundedWithholding: 0 - p.refunds.reduce((a, r) => a + Number(r.withholdingAmount), 0), // "0 −" menghindari -0
  cashAccountId: p.cashAccountId, cashAccountName: p.cashAccount?.name ?? null,
  // Berakun & bertanggal SEBELUM saldo awal akunnya: buku melewatinya (diperlakukan sebagai bagian saldo awal; belum tentu terbukti). Dipakai dialog pembalikan: wajib dinyatakan salah catat atau gunakan Refund.
  beforeOpening: p.cashAccount ? dateToIso(p.paymentDate) < dateToIso(p.cashAccount.openingDate) : false,
  accountOpeningDate: p.cashAccount ? dateToIso(p.cashAccount.openingDate) : null,
});

export const paymentInputSchema = z.object({
  invoiceId: uuid,
  paymentDate: isoDate.refine(isValidIsoDate, "Tanggal pembayaran tidak valid"),
  /** Uang yang benar-benar diterima (neto setelah PPh yang dipotong pelanggan). */
  amount: rupiah("Nominal pembayaran").min(1, "Nominal pembayaran harus lebih dari 0"),
  /** PPh yang dipotong pelanggan (mis. PPh 23) sesuai bukti potong; ikut melunasi invoice tetapi bukan uang masuk. */
  withholdingAmount: z.preprocess((v) => (v === "" || v === undefined || v === null ? 0 : v), rupiah("PPh dipotong pelanggan")),
  withholdingRef: optionalText(60, "Nomor bukti potong"),
  method: requiredText(2, 40, "Metode pembayaran"),
  reference: optionalText(120, "Referensi transfer"),
  note: optionalText(500, "Catatan"),
  proofFileId: z.preprocess((v) => (v === "" ? null : v ?? null), uuid.nullable()),
  /** Akun kas/bank penerima — WAJIB dipilih/dikonfirmasi (akun default hanya saran di layar, tidak diterapkan diam-diam oleh server). */
  cashAccountId: z.preprocess((v) => (v === "" ? null : v ?? null), uuid.nullable()),
  /** Konfirmasi bahwa saldo awal akun belum memuat transaksi pada tanggal saldo awal itu (hanya diperlukan bila tanggal pembayaran = tanggal saldo awal akun). */
  confirmOpeningDate: z.boolean().optional().default(false),
  /** ID permintaan (UUID) dari klien: pengiriman ulang yang SAMA tidak mencatat dua kali (lihat `recordPayment`). */
  requestKey: z.preprocess((v) => (v === "" || v === null ? undefined : v), uuid.optional()),
  /** Pengguna memastikan ini pembayaran TERPISAH walau ada pembayaran serupa; wajib disertai alasan. */
  confirmDuplicate: z.boolean().optional().default(false),
  duplicateReason: optionalText(300, "Alasan pencatatan terpisah"),
});

/** Ringkasan pembayaran serupa yang ditampilkan pada peringatan. */
export interface SimilarPaymentDto { id: string; invoiceId: string; amount: number; method: string; paymentDate: string; reference: string | null; recordedByName: string; createdAt: string; isDownPayment: boolean }

const norm = (s: string | null | undefined) => (s ?? "").trim().replace(/\s+/g, " ").toLowerCase();

/** Sidik jari isi permintaan (tanpa ID dan tanpa konfirmasi) untuk mendeteksi ID sama dengan isi berbeda. */
function requestHash(i: z.infer<typeof paymentInputSchema>): string {
  const canon = JSON.stringify([i.invoiceId, i.paymentDate, i.amount, i.withholdingAmount, i.withholdingRef ?? null, norm(i.method), i.reference ?? null, i.note ?? null, i.proofFileId ?? null, i.cashAccountId ?? null]);
  return createHash("sha256").update(canon).digest("hex");
}

/**
 * Pembayaran AKTIF (belum dibalik) pada invoice yang sama dengan nominal, PPh, dan metode sama, dan:
 *  • nomor referensi sama (tidak kosong) — transfer yang sama; ATAU
 *  • tanggal sama dan salah satu referensi kosong — kemungkinan input ganda.
 * Pembayaran yang sudah dibalik TIDAK dihitung (pembayaran pengganti sah).
 */
async function findSimilarPayment(tx: Tx, invoiceId: string, i: z.infer<typeof paymentInputSchema>): Promise<SimilarPaymentDto | null> {
  // Semua pembayaran aktif pada invoice ini dengan nominal, PPh, dan metode sama dibaca (tanpa batas jumlah), lalu dibandingkan di aplikasi.
  const rows = await tx.payment.findMany({
    where: { invoiceId, entryType: "PAYMENT", amount: BigInt(i.amount), withholdingAmount: BigInt(i.withholdingAmount), reversal: { is: null } },
    include: { recordedBy: { select: { name: true } } }, orderBy: { createdAt: "desc" },
  });
  const refNew = refKey(i.reference);
  const sameMethod = rows.filter((r) => norm(r.method) === norm(i.method));
  // Kecocokan referensi (kuat) didahulukan daripada kecocokan tanggal dengan referensi kosong (lemah).
  // DP yang sudah dibukukan saat invoice terbit sama "keras"nya dengan pembayaran lain: nominal (uang + PPh) yang sama dengan DP aktif ditahan walau tanggal,
  // referensi, atau metodenya berbeda (kesalahan paling umum: DP dicatat dua kali — di draft lalu manual). Cicilan sah bernominal sama tetap boleh dengan alasan.
  const hit = (refNew ? sameMethod.find((r) => refKey(r.reference) === refNew) : undefined)
    ?? sameMethod.find((r) => (!refNew || !refKey(r.reference)) && dateToIso(r.paymentDate) === i.paymentDate)
    ?? rows.find((r) => r.isDownPayment);
  return hit ? {
    id: hit.id, invoiceId: hit.invoiceId, amount: Number(hit.amount), method: hit.method, paymentDate: dateToIso(hit.paymentDate), reference: hit.reference,
    recordedByName: hit.recordedBy.name, createdAt: hit.createdAt.toISOString(), isDownPayment: hit.isDownPayment,
  } : null;
}

/** Cari pembayaran milik pengguna ini menurut ID permintaannya (untuk pemulihan setelah koneksi terputus / halaman dimuat ulang). */
export async function getPaymentByRequestKey(actor: Actor, key: string): Promise<PaymentDto | null> {
  assertCan(actor, "payment:view");
  const k = parseInput(z.object({ key: uuid }), { key }).key;
  const p = await prisma.payment.findFirst({ where: { requestKey: k, recordedById: actor.userId }, include: paymentInclude });
  return p ? toPaymentDto(p) : null;
}

/**
 * Catat pembayaran. ANTI-GANDA (berlapis, semuanya di server, di dalam transaksi yang mengunci invoice):
 *  1. ID permintaan (`requestKey`): ID sama + isi sama → mengembalikan pembayaran yang SUDAH tercatat (`replayed: true`) tanpa
 *     menambah pembayaran/saldo/kas. Diperiksa SEBELUM pengecekan "sudah lunas"/"buku ditutup", agar pengiriman ulang pembayaran
 *     terakhir yang melunasi invoice tetap menemukan pembayaran aslinya. ID sama + isi berbeda → ditolak (409).
 *  2. Pembayaran serupa (ID berbeda — dua tab/perangkat/pengguna): 409 DUPLICATE_SUSPECTED beserta ringkasan pembayaran sebelumnya;
 *     dapat dilanjutkan dengan `confirmDuplicate` + alasan (tercatat di baris pembayaran dan audit log).
 *  `requireKey`: jalur UI/API manual mewajibkan ID; pemanggil internal/tes boleh tanpa ID.
 */
export async function recordPayment(actor: Actor, raw: unknown, opts: { requireKey?: boolean } = {}): Promise<PaymentDto> {
  assertCan(actor, "payment:record");
  const input = parseInput(paymentInputSchema, raw);
  if (opts.requireKey && !input.requestKey) throw Errors.validation("ID permintaan wajib disertakan.", { requestKey: "Muat ulang halaman lalu coba lagi" });
  const today = todayIso(env().APP_TIMEZONE);
  if (input.paymentDate > today) throw Errors.validation("Tanggal pembayaran tidak boleh di masa depan.", { paymentDate: "Tidak boleh di masa depan" });

  return transaction(async (tx) => {
    await lockInvoice(tx, input.invoiceId);
    const hash = requestHash(input);
    if (input.requestKey) {
      const prev = await tx.payment.findUnique({ where: { requestKey: input.requestKey }, include: paymentInclude });
      if (prev) {
        if (prev.recordedById !== actor.userId || prev.invoiceId !== input.invoiceId || prev.requestHash !== hash) {
          throw Errors.conflict("ID permintaan ini sudah dipakai untuk pembayaran lain (nominal, invoice, atau isi berbeda). Periksa daftar pembayaran invoice sebelum mengirim ulang.", { reason: "REQUEST_KEY_MISMATCH" });
        }
        return { ...toPaymentDto(prev), replayed: true }; // sudah tercatat: tanpa efek baru
      }
    }
    await assertBooksOpen(tx, input.paymentDate, "pembayaran", "paymentDate");
    const inv = await tx.invoice.findUniqueOrThrow({ where: { id: input.invoiceId } });
    if (inv.status !== "ISSUED") {
      throw Errors.conflict(inv.status === "DRAFT" || inv.status === "SUBMITTED" ? "Pembayaran hanya dapat dicatat pada invoice yang sudah diterbitkan." : "Invoice sudah dibatalkan; pembayaran tidak dapat dicatat.");
    }
    const { balance } = await assertPayableAfterCredit(tx, inv, { amount: input.amount, withholding: input.withholdingAmount });
    const settled = input.amount + input.withholdingAmount;
    if (input.withholdingAmount > 0) {
      // Pemotongan tidak mungkin melebihi nilai jasa sebelum PPN (total − PPN). Tarif TIDAK diasumsikan; ketepatan nilai mengikuti bukti potong.
      const cap = Number(inv.totalAmount) - Number(inv.taxAmount);
      const priorWh = Number((await tx.payment.aggregate({ where: { invoiceId: inv.id }, _sum: { withholdingAmount: true } }))._sum.withholdingAmount ?? 0n);
      if (priorWh + input.withholdingAmount > cap) {
        throw Errors.validation(`Total PPh dipotong pada invoice ini tidak boleh melebihi nilai sebelum PPN (${formatRupiah(cap, "PLAIN")}).`, { withholdingAmount: "Melebihi nilai invoice sebelum PPN" });
      }
    } else if (input.withholdingRef) {
      throw Errors.validation("Nomor bukti potong hanya diisi bila ada PPh yang dipotong.", { withholdingRef: "Isi PPh dipotong lebih dulu" });
    }
    if (input.proofFileId) {
      const f = await tx.storedFile.findUnique({ where: { id: input.proofFileId }, select: { kind: true } });
      if (f?.kind !== "PAYMENT_PROOF") throw Errors.validation("Bukti pembayaran tidak valid.", { proofFileId: "File tidak valid" });
    }
    // Pintu lain: penerimaan lain (entri kas masuk) bernominal sama pada akun yang sama ±7 hari. Kunci (akun, nominal) yang SAMA dengan pencatatan penerimaan lain & DP
    // (receipt-dup.ts) diambil lebih dulu, sehingga dua pengguna hampir bersamaan tidak lolos tanpa peringatan.
    let similarReceipt: SimilarReceiptDto | null = null;
    if (input.cashAccountId) {
      await lockReceiptDup(tx, input.cashAccountId, input.amount);
      similarReceipt = (await findSimilarReceipts(tx, { accountId: input.cashAccountId, date: input.paymentDate, cash: input.amount, entries: true, payments: false }))[0] ?? null;
    }
    const similar = await findSimilarPayment(tx, inv.id, input);
    if (similar && !input.confirmDuplicate) {
      throw new AppError("DUPLICATE_SUSPECTED", `Pembayaran serupa sudah tercatat (${formatRupiah(similar.amount, "PLAIN")} via ${similar.method} pada ${similar.paymentDate}, oleh ${similar.recordedByName}). Periksa apakah ini transaksi yang sama.`, undefined, { similar });
    }
    if (similarReceipt && !input.confirmDuplicate) {
      throw new AppError("DUPLICATE_SUSPECTED", `Penerimaan lain ${formatRupiah(similarReceipt.amount, "PLAIN")} pada ${similarReceipt.date} (${similarReceipt.label}, oleh ${similarReceipt.recordedByName}${similarReceipt.status === "PENDING" ? ", menunggu persetujuan" : ""}) sudah tercatat di akun yang sama. Bila ini uang yang sama, jangan dicatat dua kali.`, undefined, { reason: "SIMILAR_CASH_ENTRY", similarReceipt });
    }
    const anySimilar = !!similar || !!similarReceipt;
    if (anySimilar && (input.duplicateReason ?? "").trim().length < 5) {
      throw Errors.validation("Alasan pencatatan terpisah wajib diisi (minimal 5 karakter).", { duplicateReason: "Wajib diisi, minimal 5 karakter" });
    }
    const overrideReason = anySimilar ? input.duplicateReason!.trim() : null;
    // R7-G3 (keputusan CEO #145 (b)): pada akun PENAMPUNG payment gateway (#108) pembayaran MANUAL hanya untuk invoice asal website (`externalSource` terisi) — pelunasan yang belum otomatis (#143). Invoice
    // lokal ditolak 422 (kolom cashAccountId). URUTAN KUNCI: pagar (baris kedua di bawah) SESUDAH `requireMoneyAccount` (mengunci akun FOR SHARE; penetapan memegang baris itu FOR UPDATE) agar penanda dibaca
    // setelah penetapan yang sedang berjalan selesai (READ COMMITTED) — jangan dipindah ke atas kunci. Pagar ini sengaja di sini, BUKAN di `requireMoneyAccount` (dipakai bersama jalur mesin `recordWebPayment` dan refund yang tidak dipagari).
    const cashAccountId = (await requireMoneyAccount(tx, input.cashAccountId, input.paymentDate, { noun: "penerimaan pembayaran", confirmOpeningDate: input.confirmOpeningDate })).id;
    await assertClearingPaymentAllowed(tx, { cashAccountId, invoice: { id: inv.id, number: inv.number, externalSource: inv.externalSource }, channel: "PAYMENT" });
    const row = await insertPaymentRowTx(tx, {
      invoiceId: inv.id, settled,
      data: {
        requestKey: input.requestKey ?? null, requestHash: input.requestKey ? hash : null, duplicateOverrideReason: overrideReason,
        paymentDate: isoToDate(input.paymentDate), amount: BigInt(input.amount),
        withholdingAmount: BigInt(input.withholdingAmount), withholdingRef: input.withholdingAmount > 0 ? input.withholdingRef : null,
        method: input.method, reference: input.reference, note: input.note, proofFileId: input.proofFileId, cashAccountId, recordedById: actor.userId,
      },
    });
    const { vatAmount, after } = row;
    const p = await tx.payment.findUniqueOrThrow({ where: { id: row.payment.id }, include: paymentInclude });
    await writeAudit(tx, actor, {
      action: "payment.record", entityType: "Invoice", entityId: inv.id,
      summary: `Pembayaran ${formatRupiah(input.amount, "PLAIN")} dicatat pada invoice ${inv.number}`,
      before: { paid: Number(inv.paidAmount), balance },
      after: { paymentId: p.id, requestKey: input.requestKey ?? null, ...(anySimilar ? { duplicateOverride: { ...(similar ? { ofPaymentId: similar.id } : {}), ...(similarReceipt ? { ofCashEntryId: similarReceipt.id } : {}), reason: overrideReason } } : {}), amount: input.amount, withholding: input.withholdingAmount, vat: vatAmount, method: input.method, reference: input.reference, cashAccountId, paid: after.paid, balance: after.balance, paymentStatus: after.status },
    });
    return toPaymentDto(p);
  });
}

export const reversalSchema = z.object({
  reason: z.string().trim().min(5, "Alasan pembalikan wajib diisi (minimal 5 karakter)").max(300),
  /**
   * Hanya bila pembayaran ASLI bertanggal sebelum saldo awal akunnya (buku melewatinya): pembalikan hanya sah sebagai SALAH CATAT (uang tidak pernah bergerak
   * pada akun ini) dan harus dinyatakan eksplisit. Uang yang memang masuk lalu dikembalikan → gunakan Refund (uang keluar nyata), bukan pembalikan.
   */
  preOpeningKind: z.enum(["RECORDING_ERROR"]).optional(),
});

/** Koreksi pembayaran = tambah baris pembalikan. Histori asli tetap utuh. */
export async function reversePayment(actor: Actor, paymentId: string, raw: unknown): Promise<PaymentDto> {
  assertCan(actor, "payment:reverse");
  const { reason, preOpeningKind } = parseInput(reversalSchema, raw);
  const today = todayIso(env().APP_TIMEZONE);

  return transaction(async (tx) => {
    const orig = await tx.payment.findUnique({ where: { id: paymentId }, include: { reversal: { select: { id: true } } } });
    if (!orig) throw Errors.notFound("Pembayaran");
    await lockInvoice(tx, orig.invoiceId);
    if (orig.entryType === "REFUND") return reverseRefundTx(tx, actor, orig, reason, today); // refund yang salah catat dibalik lewat jalur yang sama
    if (orig.entryType !== "PAYMENT") throw Errors.conflict("Hanya pembayaran atau refund yang dapat dibalikkan.");
    // Baca ulang setelah kunci: transaksi lain mungkin baru saja membalikkannya.
    if (await tx.payment.findUnique({ where: { reversesPaymentId: paymentId }, select: { id: true } })) {
      throw Errors.conflict("Pembayaran ini sudah pernah dibalikkan.");
    }
    // Refund yang MASIH BERLAKU (belum dibalik) menghalangi; bila semuanya sudah dibalik (neto 0) pembayaran boleh dibalik.
    if (await tx.payment.findFirst({ where: { refundsPaymentId: paymentId, entryType: "REFUND", reversal: { is: null } }, select: { id: true } })) {
      throw Errors.conflict("Pembayaran ini sudah di-refund (sebagian/seluruhnya) sehingga tidak dapat dibalikkan. Batalkan refund yang salah catat lebih dulu, atau refund sisanya.", { reason: "PAYMENT_ALREADY_REFUNDED" });
    }
    await assertNotMatchedToBank(tx, { type: "PAYMENT", id: paymentId });
    const inv = await tx.invoice.findUniqueOrThrow({ where: { id: orig.invoiceId } });
    if (inv.status !== "ISSUED") throw Errors.conflict("Invoice tidak dalam status terbit.");

    // Pembayaran ASLI sebelum saldo awal akunnya dilewati buku; pembaliknya (bertanggal hari ini) akan dihitung → uang "keluar" tanpa pasangan. Karena itu Finance
    // harus menyatakan sifatnya SAAT membalik: salah catat (ikut dilewati bersama aslinya) — atau, bila uang memang sudah masuk lalu dikembalikan, gunakan Refund.
    const acct = orig.cashAccountId ? await tx.cashAccount.findUnique({ where: { id: orig.cashAccountId }, select: { name: true, openingDate: true } }) : null;
    const origIsPreOpening = !!acct && dateToIso(orig.paymentDate) < dateToIso(acct.openingDate) && today >= dateToIso(acct.openingDate);
    if (origIsPreOpening && preOpeningKind !== "RECORDING_ERROR") {
      throw Errors.conflict(
        `Pembayaran ini bertanggal ${dateToIso(orig.paymentDate)}, sebelum saldo awal akun ${acct!.name} (${dateToIso(acct!.openingDate)}): buku tidak pernah menghitungnya (diperlakukan sebagai bagian saldo awal; belum tentu terbukti). `
        + "Membaliknya tanpa keterangan membuat uang tercatat keluar tanpa pasangan dan saldo akun kurang. Pilih: (1) SALAH CATAT — uang tidak pernah bergerak pada akun ini (mis. salah tanggal); pembalik ikut dilewati bersama aslinya; "
        + "atau (2) uang memang sudah masuk lalu dikembalikan ke pelanggan → jangan dibalik, gunakan Refund (uang keluar nyata) dengan akun dan tanggal sebenarnya.",
        { reason: "PRE_OPENING_REVERSAL_KIND_REQUIRED", originalDate: dateToIso(orig.paymentDate), openingDate: dateToIso(acct!.openingDate), accountName: acct!.name },
      );
    }

    const p = await tx.payment.create({
      data: {
        invoiceId: orig.invoiceId, entryType: "REVERSAL", reversesPaymentId: orig.id, paymentDate: isoToDate(today),
        amount: -orig.amount, withholdingAmount: -orig.withholdingAmount, withholdingRef: orig.withholdingRef, vatAmount: -orig.vatAmount,
        method: orig.method, reference: orig.reference, reason, cashAccountId: orig.cashAccountId, recordedById: actor.userId,
      },
      include: paymentInclude,
    });
    if (origIsPreOpening) await recordReversalDecisionTx(tx, actor, p.id, "RECORDING_ERROR", reason, { onCreate: true }); // keputusan tercatat satu transaksi dengan pembalikannya
    const after = await applyLedger(tx, orig.invoiceId);
    await writeAudit(tx, actor, {
      action: "payment.reverse", entityType: "Invoice", entityId: orig.invoiceId,
      summary: `Pembayaran ${formatRupiah(Number(orig.amount), "PLAIN")} pada invoice ${inv.number} dibalikkan`,
      before: { paymentId: orig.id, amount: Number(orig.amount), paid: Number(inv.paidAmount), balance: Number(inv.balanceAmount), paymentStatus: inv.paymentStatus },
      after: { reversalId: p.id, paid: after.paid, balance: after.balance, paymentStatus: after.status },
      reason,
    });
    return toPaymentDto(p);
  });
}

/**
 * PEMBALIKAN REFUND yang salah catat (uang tidak jadi dikembalikan, atau nominal/akun/PPh salah): baris ledger REFUND_REVERSAL = cermin PERSIS refund itu
 * (uang kembali masuk, PPh dan PPN dipulihkan), bertanggal HARI INI, tepat satu kali. Menunjuk refund yang dibalik DAN pembayaran asalnya sehingga refund neto
 * pembayaran itu turun dan pembayaran dapat di-refund lagi dengan nilai yang benar. Bukan untuk membatalkan pengembalian yang SUDAH terjadi di bank.
 * Ditolak bila: sudah dibalik; invoice sudah dibatalkan; refund sudah dicocokkan dengan mutasi bank (lepaskan dulu); atau total dibayar akan melebihi tagihan
 * (mis. pelanggan sudah membayar ulang setelah refund).
 */
async function reverseRefundTx(tx: Tx, actor: Actor, orig: Prisma.PaymentGetPayload<object>, reason: string, today: string): Promise<PaymentDto> {
  if (await tx.payment.findUnique({ where: { reversesPaymentId: orig.id }, select: { id: true } })) {
    throw Errors.conflict("Refund ini sudah pernah dibalikkan.", { reason: "REFUND_ALREADY_REVERSED" });
  }
  const inv = await tx.invoice.findUniqueOrThrow({ where: { id: orig.invoiceId } });
  if (inv.status !== "ISSUED") {
    throw Errors.conflict(`Invoice ${inv.number ?? ""} sudah dibatalkan; refund-nya tidak dapat dibalikkan. Bila program ternyata berlanjut, terbitkan invoice baru (draft pengganti).`.replace("  ", " "), { reason: "REFUND_INVOICE_NOT_ISSUED" });
  }
  await assertNotMatchedToBank(tx, { type: "PAYMENT", id: orig.id }, { refund: true });
  await assertBooksOpen(tx, today, "pembalikan refund", "paymentDate");
  const restored = -(Number(orig.amount) + Number(orig.withholdingAmount)); // nilai yang kembali melunasi invoice (positif)
  const paidAfter = Number(inv.paidAmount) + restored;
  if (paidAfter > Number(inv.totalAmount)) {
    throw Errors.conflict(`Refund ini tidak dapat dibalikkan: total dibayar akan menjadi ${formatRupiah(paidAfter, "PLAIN")}, melebihi tagihan ${formatRupiah(Number(inv.totalAmount), "PLAIN")}, karena sudah ada pembayaran lain setelah refund. Balikkan pembayaran yang berlebih lebih dulu.`, { reason: "REFUND_REVERSAL_OVERPAID", paidAfter, total: Number(inv.totalAmount) });
  }
  // Buku akrual (WP-05): nota kredit terbit LAIN (bukan nota kredit refund ini, yang ikut batal) sudah mengurangi tagihan → dibayar + nota kredit ≤ total.
  const creditedOther = Number((await tx.creditNote.aggregate({
    where: { invoiceId: orig.invoiceId, status: "ISSUED", OR: [{ refundPaymentId: null }, { refundPaymentId: { not: orig.id } }] }, _sum: { amount: true },
  }))._sum.amount ?? 0n);
  if (creditedOther > 0 && paidAfter + creditedOther > Number(inv.totalAmount)) {
    // P0-7 (C-06/K-11): sebutkan nota kredit yang menghalangi (nomor) dan sisa ruang nota kredit setelah pembalikan.
    const blocking = await tx.creditNote.findMany({
      where: { invoiceId: orig.invoiceId, status: "ISSUED", OR: [{ refundPaymentId: null }, { refundPaymentId: { not: orig.id } }] },
      orderBy: [{ creditNoteDate: "asc" }, { number: "asc" }], select: { number: true, amount: true },
    });
    const room = Math.max(0, Number(inv.totalAmount) - paidAfter);
    const list = blocking.map((n) => `${n.number ?? "—"} (${formatRupiah(Number(n.amount), "PLAIN")})`).join(", ");
    throw Errors.conflict(`Refund ini tidak dapat dibalikkan: dibayar ${formatRupiah(paidAfter, "PLAIN")} + nota kredit ${formatRupiah(creditedOther, "PLAIN")} akan melebihi tagihan ${formatRupiah(Number(inv.totalAmount), "PLAIN")}. Nota kredit yang menghalangi: ${list}; sisa ruang nota kredit setelah pembalikan ${formatRupiah(room, "PLAIN")}. Batalkan nota kredit yang berlebih lebih dulu (Finance Manager).`, { reason: "REFUND_REVERSAL_OVER_CREDIT", paidAfter, credited: creditedOther, total: Number(inv.totalAmount), blocking: blocking.map((n) => n.number), room });
  }
  const p = await tx.payment.create({
    data: {
      invoiceId: orig.invoiceId, entryType: "REFUND_REVERSAL", reversesPaymentId: orig.id, refundsPaymentId: orig.refundsPaymentId, paymentDate: isoToDate(today),
      amount: -orig.amount, withholdingAmount: -orig.withholdingAmount, vatAmount: -orig.vatAmount,
      method: orig.method, reference: orig.reference, reason, cashAccountId: orig.cashAccountId, recordedById: actor.userId,
    },
    include: paymentInclude,
  });
  // Buku akrual (WP-05): nota kredit refund ini batal bersama pembalikannya (jurnal balik bertanggal pembalikan). Dijaga constraint trigger payments_credit_notes.
  const creditNoteNumber = await cancelRefundCreditNoteTx(tx, actor, orig.id, { id: p.id, paymentDate: p.paymentDate }, reason);
  const after = await applyLedger(tx, orig.invoiceId);
  await writeAudit(tx, actor, {
    action: "payment.refund_reverse", entityType: "Invoice", entityId: orig.invoiceId,
    summary: `Refund ${formatRupiah(-Number(orig.amount), "PLAIN")}${Number(orig.withholdingAmount) !== 0 ? ` (+ PPh ${formatRupiah(-Number(orig.withholdingAmount), "PLAIN")})` : ""} pada invoice ${inv.number} dibalikkan (salah catat)`,
    before: { refundId: orig.id, paymentId: orig.refundsPaymentId, paid: Number(inv.paidAmount), balance: Number(inv.balanceAmount), paymentStatus: inv.paymentStatus },
    after: { reversalId: p.id, paid: after.paid, balance: after.balance, paymentStatus: after.status, ...(creditNoteNumber ? { creditNoteCancelled: creditNoteNumber } : {}) },
    reason,
  });
  return { ...toPaymentDto(p), creditNoteNumber };
}

// ───────────────────────────── Refund ─────────────────────────────

const zeroIfEmpty = (v: unknown) => (v === "" || v === undefined || v === null ? 0 : v);
export const refundSchema = z.object({
  /** Uang yang dikembalikan kepada pelanggan (keluar dari kas/bank). Boleh 0 bila hanya membatalkan PPh dipotong (bukti potong dibatalkan, tanpa uang keluar). */
  amount: z.preprocess(zeroIfEmpty, rupiah("Nominal refund")),
  /** PPh dipotong pelanggan yang IKUT dibatalkan (mis. refund penuh saat program batal, atau bukti potong dibatalkan). Bukan uang keluar. */
  withholdingAmount: z.preprocess(zeroIfEmpty, rupiah("PPh dipotong yang dibatalkan")),
  refundDate: isoDate.refine(isValidIsoDate, "Tanggal refund tidak valid"),
  method: requiredText(2, 40, "Metode refund"),
  /** Akun kas/bank yang membayar refund; kosong = akun penerima pembayaran asal. */
  cashAccountId: z.preprocess((v) => (v === "" ? null : v ?? null), uuid.nullable()),
  /** Konfirmasi bahwa saldo awal akun belum memuat transaksi pada tanggal saldo awal itu (hanya bila tanggal refund = tanggal saldo awal akun). */
  confirmOpeningDate: z.boolean().optional().default(false),
  reference: optionalText(120, "Referensi refund"),
  note: optionalText(500, "Catatan"),
  reason: z.string().trim().min(5, "Alasan refund wajib diisi (minimal 5 karakter)").max(300),
  proofFileId: z.preprocess((v) => (v === "" ? null : v ?? null), uuid.nullable()),
  requestKey: z.preprocess((v) => (v === "" || v === null ? undefined : v), uuid.optional()),
  confirmDuplicate: z.boolean().optional().default(false),
  duplicateReason: optionalText(300, "Alasan refund terpisah"),
  /** Batalkan invoice dalam langkah yang sama (program batal). Hanya berhasil bila refund ini membuat total dibayar menjadi nol. */
  cancelInvoice: z.object({ reason: z.string().trim().min(5, "Alasan pembatalan wajib diisi (minimal 5 karakter)").max(300), createReplacement: z.boolean().optional().default(false) }).optional(),
}).refine((v) => v.amount + v.withholdingAmount > 0, { message: "Isi uang yang dikembalikan atau PPh dipotong yang dibatalkan", path: ["amount"] });
export interface SimilarRefundDto { id: string; refundDate: string; amount: number; withholdingAmount: number; method: string; reference: string | null; recordedByName: string; createdAt: string }
const refundHash = (paymentId: string, i: z.infer<typeof refundSchema>) =>
  createHash("sha256").update(JSON.stringify([paymentId, i.refundDate, i.amount, i.withholdingAmount, norm(i.method), i.cashAccountId ?? null, norm(i.reference), norm(i.reason), i.proofFileId ?? null, i.cancelInvoice ? norm(i.cancelInvoice.reason) : null, i.cancelInvoice?.createReplacement ?? null])).digest("hex");

/**
 * REFUND: uang dikembalikan kepada pelanggan. Satu baris ledger pembayaran BERNILAI NEGATIF yang menunjuk pembayaran asal (penuh atau sebagian, boleh berulang
 * sampai habis). Uang keluar tercatat SEKALI — di ledger pembayaran (saldo kas, laporan, dan pencocokan bank memakainya) — bukan sebagai pengeluaran biasa,
 * dan pembayaran asal TIDAK dibalik: pencocokannya dengan mutasi masuk tetap menjadi riwayat; refund dicocokkan ke mutasi pengembalian.
 *  • Dampak pada tagihan: total dibayar turun sebesar refund → sisa tagihan muncul kembali (kewajiban pelanggan tetap ada). Bila program dibatalkan, refund
 *    penuh + `cancelInvoice` membatalkan invoice dalam transaksi yang sama (opsional: draft pengganti).
 *  • PPN dibalik proporsional (kumulatif, pas pada refund terakhir); PPh dipotong hanya dibatalkan bila dicantumkan (refund penuh biasanya mencantumkan semuanya).
 *  • Tidak boleh bila pembayaran sudah dibalik (REVERSAL); pembayaran yang sudah di-refund tidak dapat dibalik. Dijaga trigger DB (cap kumulatif).
 *  • Anti-ganda: ID permintaan (kirim ulang aman) + refund serupa (nominal sama dengan referensi sama / tanggal sama) → DUPLICATE_SUSPECTED + alasan.
 */
export async function refundPayment(actor: Actor, paymentId: string, raw: unknown, opts: { requireKey?: boolean } = {}): Promise<PaymentDto & { invoiceCancelled?: boolean; replacementId?: string | null }> {
  assertCan(actor, "payment:reverse");
  uuid.parse(paymentId);
  const input = parseInput(refundSchema, raw);
  if (opts.requireKey && !input.requestKey) throw Errors.validation("ID permintaan wajib disertakan.", { requestKey: "Muat ulang halaman lalu coba lagi" });
  if (input.cancelInvoice) assertCan(actor, "invoice:cancel");
  const today = todayIso(env().APP_TIMEZONE);
  if (input.refundDate > today) throw Errors.validation("Tanggal refund tidak boleh di masa depan.", { refundDate: "Tidak boleh di masa depan" });
  const hash = refundHash(paymentId, input);

  return transaction(async (tx) => {
    const pre = await tx.payment.findUnique({ where: { id: paymentId }, select: { invoiceId: true } });
    if (!pre) throw Errors.notFound("Pembayaran");
    await lockInvoice(tx, pre.invoiceId);
    if (input.requestKey) {
      const prev = await tx.payment.findUnique({ where: { requestKey: input.requestKey }, include: paymentInclude });
      if (prev) {
        if (prev.recordedById !== actor.userId || prev.refundsPaymentId !== paymentId || prev.requestHash !== hash) {
          throw Errors.conflict("ID permintaan ini sudah dipakai untuk refund lain (nominal atau isi berbeda). Periksa daftar pembayaran invoice sebelum mengirim ulang.", { reason: "REQUEST_KEY_MISMATCH" });
        }
        const cn = await tx.creditNote.findUnique({ where: { refundPaymentId: prev.id }, select: { number: true } });
        return { ...toPaymentDto(prev), creditNoteNumber: cn?.number ?? null, replayed: true };
      }
    }
    const orig = await tx.payment.findUniqueOrThrow({ where: { id: paymentId }, include: { reversal: { select: { id: true } }, refunds: { select: { amount: true, withholdingAmount: true, vatAmount: true } } } });
    if (orig.entryType !== "PAYMENT") throw Errors.conflict("Hanya pembayaran (bukan pembalikan atau refund) yang dapat di-refund.");
    if (orig.reversal) throw Errors.conflict("Pembayaran ini sudah dibalikkan; tidak dapat di-refund.");
    const inv = await tx.invoice.findUniqueOrThrow({ where: { id: orig.invoiceId } });
    if (inv.status !== "ISSUED") throw Errors.conflict("Invoice tidak dalam status terbit.");
    const refundedCash = -orig.refunds.reduce((a, r) => a + Number(r.amount), 0);
    const refundedWh = -orig.refunds.reduce((a, r) => a + Number(r.withholdingAmount), 0);
    const refundedVat = -orig.refunds.reduce((a, r) => a + Number(r.vatAmount), 0);
    const remainingCash = Number(orig.amount) - refundedCash, remainingWh = Number(orig.withholdingAmount) - refundedWh;
    if (remainingCash <= 0 && remainingWh <= 0) throw Errors.conflict("Pembayaran ini sudah di-refund seluruhnya.");
    if (input.amount > remainingCash) throw Errors.validation(`Refund melebihi uang yang dapat dikembalikan (${formatRupiah(remainingCash, "PLAIN")} dari pembayaran ${formatRupiah(Number(orig.amount), "PLAIN")}).`, { amount: `Maksimal ${formatRupiah(remainingCash, "PLAIN")}` });
    if (input.withholdingAmount > remainingWh) throw Errors.validation(`PPh dipotong yang dibatalkan melebihi sisa (${formatRupiah(remainingWh, "PLAIN")}).`, { withholdingAmount: `Maksimal ${formatRupiah(remainingWh, "PLAIN")}` });
    if (input.refundDate < dateToIso(orig.paymentDate)) throw Errors.validation(`Tanggal refund tidak boleh mendahului tanggal pembayaran asal (${dateToIso(orig.paymentDate)}).`, { refundDate: `Minimal ${dateToIso(orig.paymentDate)}` });
    await assertBooksOpen(tx, input.refundDate, "refund", "refundDate");
    // Refund uang WAJIB memilih/mengonfirmasi akun yang benar-benar mengeluarkan uang (tidak harus akun pembayaran masuk; akun asal hanyalah saran di layar).
    // Refund khusus PPh (uang 0) tidak menyentuh kas: baris mengikuti akun pembayaran asal (boleh kosong).
    const cashAccountId = input.amount > 0
      ? (await requireMoneyAccount(tx, input.cashAccountId, input.refundDate, { noun: "refund", dateField: "refundDate", confirmOpeningDate: input.confirmOpeningDate })).id
      : orig.cashAccountId;
    // Pagar akun penampung (R7-H1; keputusan CEO #155, melengkapi #145): refund yang membayar KELUAR dari akun penampung hanya untuk invoice asal website. Refund khusus PPh (uang 0) tidak mengeluarkan uang dari
    // akun mana pun, jadi tidak dipagari. Dipanggil SESUDAH `requireMoneyAccount` (kunci akun FOR SHARE) dengan urutan kunci yang sama seperti `recordPayment`; yang diperiksa adalah akun yang MEMBAYAR, bukan akun asal.
    if (input.amount > 0 && cashAccountId) {
      await assertClearingPaymentAllowed(tx, { cashAccountId, invoice: { id: inv.id, number: inv.number, externalSource: inv.externalSource }, channel: "REFUND", originCashAccountId: orig.cashAccountId });
    }
    if (input.proofFileId) {
      const f = await tx.storedFile.findUnique({ where: { id: input.proofFileId }, select: { kind: true } });
      if (f?.kind !== "PAYMENT_PROOF") throw Errors.validation("Bukti refund tidak valid.", { proofFileId: "File tidak valid" });
    }
    // Refund serupa pada pembayaran yang sama: nominal sama dengan referensi sama (tidak kosong), atau tanggal sama bila salah satu referensi kosong.
    // Refund yang sudah dibalik tidak dihitung (pengganti yang benar dapat dicatat tanpa peringatan).
    const prior = await tx.payment.findMany({
      where: { refundsPaymentId: paymentId, entryType: "REFUND", reversal: { is: null }, amount: BigInt(-input.amount), withholdingAmount: BigInt(-input.withholdingAmount) },
      include: { recordedBy: { select: { name: true } } }, orderBy: { createdAt: "desc" },
    });
    const refNew = refKey(input.reference);
    const similar = (refNew ? prior.find((r) => refKey(r.reference) === refNew) : undefined) ?? prior.find((r) => (!refNew || !refKey(r.reference)) && dateToIso(r.paymentDate) === input.refundDate);
    if (similar && !input.confirmDuplicate) {
      const dto: SimilarRefundDto = { id: similar.id, refundDate: dateToIso(similar.paymentDate), amount: -Number(similar.amount), withholdingAmount: -Number(similar.withholdingAmount), method: similar.method, reference: similar.reference, recordedByName: similar.recordedBy.name, createdAt: similar.createdAt.toISOString() };
      throw new AppError("DUPLICATE_SUSPECTED", `Refund serupa sudah tercatat (${dto.amount > 0 ? formatRupiah(dto.amount, "PLAIN") : `pembatalan PPh ${formatRupiah(dto.withholdingAmount, "PLAIN")}`} pada ${dto.refundDate}, oleh ${dto.recordedByName}). Periksa apakah ini refund yang sama.`, undefined, { similar: dto });
    }
    if (similar && (input.duplicateReason ?? "").trim().length < 5) throw Errors.validation("Alasan refund terpisah wajib diisi (minimal 5 karakter).", { duplicateReason: "Wajib diisi, minimal 5 karakter" });
    // PPN dibalik proporsional terhadap nilai yang dilunasi (kumulatif; pas pada refund terakhir), dengan pembulatan setengah ke atas.
    const settledOrig = BigInt(orig.amount) + BigInt(orig.withholdingAmount);
    const settledNow = BigInt(refundedCash + refundedWh + input.amount + input.withholdingAmount);
    const vatCum = settledOrig > 0n ? (BigInt(orig.vatAmount) * settledNow * 2n + settledOrig) / (2n * settledOrig) : 0n;
    const vatRow = Number(vatCum) - refundedVat;
    const row = await tx.payment.create({
      data: {
        invoiceId: orig.invoiceId, entryType: "REFUND", refundsPaymentId: orig.id, paymentDate: isoToDate(input.refundDate),
        amount: BigInt(-input.amount), withholdingAmount: BigInt(-input.withholdingAmount), vatAmount: BigInt(-Math.max(vatRow, 0)),
        method: input.method, reference: input.reference, note: input.note, reason: input.reason, cashAccountId, proofFileId: input.proofFileId, recordedById: actor.userId,
        requestKey: input.requestKey ?? null, requestHash: input.requestKey ? hash : null, duplicateOverrideReason: similar ? input.duplicateReason!.trim() : null,
      },
      include: paymentInclude,
    });
    // Buku akrual (WP-05): refund ≥ tanggal mulai buku akrual dan ≥ tanggal invoice membuat nota kredit TERBIT dalam transaksi yang sama (cermin baris refund).
    const creditNoteNumber = await createRefundCreditNoteTx(tx, actor, row);
    const after = await applyLedger(tx, orig.invoiceId);
    let replacementId: string | null = null;
    if (input.cancelInvoice) {
      if (after.paid !== 0) {
        throw Errors.conflict(`Invoice belum dapat dibatalkan: setelah refund ini masih ada ${formatRupiah(after.paid, "PLAIN")} yang tercatat dibayar. Refund/balikkan seluruh pembayaran (termasuk PPh dipotong) lebih dulu.`, { reason: "REFUND_INVOICE_NOT_CLEARED" });
      }
      const { cancelInvoiceTx } = await import("./invoices"); // impor dinamis: invoices.ts mengimpor payments.ts
      replacementId = await cancelInvoiceTx(tx, actor, orig.invoiceId, { reason: input.cancelInvoice.reason, createReplacement: input.cancelInvoice.createReplacement });
    }
    await writeAudit(tx, actor, {
      action: "payment.refund", entityType: "Invoice", entityId: orig.invoiceId,
      summary: `${input.amount > 0 ? `Refund ${formatRupiah(input.amount, "PLAIN")}${input.withholdingAmount > 0 ? ` (+ PPh ${formatRupiah(input.withholdingAmount, "PLAIN")} dibatalkan)` : ""}` : `Pembatalan PPh dipotong ${formatRupiah(input.withholdingAmount, "PLAIN")} (tanpa uang keluar)`} atas pembayaran ${formatRupiah(Number(orig.amount), "PLAIN")} pada invoice ${inv.number}${input.cancelInvoice ? " — invoice dibatalkan" : ""}`,
      before: { paymentId: orig.id, paid: Number(inv.paidAmount), balance: Number(inv.balanceAmount), paymentStatus: inv.paymentStatus, refundedBefore: refundedCash },
      after: { refundId: row.id, amount: input.amount, withholding: input.withholdingAmount, vat: Math.max(vatRow, 0), paid: after.paid, balance: after.balance, paymentStatus: after.status, cashAccountId, ...(similar ? { duplicateOverride: { ofRefundId: similar.id, reason: input.duplicateReason!.trim() } } : {}), ...(input.cancelInvoice ? { invoiceCancelled: true, replacementId } : {}), ...(creditNoteNumber ? { creditNoteNumber } : {}) },
      reason: input.reason,
    });
    return { ...toPaymentDto(row), creditNoteNumber, ...(input.cancelInvoice ? { invoiceCancelled: true, replacementId } : {}) };
  });
}

export interface PaymentListQuery {
  invoiceId?: string; q?: string; from?: string; to?: string; method?: string;
  type?: "PAYMENT" | "REVERSAL" | "REFUND" | "REFUND_REVERSAL"; page?: number; pageSize?: number;
}

export function buildPaymentWhere(query: PaymentListQuery): Prisma.PaymentWhereInput {
  const q = query.q?.trim();
  return {
    ...(query.invoiceId ? { invoiceId: query.invoiceId } : {}),
    ...(query.type ? { entryType: query.type } : {}),
    ...(query.method ? { method: query.method } : {}),
    ...(query.from || query.to ? { paymentDate: { ...(query.from ? { gte: isoToDate(query.from) } : {}), ...(query.to ? { lte: isoToDate(query.to) } : {}) } } : {}),
    ...(q ? { OR: [
      { reference: { contains: q, mode: "insensitive" } },
      { invoice: { number: { contains: q, mode: "insensitive" } } },
      { invoice: { customerNameSnapshot: { contains: q, mode: "insensitive" } } },
    ] } : {}),
  };
}

export async function listPayments(actor: Actor, query: PaymentListQuery = {}): Promise<Paged<PaymentDto>> {
  assertCan(actor, "payment:view");
  const pageSize = Math.min(Math.max(query.pageSize ?? 25, 1), 100);
  const page = Math.max(query.page ?? 1, 1);
  const where = buildPaymentWhere(query);
  const [total, rows] = await Promise.all([
    prisma.payment.count({ where }),
    prisma.payment.findMany({ where, include: paymentInclude, orderBy: [{ paymentDate: "desc" }, { createdAt: "desc" }], skip: (page - 1) * pageSize, take: pageSize }),
  ]);
  return { items: rows.map(toPaymentDto), total, page, pageSize, pageCount: Math.max(Math.ceil(total / pageSize), 1) };
}

export async function listPaymentsForInvoice(actor: Actor, invoiceId: string): Promise<PaymentDto[]> {
  assertCan(actor, "payment:view");
  const rows = await prisma.payment.findMany({ where: { invoiceId }, include: paymentInclude, orderBy: [{ createdAt: "asc" }] });
  return rows.map(toPaymentDto);
}
