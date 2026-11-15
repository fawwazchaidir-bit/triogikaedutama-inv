import "server-only";
import { createHash } from "node:crypto";
import { z } from "zod";
import type { Prisma } from "@prisma/client";
import { prisma, transaction } from "../db";
import { Errors } from "../errors";
import { parseInput } from "../validate";
import { assertCan, type Actor } from "../actor";
import { writeAudit } from "../audit";
import { lockInvoice } from "./invoice-lock";
import { loadPaymentChecks } from "./payment-checks";
import { formatRupiah } from "@/lib/finance/money";
import { requiredText, uuid } from "@/lib/validation/common";
import { TEST_DATA_CONFIRMATION, TEST_DATA_SCOPE_STATEMENT } from "@/lib/accounting/test-data-review";
import type { PaymentCheckItemDto } from "@/lib/finance-types";

/**
 * ═══════════ PENANDAAN "DATA UJI — SUDAH DIPERIKSA" ═══════════
 * Finance Manager / Administrator menyatakan SATU pembayaran lama (mis. invoice 00434: dibayar, dibalik pada hari yang sama, invoice dibatalkan "CONTOH SAJA", tidak ada uang bergerak)
 * adalah data uji yang sudah diperiksa, agar tidak terus tampil sebagai pekerjaan Finance yang belum selesai.
 *
 * Yang dilakukan: SATU baris keputusan append-only (alasan, pernyataan, cuplikan syarat, pengguna, waktu) + SATU baris audit log, dalam SATU transaksi.
 * Yang TIDAK dilakukan (dan dibuktikan tes): mengubah/menghapus baris pembayaran atau pembalik; mengisi akun; membuat pembayaran/refund/jurnal/pembalikan; mengubah saldo bank,
 * akun penampung 1-1450, pendapatan, PPN, PPh, status invoice, atau PDF invoice; membuka rekonsiliasi final atau periode yang sudah ditutup (tidak ada angka pembukuan yang bergerak).
 *
 * Sistem TIDAK menyimpulkan data uji sendiri: syarat netral/dibatalkan/dibalik saja tidak cukup — yang menyatakannya adalah pengguna berwenang (konfirmasi + alasan), dan server
 * menolak bila SALAH SATU syarat tidak terpenuhi (lihat `evaluateTestDataEligibility`, diperiksa ulang oleh pagar basis data).
 */
const R = (n: number) => formatRupiah(n, "PLAIN");

const requestKey = z.preprocess((v) => (v === "" || v === null ? undefined : v), uuid.optional());

export const markTestDataSchema = z.object({
  reason: requiredText(10, 600, "Alasan"),
  /** Pernyataan "tidak ada uang yang benar-benar berpindah" HARUS dicentang. */
  confirmed: z.boolean().optional().default(false),
  requestKey,
});
export const reopenTestDataSchema = z.object({ reason: requiredText(10, 600, "Alasan"), requestKey });

const hashOf = (o: unknown) => createHash("sha256").update(JSON.stringify(o)).digest("hex");

export interface TestDataResult { item: PaymentCheckItemDto; replayed: boolean }

/** Keadaan + syarat kelayakan SAAT INI (dibaca langsung dari data, bukan dari tampilan pembayaran asli) untuk dialog. */
export async function getTestDataStatus(actor: Actor, paymentId: string): Promise<PaymentCheckItemDto> {
  assertCan(actor, "finance:view");
  const id = parseInput(z.object({ id: uuid }), { id: paymentId }).id;
  const item = (await loadPaymentChecks(prisma, { paymentId: id }))[0];
  if (!item) throw Errors.notFound("Pembayaran");
  return item;
}

/** Tandai sebagai data uji yang sudah diperiksa. Idempoten (ID permintaan) dan aman terhadap klik ganda (keadaan dibaca ulang setelah kunci invoice). */
export async function markPaymentAsTestData(actor: Actor, paymentId: string, raw: unknown): Promise<TestDataResult> {
  assertCan(actor, "payment:reverse");
  const id = parseInput(z.object({ id: uuid }), { id: paymentId }).id;
  const input = parseInput(markTestDataSchema, raw);
  if (input.confirmed !== true) throw Errors.validation("Centang pernyataan bahwa transaksi ini hanya data uji dan tidak ada uang yang benar-benar berpindah.", { confirmed: "Wajib dicentang" });
  const reason = input.reason.trim();
  const hash = hashOf({ action: "MARK", paymentId: id, reason, confirmed: true });
  return transaction(async (tx) => {
    const pre = await tx.payment.findUnique({ where: { id }, select: { invoiceId: true } });
    if (!pre) throw Errors.notFound("Pembayaran");
    await lockInvoice(tx, pre.invoiceId); // klik ganda / dua tab / dua pengguna berjalan SATU per SATU; keadaan dibaca ulang SETELAH kunci

    if (input.requestKey) {
      const prev = await tx.paymentTestDataReview.findUnique({ where: { requestKey: input.requestKey } });
      if (prev) {
        if (prev.paymentId !== id || prev.action !== "MARK" || prev.requestHash !== hash) throw Errors.conflict("ID permintaan ini sudah dipakai untuk isi yang berbeda. Muat ulang halaman lalu coba lagi.", { reason: "REQUEST_KEY_MISMATCH" });
        const item = (await loadPaymentChecks(tx, { paymentId: id }))[0];
        if (!item) throw Errors.notFound("Pembayaran");
        return { item, replayed: true };
      }
    }

    const item = (await loadPaymentChecks(tx, { paymentId: id }))[0];
    if (!item) throw Errors.notFound("Pembayaran");
    const td = item.testData;
    if (td.state === "REVIEWED" && td.current) {
      throw Errors.conflict(`Transaksi ini sudah ditandai sebagai data uji oleh ${td.current.byName} pada ${td.current.at.slice(0, 10)}. Tidak perlu ditandai lagi.`, { reason: "ALREADY_REVIEWED" });
    }
    if (td.state === "STALE") {
      throw Errors.conflict("Penandaan data uji sebelumnya tidak berlaku lagi karena keadaan transaksi berubah. Buka kembali penandaan itu lebih dulu, lalu tinjau ulang.", { reason: "STALE_REVIEW" });
    }
    if (!td.eligibility.eligible || !td.reversal) {
      const failures = td.eligibility.checks.filter((c) => !c.ok);
      throw Errors.conflict(`Belum dapat ditandai sebagai data uji: ${failures.map((c) => c.detail).join("; ")}.`, {
        reason: "NOT_ELIGIBLE", failures: failures.map((c) => ({ code: c.code, label: c.label, detail: c.detail })),
      });
    }
    const evidence = {
      confirmation: TEST_DATA_CONFIRMATION, scopeStatement: TEST_DATA_SCOPE_STATEMENT,
      payment: { id, date: item.date, amount: item.amount, withholding: item.withholding, vat: item.vat, accountId: item.accountId },
      reversal: td.reversal, invoice: { id: item.invoiceId, number: item.invoiceNumber, status: item.invoiceStatus },
      conditions: td.eligibility.checks, flagsAtDecision: item.flags, openAtDecision: item.open,
    } as unknown as Prisma.InputJsonValue;
    const created = await tx.paymentTestDataReview.create({
      data: { paymentId: id, reversalId: td.reversal.id, action: "MARK", reason, confirmed: true, evidence, requestKey: input.requestKey ?? null, requestHash: input.requestKey ? hash : null, decidedById: actor.userId },
    });
    await writeAudit(tx, actor, {
      action: "payment.test_data_review", entityType: "Invoice", entityId: item.invoiceId,
      summary: `Pembayaran ${R(item.amount)} (${item.date}) invoice ${item.invoiceNumber ?? ""} ditandai DATA UJI — sudah diperiksa (dibalik ${td.reversal.date}; tanpa akun; tidak ada uang berpindah)`.replace("  ", " "),
      before: { state: td.state, open: item.open }, after: { state: "REVIEWED", reviewId: created.id, paymentId: id, reversalId: td.reversal.id, conditionsMet: td.eligibility.checks.every((c) => c.ok), bookkeepingChanged: false },
      reason,
    });
    const after = (await loadPaymentChecks(tx, { paymentId: id }))[0];
    if (!after) throw Errors.notFound("Pembayaran");
    return { item: after, replayed: false };
  });
}

/** Buka kembali penandaan: pemeriksaan terbuka lagi; keputusan lama tetap sebagai riwayat. Alasan wajib. */
export async function reopenTestDataReview(actor: Actor, paymentId: string, raw: unknown): Promise<TestDataResult> {
  assertCan(actor, "payment:reverse");
  const id = parseInput(z.object({ id: uuid }), { id: paymentId }).id;
  const input = parseInput(reopenTestDataSchema, raw);
  const reason = input.reason.trim();
  const hash = hashOf({ action: "REOPEN", paymentId: id, reason });
  return transaction(async (tx) => {
    const pre = await tx.payment.findUnique({ where: { id }, select: { invoiceId: true } });
    if (!pre) throw Errors.notFound("Pembayaran");
    await lockInvoice(tx, pre.invoiceId);

    if (input.requestKey) {
      const prev = await tx.paymentTestDataReview.findUnique({ where: { requestKey: input.requestKey } });
      if (prev) {
        if (prev.paymentId !== id || prev.action !== "REOPEN" || prev.requestHash !== hash) throw Errors.conflict("ID permintaan ini sudah dipakai untuk isi yang berbeda. Muat ulang halaman lalu coba lagi.", { reason: "REQUEST_KEY_MISMATCH" });
        const item = (await loadPaymentChecks(tx, { paymentId: id }))[0];
        if (!item) throw Errors.notFound("Pembayaran");
        return { item, replayed: true };
      }
    }

    const item = (await loadPaymentChecks(tx, { paymentId: id }))[0];
    if (!item) throw Errors.notFound("Pembayaran");
    const td = item.testData;
    const latest = await tx.paymentTestDataReview.findFirst({ where: { paymentId: id }, orderBy: { seq: "desc" } });
    if (!latest || latest.action !== "MARK" || !td.current) {
      throw Errors.conflict("Tidak ada penandaan data uji yang sedang berlaku untuk dibuka kembali.", { reason: "NOT_REVIEWED" });
    }
    const created = await tx.paymentTestDataReview.create({
      data: {
        paymentId: id, reversalId: latest.reversalId, action: "REOPEN", reason, confirmed: false, requestKey: input.requestKey ?? null, requestHash: input.requestKey ? hash : null, decidedById: actor.userId,
        evidence: { reopens: latest.id, previousState: td.state, previousDecision: td.current, conditionsNow: td.eligibility.checks } as unknown as Prisma.InputJsonValue,
      },
    });
    await writeAudit(tx, actor, {
      action: "payment.test_data_reopen", entityType: "Invoice", entityId: item.invoiceId,
      summary: `Penandaan data uji pembayaran ${R(item.amount)} (${item.date}) invoice ${item.invoiceNumber ?? ""} DIBUKA KEMBALI — pemeriksaan terbuka lagi`.replace("  ", " "),
      before: { state: td.state, markedBy: td.current.byName, markedAt: td.current.at, markReason: td.current.reason }, after: { state: "REOPENED", reviewId: created.id, reopens: latest.id, bookkeepingChanged: false }, reason,
    });
    const after = (await loadPaymentChecks(tx, { paymentId: id }))[0];
    if (!after) throw Errors.notFound("Pembayaran");
    return { item: after, replayed: false };
  });
}
