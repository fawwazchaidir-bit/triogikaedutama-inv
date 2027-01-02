import "server-only";
import { ZodError } from "zod";
import type { Customer, Invoice, Payment, PrismaClient } from "@prisma/client";
import { prisma, type Tx } from "../db";
import { env } from "../env";
import { AppError } from "../errors";
import { zodFieldErrors } from "../validate";
import { assertCan, type Actor } from "../actor";
import { writeAudit } from "../audit";
import { dateToIso, isoToDate, toJson } from "../json";
import type { MachinePrincipal } from "../integration/machine-route";
import { writeMachineAudit } from "../integration/audit";
import { actorForSystemUser, systemUserForActingTx } from "./integration-system-user";
import { findSimilarReceipts, lockReceiptDup } from "./receipt-dup";
import { requireMoneyAccount } from "./cash-accounts";
import { insertPaymentRowTx } from "./payments";
import { getAccrualStartDate } from "./accrual-settings";
import { loadSettingsRow } from "./settings";
import { createDraftTx, issueInvoiceTx } from "./invoices";
import { peekNextInvoiceNumber, type NumberingConfig } from "./numbering";
import { closeOpenExceptionsTx, recordIntegrationException } from "./integration-events";
import { createSettlementMatchTx } from "./integration-settlement";
import {
  WEB_SOURCE, assertFraudAccepted, assertNonPkp, clip, decideProgramPeriod, mapIssueError, numberCollision, paymentMethodLabel, precheckAccount,
  resolveWebInvoiceTerm, translateKnownError, uniqueViolationOf,
} from "./participant-payments";
import { formatRupiah } from "@/lib/finance/money";
import { formatDateCompact, todayIso } from "@/lib/format";
import { invoiceInputSchema } from "@/lib/validation/invoice";
import { normalizeName } from "@/lib/validation/common";
import {
  LMS_SALES_SCOPE, LMS_SOURCE, accessPeriod, amountProblem, parseLmsIdempotencyKey, saleFingerprint, type LmsSaleInput,
} from "@/lib/integration/lms-sales";
import { LMS_EXCEPTION_REASONS, LMS_RAW_REASONS, isLmsExceptionReason } from "@/lib/integration/lms-exception-reasons";
import { createHash } from "node:crypto";

/**
 * ═══════════ PENJUALAN CHECKOUT LMS → INVOICE LUNAS OTOMATIS (seri KW-LMS-) ═══════════
 * Lapisan penerjemah tipis (#133) di atas mesin integrasi web utama (PR #7): bentuk kiriman/kode respons/`reason` mengikuti kontrak final LMS, sedangkan
 * pra-cek dan pembukuannya memakai bagian mesin yang SAMA dengan `participant-payments.ts` — akun penampung (#108/#130), go-live, penomoran, buku ditutup,
 * saldo awal akun, PKP (#110/#129), pengguna sistem kredensial, pembayaran lewat `insertPaymentRowTx`, baris pencocokan settlement (#113), kotak Pengecualian
 * (#107/#123). Satu transaksi: pelanggan (pembeli per email, #111) → invoice TERBIT seri `KW-LMS-YYYY-NNNNNN` (#128/#136 L-1) dengan satu baris per item
 * (periode program = masa akses item, F-4) → pembayaran PENUH ke akun penampung. Endpoint web v1.2 tidak berubah.
 *
 * Buku kas: pembayaran → Dr akun penampung / Cr pendapatan (sama dengan pembayaran manual). Buku akrual (invoice ≥ S): terbit Dr 1-1300 / Cr 2-1300, pembayaran
 * Dr akun penampung / Cr 1-1300, pendapatan diakui harian selama masa akses. `deriveLines`/`loadGl` tidak disentuh.
 *
 * Keputusan selisih kontrak (#136): L-1 seri KW-LMS-; L-2 > Rp5.000.000 ditolak AMOUNT_OVER_LIMIT; L-3 tanpa transaction_status/fraud_status diterima (bila ada, #113);
 * L-4 pelanggan = pembeli per email, data perusahaan di catatan internal invoice; L-5 pelunasan manual ditolak MANUAL_PAYMENT_NOT_SUPPORTED; L-6 penolakan → kotak
 * Pengecualian; L-7 kunci `lms-tx:<id>[:r<n>]`, unik per transaksi LMS dan order_id; L-8 penolakan bisnis = 422 (reason LMS); L-9 produk EL- dibuat Finance.
 */

export { LMS_SALES_SCOPE };
/** Batas e-meterai (#136 L-2; kontrak v2 §3). */
export const LMS_ORDER_LIMIT = 5_000_000;
/** Seri nomor penjualan LMS (#136 L-1): `KW-LMS-2027-000123`, penghitung per tahun pada cakupan `LMS:<tahun>` (terpisah dari seri invoice perusahaan). */
export const LMS_SERIES: NumberingConfig = { invoiceNumberFormat: "KW-LMS-{YYYY}-{SEQ:6}", invoiceNumberPrefix: "", invoiceNumberReset: "YEARLY", invoiceNumberStart: 1, scopePrefix: "LMS:" };
const PRODUCT_UNIT_FALLBACK = "Akses";
const MAX_NAME = 160;
const MAX_REFERENCE = 120;
const MAX_DESCRIPTION = 3000;
const MAX_INTERNAL_NOTE = 1000;
const TX_OPTIONS = { maxWait: 10_000, timeout: 30_000 } as const;

// ───────────────────────────── Galat (kontrak LMS §3; L-8) ─────────────────────────────

const rp = (n: number) => formatRupiah(n, "PLAIN");
/** Penolakan bisnis LMS: SELALU 422 + reason (pengirim LMS menandai perlu_ditinjau, tidak mengulang). */
const reject = (reason: string, message: string, extra: Record<string, unknown> = {}) => new AppError("VALIDATION", message, undefined, { reason, ...extra });
/** 409 LMS_TRANSACTION_CONFLICT: `error.code` dan `error.reason` sama-sama LMS_TRANSACTION_CONFLICT (`FmsClient::interpret` membaca `error.code`). */
const transactionConflict = (message: string) =>
  new AppError("CONFLICT", message, undefined, { reason: "LMS_TRANSACTION_CONFLICT", code: "LMS_TRANSACTION_CONFLICT" });

/** Nama reason mesin web → nama kontrak LMS (L-8). */
const RENAME: Record<string, string> = {
  BOOKS_CLOSED: "PERIOD_CLOSED", BEFORE_GO_LIVE: "BEFORE_START_DATE", PROGRAM_PERIOD_REQUIRED: "ACCESS_PERIOD_INVALID", PROGRAM_PERIOD_INVALID: "ACCESS_PERIOD_INVALID",
  PRICE_MISMATCH: "AMOUNT_MISMATCH",
};
/** Galat sementara yang memang harus diulang pengirim (409 tetap 409). */
const RETRYABLE = new Set(["CONCURRENT_DUPLICATE"]);

/**
 * Galat dari bagian mesin bersama (pra-cek akun/buku/penomoran, trigger) → bentuk LMS: reason dinamai ulang, status 422 (kecuali yang sementara), `fieldErrors` berjalur
 * web dibuang. Galat tanpa reason dari pembuatan draft (hitungan baris) = AMOUNT_MISMATCH. Galat lain dilempar apa adanya.
 */
export function toLmsError(e: unknown): unknown {
  if (!(e instanceof AppError)) {
    const t = translateKnownError(e);
    return t ? toLmsError(t) : e;
  }
  const r = typeof e.extra?.reason === "string" ? e.extra.reason : null;
  if (!r) {
    const t = translateKnownError(e);
    if (t) return toLmsError(t);
    // [LMS-R7, T15-7] Galat tanpa alasan dari bagian mesin bersama: alasan umum yang jujur (bukan AMOUNT_MISMATCH), tetap 422 dan masuk kotak.
    if (e.code === "VALIDATION" || e.code === "CONFLICT") return reject("PROCESSING_REJECTED", e.message);
    return e;
  }
  if (r === "LMS_TRANSACTION_CONFLICT" || RETRYABLE.has(r)) return e;
  const reason = RENAME[r] ?? r;
  if (e.status === 422 && reason === r && isLmsNative(e)) return e;
  return reject(reason, e.message);
}
const isLmsNative = (e: AppError) => e.extra?.lms === true;

// ───────────────────────────── Pemeriksaan tanpa DB ─────────────────────────────

/** [LMS-R7, T15-8] "manual" tanpa membedakan huruf, spasi, dan karakter tak terlihat (zero-width, BOM, dsb.), setelah normalisasi NFKC. */
export const isManualMethod = (m: string | null | undefined): boolean => (m ?? "").normalize("NFKC").replace(/[\s\p{Cf}]/gu, "").toLowerCase() === "manual";

/**
 * Pemeriksaan isi kiriman (murni), urutan: status kartu #113 (bila dikirim) → pelunasan manual (L-5) → nominal (AMOUNT_MISMATCH) → batas Rp5 jt (L-2) →
 * masa akses (ACCESS_PERIOD_INVALID) → kode produk kosong (PRODUCT_CODE_UNKNOWN). Galat berhenti di yang pertama; tidak ada yang tersimpan.
 */
export function assertLmsSaleContent(s: LmsSaleInput): { periods: { programStart: string; programEnd: string }[] } {
  if (s.transaction_status) {
    try {
      assertFraudAccepted({ transactionStatus: s.transaction_status, fraudStatus: s.fraud_status ?? null });
    } catch (e) {
      throw reject("FRAUD_NOT_ACCEPTED", e instanceof Error ? e.message : "fraud_status bukan accept", { lms: true });
    }
  }
  if (isManualMethod(s.payment_method) || !s.midtrans_transaction_id) {
    throw reject(
      "MANUAL_PAYMENT_NOT_SUPPORTED",
      isManualMethod(s.payment_method)
        ? `Penjualan LMS ${s.order_id} dilunasi manual oleh admin LMS: tidak dicatat otomatis ke akun penampung Midtrans (#136). Finance mencatatnya manual ke akun tempat uang diterima, lalu Tandai selesai.`
        : `Penjualan LMS ${s.order_id} tidak membawa ID transaksi Midtrans, sehingga tidak dapat dicocokkan dengan laporan settlement: tidak dicatat otomatis (#136). Periksa transaksi di dasbor Midtrans; catat manual bila sah, lalu Tandai selesai.`,
      { lms: true },
    );
  }
  const amt = amountProblem(s);
  if (amt) {
    const msg = amt.kind === "sum"
      ? `Jumlah nilai bersih item ${rp(amt.sum)} tidak sama dengan nominal ditagih Midtrans (gross_amount) ${rp(amt.gross)}.`
      : amt.kind === "negative"
        ? `Item ke-${amt.index + 1} bernilai bersih negatif (${rp(amt.net)}): pembagian harga bundle tidak sah.`
        : `Item ke-${amt.index + 1}: nilai bersih ${rp(amt.net)} tidak sama dengan harga ${rp(amt.listPrice)} dikurangi diskon ${rp(amt.discount)}.`;
    throw reject("AMOUNT_MISMATCH", msg, { lms: true });
  }
  if (s.gross_amount > LMS_ORDER_LIMIT) {
    throw reject("AMOUNT_OVER_LIMIT", `Nilai pesanan ${rp(s.gross_amount)} di atas batas ${rp(LMS_ORDER_LIMIT)} (e-meterai): tidak dicatat otomatis (#136). Finance mencatatnya manual dengan e-meterai, lalu Tandai selesai.`, { lms: true });
  }
  const periods: { programStart: string; programEnd: string }[] = [];
  for (const [i, it] of s.items.entries()) {
    const p = accessPeriod(it);
    if (!p.ok) {
      const why = p.problem === "missing" ? "kosong" : p.problem === "not-after" ? "berakhir tidak setelah mulai (minimal satu hari kalender)" : `${p.days} hari, lebih dari 366 hari`;
      throw reject("ACCESS_PERIOD_INVALID", `Masa akses item ke-${i + 1} (${it.title}) ${why}. Pendapatan e-learning diakui selama masa akses; FMS tidak menebak tanggal.`, { lms: true });
    }
    periods.push({ programStart: p.programStart, programEnd: p.programEnd });
  }
  const noCode = s.items.findIndex((it) => !it.product_code);
  if (noCode >= 0) {
    throw reject("PRODUCT_CODE_UNKNOWN", `Item ke-${noCode + 1} (${s.items[noCode]!.title}) tidak punya kode produk EL-. Isi kode produk kursus di admin LMS lalu kirim ulang.`, { lms: true, productCodes: [] });
  }
  return { periods };
}

// ───────────────────────────── Respons ─────────────────────────────

export interface LmsSaleData {
  /** Nomor kwitansi/invoice lunas seri KW-LMS- (dibaca `FmsClient::interpret` LMS). */
  receipt_number: string;
  lms_transaction_id: number;
  order_id: string;
  invoice: { id: string; number: string; status: Invoice["status"]; documentType: "INVOICE" | "KWITANSI"; issuedAt: string; total: number; paid: number; balance: number };
  customer: { id: string; name: string; email: string | null };
  created: { invoice: boolean; payment: boolean; customer: boolean };
}
export interface LmsSaleResult { status: 200 | 201; data: LmsSaleData }

async function buildResult(db: Pick<PrismaClient, "invoice">, invoiceId: string, s: LmsSaleInput, created: LmsSaleData["created"]): Promise<LmsSaleData> {
  const inv = await db.invoice.findUniqueOrThrow({ where: { id: invoiceId }, include: { customer: { select: { id: true, name: true, email: true } } } });
  return {
    receipt_number: inv.number ?? "", lms_transaction_id: s.lms_transaction_id, order_id: s.order_id,
    invoice: {
      id: inv.id, number: inv.number ?? "", status: inv.status, documentType: inv.status === "ISSUED" && inv.paymentStatus === "PAID" ? "KWITANSI" : "INVOICE",
      issuedAt: dateToIso(inv.invoiceDate), total: Number(inv.totalAmount), paid: Number(inv.paidAmount), balance: inv.status === "CANCELLED" ? 0 : Number(inv.balanceAmount),
    },
    customer: inv.customer, created,
  };
}

// ───────────────────────────── Pemrosesan ─────────────────────────────

export interface LmsProcessContext {
  principal: MachinePrincipal;
  now?: Date;
  via?: "machine" | "reprocess";
  resolvedById?: string | null;
  /** Dijalankan di dalam transaksi pemrosesan begitu penjualan tercatat (201) atau terbukti sudah tercatat (200). */
  afterSuccess?: (tx: Tx, result: LmsSaleResult) => Promise<void>;
}

const advisoryLock = (tx: Tx, key: string) => tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${key}, 0))`;
export const lmsInvoiceRef = (s: Pick<LmsSaleInput, "lms_transaction_id">) => String(s.lms_transaction_id);
export const lmsExternalId = (s: Pick<LmsSaleInput, "lms_transaction_id">) => `lms-tx:${s.lms_transaction_id}`;

/**
 * Proses SATU penjualan LMS (endpoint mesin dan "Proses ulang" Finance). Seluruhnya satu transaksi. Tidak mencatat pengecualian (tugas `receiveLmsSale`/reprocess).
 * Urutan: [kunci per transaksi LMS & order_id] kredensial aktif & berscope → dedupe (invoice transaksi ini: isi sama → 200, beda → 409; order_id dipakai transaksi lain
 * → 409) → isi (`assertLmsSaleContent`; LMS-R3: SESUDAH dedupe) → pra-cek mesin (akun penampung, go-live → BEFORE_START_DATE, paid_at masa depan, penomoran, buku → PERIOD_CLOSED, saldo awal akun)
 * → PKP pada tanggal bayar (TAX_PROFILE_MISMATCH) → produk EL- ada & aktif (PRODUCT_CODE_UNKNOWN) → periode per baris (era akrual) → nomor seri bentrok → buat+terbit → bayar penuh.
 */
export async function processLmsSale(db: PrismaClient, s: LmsSaleInput, ctx: LmsProcessContext): Promise<LmsSaleResult> {
  try {
    return await db.$transaction((tx) => processInTx(tx, s, ctx), TX_OPTIONS);
  } catch (e) {
    const unique = uniqueViolationOf(e);
    if (unique) {
      if (/externalSource/.test(unique.target) && /externalRef/.test(unique.target)) return resolveRace(db, s, ctx);
      if ((unique.model === null || unique.model === "Invoice") && (/\bnumber\b/.test(unique.target) || /invoices_number_key/.test(unique.target))) throw toLmsError(numberCollision());
      throw e;
    }
    throw toLmsError(e);
  }
}

/** Pemenang balapan sudah mencatat: baca ulang di luar transaksi yang gagal. Ada & isi sama → 200; ada & beda → 409; belum ada → 409 sementara (diulang pengirim). */
async function resolveRace(db: PrismaClient, s: LmsSaleInput, ctx: LmsProcessContext): Promise<LmsSaleResult> {
  const inv = await db.invoice.findUnique({ where: { externalSource_externalRef: { externalSource: LMS_SOURCE, externalRef: lmsInvoiceRef(s) } }, include: { payments: true } });
  if (!inv) throw new AppError("CONFLICT", "Penjualan ini sedang diproses bersamaan oleh permintaan lain. Kirim ulang beberapa saat lagi; tidak akan tercatat dua kali.", undefined, { reason: "CONCURRENT_DUPLICATE" });
  const client = await db.apiClient.findUniqueOrThrow({ where: { id: ctx.principal.clientId }, select: { systemUserId: true } });
  assertSameSale(inv, inv.payments, s, client.systemUserId);
  return { status: 200, data: await buildResult(db, inv.id, s, { invoice: false, payment: false, customer: false }) };
}

/** Invoice transaksi LMS ini sudah ada: harus milik kredensial ini dan isinya sama (sidik pembukuan, `saleFingerprint`). */
function assertSameSale(inv: Invoice, payments: Payment[], s: LmsSaleInput, systemUserId: string | null): void {
  const pay = payments.find((p) => p.externalSource === LMS_SOURCE && p.entryType === "PAYMENT");
  const stored = (pay?.externalMeta as { fingerprint?: string } | null)?.fingerprint;
  if (inv.createdById !== systemUserId) {
    throw transactionConflict(`Transaksi LMS ${s.lms_transaction_id} sudah tercatat oleh kredensial integrasi lain; kiriman ini tidak dicatat.`);
  }
  if (stored !== saleFingerprint(s)) {
    throw transactionConflict(`Transaksi LMS ${s.lms_transaction_id} sudah tercatat sebagai ${inv.number ?? "invoice"} dengan isi berbeda (nominal, waktu bayar, item, masa akses, atau email pembeli). Invoice yang sudah terbit tidak diubah.`);
  }
}

async function processInTx(tx: Tx, s: LmsSaleInput, ctx: LmsProcessContext): Promise<LmsSaleResult> {
  const now = ctx.now ?? new Date();
  const tz = env().APP_TIMEZONE;
  const paidAt = new Date(s.paid_at);
  const paidDate = todayIso(tz, paidAt);
  const today = todayIso(tz, now);
  const date = paidDate > today ? today : paidDate;
  const externalId = lmsExternalId(s);

  await advisoryLock(tx, `lms-tx:${s.lms_transaction_id}`);
  await advisoryLock(tx, `lms-order:${s.order_id}`);

  const client = await tx.apiClient.findUnique({ where: { id: ctx.principal.clientId } });
  if (!client || !client.isActive) throw new AppError("CONFLICT", "Kredensial integrasi tidak ditemukan atau sudah dicabut.", undefined, { reason: "CLIENT_INACTIVE" });
  if (ctx.via === "reprocess" && !client.scopes.includes(LMS_SALES_SCOPE)) {
    throw new AppError("CONFLICT", `Kredensial integrasi "${client.name}" sudah tidak memiliki izin (scope) ${LMS_SALES_SCOPE}, sehingga penjualan ini tidak dapat diproses ulang atas namanya.`, undefined, { reason: "CLIENT_SCOPE_MISSING" });
  }
  const systemUser = await systemUserForActingTx(tx, client);
  const actor = actorForSystemUser(systemUser, { ip: ctx.principal.ip, userAgent: ctx.principal.userAgent });

  // ── Dedupe: satu invoice per transaksi LMS; satu penjualan per order_id ──
  const existing = await tx.invoice.findUnique({ where: { externalSource_externalRef: { externalSource: LMS_SOURCE, externalRef: lmsInvoiceRef(s) } }, include: { payments: true } });
  if (existing) {
    assertSameSale(existing, existing.payments, s, systemUser.id);
    await closeOpenExceptionsTx(tx, { clientId: client.id, externalId, invoiceId: existing.id, resolvedById: ctx.resolvedById });
    await closeRawRejectionsTx(tx, { clientId: client.id, lmsTransactionId: s.lms_transaction_id, invoiceId: existing.id, resolvedById: ctx.resolvedById });
    await writeMachineAudit(tx, ctx.principal, auditEntry("integration.lms-sale.duplicate", s, ctx, { invoiceId: existing.id }));
    const dup: LmsSaleResult = { status: 200, data: await buildResult(tx, existing.id, s, { invoice: false, payment: false, customer: false }) };
    await ctx.afterSuccess?.(tx, dup);
    return dup;
  }
  const orderTaken = await tx.payment.findUnique({ where: { externalSource_externalRef: { externalSource: LMS_SOURCE, externalRef: s.order_id } }, select: { id: true } });
  if (orderTaken) throw transactionConflict(`order_id Midtrans ${s.order_id} sudah tercatat untuk transaksi LMS lain; satu pembayaran Midtrans hanya dapat menjadi satu penjualan.`);

  // [LMS-R3, audit PR #15 T15-3] Aturan isi dinilai SESUDAH pemeriksaan "sudah tercatat" (di bawah kunci): kirim ulang atas penjualan yang sudah berkwitansi dijawab
  // 200/409 menurut sidik isi, tidak pernah 422 yang membuka pengecualian untuk penjualan yang sudah tercatat. Tidak ada yang ditulis sebelum baris ini.
  const { periods } = assertLmsSaleContent(s);

  // ── Pra-cek mesin bersama (akun penampung #108/#130, go-live, masa depan, penomoran, buku, saldo awal akun) ──
  const account = await precheckAccount(tx, client, { paidDate, paidAt, now, date });
  // [#110/#129] Kwitansi LMS tanpa PPN: tolak bila PKP (profil pajak atau saklar) pada tanggal bayar.
  await assertNonPkp(tx, date);

  // ── Produk EL- (dibuat Finance; tidak pernah dibuat integrasi) ──
  const codes = [...new Set(s.items.map((i) => i.product_code!))];
  const products = await tx.product.findMany({ where: { code: { in: codes } } });
  const byCode = new Map(products.map((p) => [p.code, p]));
  const unknown = codes.filter((c) => !byCode.get(c)?.isActive);
  if (unknown.length > 0) {
    throw reject("PRODUCT_CODE_UNKNOWN", `Kode produk ${unknown.join(", ")} belum ada atau tidak aktif di FMS. Administrator/Finance Manager membuat produk dengan kode itu (menu Produk) lalu klik Proses ulang.`, { lms: true, productCodes: unknown });
  }

  // ── Periode program per baris = masa akses (F-4), menurut era buku (tabel keputusan mesin web) ──
  const S = await getAccrualStartDate(tx);
  const linePeriods = s.items.map((it, i) => {
    const prod = byCode.get(it.product_code!)!;
    return decideProgramPeriod({ invoiceDate: date, accrualStartDate: S, scheduleStart: periods[i]!.programStart, scheduleEnd: periods[i]!.programEnd, atIssueProduct: prod.revenueRecognition === "AT_ISSUE" });
  });

  // ── Nomor seri KW-LMS- ──
  const settingsRow = await loadSettingsRow(tx);
  const nextNumber = await peekNextInvoiceNumber(tx, LMS_SERIES, date);
  if (nextNumber.taken) throw toLmsError(numberCollision(nextNumber.number));

  const cust = await upsertBuyer(tx, actor, s);
  const term = resolveWebInvoiceTerm(client, settingsRow);
  const company = s.company && (s.company.name || s.company.npwp)
    ? `Dibayar perusahaan (checkout LMS): ${s.company.name ?? "-"}${s.company.npwp ? ` · NPWP ${s.company.npwp}` : ""}. Invoice resmi perusahaan dibuat manual dengan merujuk nomor ini (#128).`
    : null;
  const invoiceInput = invoiceInputSchema.parse({
    customerId: cust.customer.id, invoiceDate: date, paymentMethod: paymentMethodLabel(methodToken(s.payment_method)), paymentTermDays: term.days, dueDateBasis: term.basis,
    reference: clip(s.order_id, MAX_REFERENCE), remark: null, internalNote: company ? clip(company, MAX_INTERNAL_NOTE) : null, bankAccountId: null,
    lines: s.items.map((it, i) => {
      const prod = byCode.get(it.product_code!)!;
      return {
        productId: prod.id, description: lineDescription(it.title, s.buyer.name, periods[i]!),
        quantity: 1, unit: prod.unit || PRODUCT_UNIT_FALLBACK, unitPrice: it.list_price, discount: it.discount, taxConfigId: null,
        programStart: linePeriods[i]!.programStart, programEnd: linePeriods[i]!.programEnd,
      };
    }),
    extraDiscount: 0, transport: 0, admin: 0, downPayment: 0,
  });
  const draft = await createDraftTx(tx, actor, invoiceInput, {
    externalSource: LMS_SOURCE, externalRef: lmsInvoiceRef(s),
    auditAfter: { lmsTransactionId: s.lms_transaction_id, orderId: s.order_id, via: ctx.via ?? "machine", programPeriod: linePeriods.map((p) => p.source) },
  });
  if (draft.totalAmount !== s.gross_amount) {
    throw reject("AMOUNT_MISMATCH", `Total hasil hitung FMS ${rp(draft.totalAmount)} berbeda dari gross_amount ${rp(s.gross_amount)}.`, { lms: true });
  }
  let issued;
  try {
    issued = await issueInvoiceTx(tx, actor, draft.id, {}, { series: LMS_SERIES });
  } catch (e) {
    throw mapIssueError(e);
  }

  // ── Pembayaran penuh ke akun penampung ──
  const acct = await requireMoneyAccount(tx, account.id, date, { noun: "penerimaan penjualan checkout LMS" });
  await lockReceiptDup(tx, acct.id, s.gross_amount);
  const similar = (await findSimilarReceipts(tx, { accountId: acct.id, date, cash: s.gross_amount, entries: true, payments: false }))[0] ?? null;
  const overrideReason = similar ? `AUTO: penjualan LMS terverifikasi ${s.midtrans_transaction_id}; mirip entri kas ${similar.id}` : null;
  const method = paymentMethodLabel(methodToken(s.payment_method));
  const { payment, after } = await insertPaymentRowTx(tx, {
    invoiceId: draft.id, settled: s.gross_amount,
    data: {
      paymentDate: isoToDate(date), amount: BigInt(s.gross_amount), withholdingAmount: 0n, method, reference: clip(s.midtrans_transaction_id!, MAX_REFERENCE),
      note: `Penjualan checkout LMS via Midtrans — transaksi LMS ${s.lms_transaction_id}, order ${s.order_id}`,
      isDownPayment: false, proofFileId: null, requestKey: null, requestHash: null, duplicateOverrideReason: overrideReason,
      cashAccountId: acct.id, recordedById: systemUser.id,
      externalSource: LMS_SOURCE, externalRef: s.order_id,
      externalMeta: toJson({
        source: "lms_checkout", lmsTransactionId: s.lms_transaction_id, paidAt: s.paid_at, grossAmount: s.gross_amount, method: s.payment_method,
        midtrans: { orderId: s.order_id, transactionId: s.midtrans_transaction_id, ...(s.transaction_status ? { transactionStatus: s.transaction_status } : {}), ...(s.fraud_status ? { fraudStatus: s.fraud_status } : {}) },
        ...(s.voucher_code ? { voucherCode: s.voucher_code } : {}),
        ...(KNOWN_METHODS.has((s.payment_method ?? "").toLowerCase()) ? {} : { notices: [METHOD_UNKNOWN_NOTICE] }),
        fingerprint: saleFingerprint(s),
      }),
    },
  });
  // [#113, #130] Belum dicocokkan sampai muncul di laporan settlement Midtrans harian (impor yang sama dengan web; dicocokkan per order_id).
  await createSettlementMatchTx(tx, { paymentId: payment.id, externalId, midtransOrderId: s.order_id, midtransTransactionId: s.midtrans_transaction_id!, grossAmount: s.gross_amount, paidAt });
  await writeAudit(tx, actor, {
    action: "payment.record", entityType: "Invoice", entityId: draft.id,
    summary: `Pembayaran ${rp(s.gross_amount)} dicatat pada ${issued.number} (checkout LMS · ${method})`,
    before: { paid: 0, balance: s.gross_amount },
    after: { paymentId: payment.id, externalId, orderId: s.order_id, amount: s.gross_amount, method, cashAccountId: acct.id, paid: after.paid, balance: after.balance, paymentStatus: after.status, ...(similar ? { duplicateOverride: { ofCashEntryId: similar.id, reason: overrideReason } } : {}) },
  });
  await closeOpenExceptionsTx(tx, { clientId: client.id, externalId, invoiceId: draft.id, resolvedById: ctx.resolvedById });
  await closeRawRejectionsTx(tx, { clientId: client.id, lmsTransactionId: s.lms_transaction_id, invoiceId: draft.id, resolvedById: ctx.resolvedById });
  await writeMachineAudit(tx, ctx.principal, auditEntry("integration.lms-sale.recorded", s, ctx, {
    invoiceId: draft.id, invoiceNumber: issued.number, paymentId: payment.id, amount: s.gross_amount, items: s.items.length, customerCreated: cust.created,
    programPeriod: linePeriods.map((p) => p.source), ...(cust.nameDiffers ? { customerNameDiffers: cust.nameDiffers } : {}),
  }));
  const recorded: LmsSaleResult = { status: 201, data: await buildResult(tx, draft.id, s, { invoice: true, payment: true, customer: cust.created }) };
  await ctx.afterSuccess?.(tx, recorded);
  return recorded;
}

/**
 * [LMS-R8, audit PR #15 T15-14] Penolakan MENTAH (`#bentuk`, `#kunci-ganda`) atas transaksi yang kini tercatat bukan lagi pekerjaan Finance: tutup otomatis (PROCESSED).
 * Cakupan: kunci baris `lms-tx:<id>#…` dan `lms-tx:<id>:r<n>#…`, serta `lms-raw:<sha>#…` yang badannya membawa `lms_transaction_id` = id ini; hanya kredensial yang sama.
 */
async function closeRawRejectionsTx(tx: Tx, i: { clientId: string; lmsTransactionId: number; invoiceId: string; resolvedById?: string | null }): Promise<number> {
  const id = String(i.lmsTransactionId);
  const r = await tx.integrationEvent.updateMany({
    where: {
      clientId: i.clientId, status: "OPEN", reason: { in: [...LMS_RAW_REASONS] },
      OR: [{ externalId: { startsWith: `lms-tx:${id}#` } }, { externalId: { startsWith: `lms-tx:${id}:r` } }, { externalId: { startsWith: "lms-raw:" }, requestBody: { path: ["lms_transaction_id"], equals: i.lmsTransactionId } }],
    },
    data: { status: "RESOLVED", resolvedAt: new Date(), resolvedById: i.resolvedById ?? null, resolution: "PROCESSED", invoiceId: i.invoiceId },
  });
  return r.count;
}

/** `payment_type` Midtrans yang dikenal FMS (label tetap); selain ini tetap DITERIMA (kontrak LMS C5) dan ditandai "metode tidak dikenal" (fixture C18). */
export const KNOWN_METHODS = new Set(["bank_transfer", "echannel", "qris", "gopay", "shopeepay", "credit_card", "cstore", "akulaku", "dana", "kredivo"]);
export const METHOD_UNKNOWN_NOTICE = "METODE_TIDAK_DIKENAL";

/** `payment_type` Midtrans apa adanya untuk label (C5): karakter di luar [A-Za-z0-9_.-] diganti "_"; kosong → "lainnya". */
const methodToken = (m: string | null) => (m ? m.replace(/[^A-Za-z0-9_.-]/g, "_").slice(0, 30) : "lainnya");

/** Deskripsi baris: `<judul> — Pembeli: <nama> — Akses: <mulai>–<akhir>` (akhir = hari terakhir masa akses). */
export function lineDescription(title: string, buyer: string, p: { programStart: string; programEnd: string }): string {
  return clip(`${title} — Pembeli: ${clip(buyer, MAX_NAME)} — Akses: ${formatDateCompact(p.programStart)}–${formatDateCompact(p.programEnd)}`, MAX_DESCRIPTION);
}

/**
 * Pelanggan = PEMBELI, kunci email (#111, #136 L-4) — DIPAKAI BERSAMA dengan pelanggan asal web utama (kunci `web-utama` + email), sehingga satu orang yang membeli di web
 * dan di LMS tetap satu pelanggan. Nama tidak ditimpa (selisih dicatat di audit); pelanggan arsip diaktifkan kembali.
 */
async function upsertBuyer(tx: Tx, actor: Actor, s: LmsSaleInput): Promise<{ customer: Customer; created: boolean; nameDiffers: { stored: string; received: string } | null }> {
  const email = s.buyer.email;
  await advisoryLock(tx, `web-customer:${email}`);
  const name = clip(s.buyer.name, MAX_NAME);
  const found = await tx.customer.findUnique({ where: { externalSource_externalRef: { externalSource: WEB_SOURCE, externalRef: email } } });
  if (found) {
    let customer = found;
    if (!found.isActive) {
      customer = await tx.customer.update({ where: { id: found.id }, data: { isActive: true, archivedAt: null } });
      await writeAudit(tx, actor, { action: "customer.unarchive", entityType: "Customer", entityId: found.id, summary: `Pelanggan ${found.name} diaktifkan kembali otomatis oleh penjualan checkout LMS`, before: { isActive: false }, after: { isActive: true } });
    }
    return { customer, created: false, nameDiffers: found.name === name ? null : { stored: found.name, received: name } };
  }
  const customer = await tx.customer.create({
    data: { name, normalizedName: normalizeName(name), cityKey: "", email, phone: null, internalNote: null, externalSource: WEB_SOURCE, externalRef: email, createdById: actor.userId },
  });
  await writeAudit(tx, actor, { action: "customer.create", entityType: "Customer", entityId: customer.id, summary: `Pelanggan ${customer.name} dibuat dari penjualan checkout LMS`, after: { name: customer.name, email, source: "lms_checkout" } });
  return { customer, created: true, nameDiffers: null };
}

function auditEntry(action: string, s: LmsSaleInput, ctx: LmsProcessContext, extra: Record<string, unknown> & { invoiceId?: string }) {
  const { invoiceId, ...rest } = extra;
  return {
    action, entityType: "Invoice", entityId: invoiceId ?? null,
    summary: `Penjualan LMS ${lmsExternalId(s)} (order ${s.order_id})${action.endsWith(".duplicate") ? " — kiriman ulang, tidak dicatat dua kali" : ""}`,
    after: { requestId: ctx.principal.requestId, lmsTransactionId: s.lms_transaction_id, orderId: s.order_id, invoiceId: invoiceId ?? null, via: ctx.via ?? "machine", ...rest },
  };
}

// ───────────────────────────── Pintu masuk mesin ─────────────────────────────

/** Sumber pengecualian LMS untuk `recordIntegrationException` (katalog LMS, kunci invoice LMS). */
export const lmsExceptionSource = (s: Pick<LmsSaleInput, "lms_transaction_id">) => ({
  reasonOf: (e: AppError) => {
    const r = e.extra?.reason;
    return (e.status === 409 || e.status === 422) && isLmsExceptionReason(r) ? r : null;
  },
  label: (r: string) => (isLmsExceptionReason(r) ? LMS_EXCEPTION_REASONS[r].label : r),
  invoiceKey: { externalSource: LMS_SOURCE, externalRef: lmsInvoiceRef(s) },
});

function idsFromRaw(raw: string): { orderId: string | null; lmsTransactionId: number | null } {
  try {
    const j = JSON.parse(raw) as { order_id?: unknown; lms_transaction_id?: unknown };
    return { orderId: typeof j.order_id === "string" ? clip(j.order_id, 200) : null, lmsTransactionId: typeof j.lms_transaction_id === "number" && Number.isSafeInteger(j.lms_transaction_id) ? j.lms_transaction_id : null };
  } catch {
    return { orderId: null, lmsTransactionId: null };
  }
}

async function auditRejected(principal: MachinePrincipal, ids: { orderId: string | null; lmsTransactionId: number | null }, e: unknown): Promise<void> {
  try {
    if (!(e instanceof AppError) && !(e instanceof ZodError)) return;
    const fe = e instanceof ZodError ? zodFieldErrors(e) : e.fieldErrors;
    await writeMachineAudit(prisma, principal, {
      action: "integration.lms-sale.rejected", entityType: "Invoice", entityId: null,
      summary: `Penjualan LMS ${ids.lmsTransactionId ?? "(tanpa id)"} ditolak: ${e instanceof AppError ? (typeof e.extra?.reason === "string" ? e.extra.reason : e.code) : "bentuk data tidak valid"}`,
      after: {
        requestId: principal.requestId, lmsTransactionId: ids.lmsTransactionId, orderId: ids.orderId, code: e instanceof AppError ? e.code : "VALIDATION",
        reason: e instanceof AppError ? e.extra?.reason ?? null : null, message: e instanceof AppError ? e.message : "Isi permintaan tidak sesuai skema", ...(fe ? { fieldErrors: fe } : {}),
      },
    });
  } catch (err) {
    console.error("[integration] gagal mencatat audit penolakan LMS:", err);
  }
}

/** Bersihkan penanda internal sebelum dikirim (`lms` dan daftar kode tetap di audit). */
const publicError = (e: unknown): unknown => {
  if (!(e instanceof AppError) || e.extra?.lms === undefined) return e;
  const { lms: _lms, ...extra } = e.extra;
  void _lms;
  return new AppError(e.code, e.message, e.fieldErrors, extra);
};

/**
 * Pintu masuk endpoint mesin: parse → kunci idempotensi harus `lms-tx:<lms_transaction_id>[:r<n>]` dari badan (selain itu 400) → proses. Penolakan bisnis dicatat
 * di audit + kotak Pengecualian (katalog LMS), lalu dilempar dalam bentuk LMS.
 */
export async function receiveLmsSale(principal: MachinePrincipal, req: { idempotencyKey: string; rawBody: string; parse: () => LmsSaleInput }): Promise<LmsSaleResult> {
  let s: LmsSaleInput;
  try {
    s = req.parse();
  } catch (e) {
    await auditRejected(principal, idsFromRaw(req.rawBody), e);
    // [LMS-R2, T15-2] Penjualan yang sudah dibayar tetapi kirimannya gagal bentuk tidak boleh hanya tercatat di audit: kotak Pengecualian (badan mentah, retensi #120).
    if (e instanceof ZodError || e instanceof AppError) {
      const message = e instanceof ZodError ? `Kiriman tidak sesuai bentuk kontrak: ${Object.entries(zodFieldErrors(e)).slice(0, 5).map(([k, v]) => `${k}: ${v}`).join("; ")}` : e.message;
      await recordLmsRawRejection(principal, { reason: "PAYLOAD_INVALID", message, rawBody: req.rawBody, idempotencyKey: req.idempotencyKey });
    }
    throw e;
  }
  const key = parseLmsIdempotencyKey(req.idempotencyKey);
  if (!key || key.transactionId !== String(s.lms_transaction_id)) {
    const e = new AppError("BAD_REQUEST", `Idempotency-Key harus lms-tx:${s.lms_transaction_id} atau lms-tx:${s.lms_transaction_id}:r<n> (sesuai lms_transaction_id di badan).`, undefined, { reason: "IDEMPOTENCY_KEY_INVALID" });
    await auditRejected(principal, { orderId: s.order_id, lmsTransactionId: s.lms_transaction_id }, e);
    throw e;
  }
  try {
    return await processLmsSale(prisma, s, { principal });
  } catch (e) {
    await auditRejected(principal, { orderId: s.order_id, lmsTransactionId: s.lms_transaction_id }, e);
    // [LMS-R8, audit PR #15 T15-13] 409 atas penjualan yang SUDAH berkwitansi bukan pekerjaan Finance: uangnya sudah tercatat. Tidak boleh membuka ulang baris
    // Pengecualian penjualan itu (yang sudah RESOLVED) dan tidak menghalangi tutup buku → hanya catatan informasi (audit), tampil di halaman Pengecualian.
    if (e instanceof AppError && e.extra?.reason === "LMS_TRANSACTION_CONFLICT") {
      const inv = await prisma.invoice.findUnique({ where: { externalSource_externalRef: { externalSource: LMS_SOURCE, externalRef: lmsInvoiceRef(s) } }, select: { id: true } });
      if (inv) {
        await recordLmsInfo(principal, { kind: "CONFLICT_ON_RECORDED", lmsTransactionId: s.lms_transaction_id, orderId: s.order_id, invoiceId: inv.id, message: e.message });
        throw publicError(e);
      }
    }
    if (e instanceof AppError) {
      await recordIntegrationException(prisma, {
        clientId: principal.clientId, requestId: principal.requestId, externalId: lmsExternalId(s), orderId: s.order_id, requestBody: s, error: e, source: lmsExceptionSource(s),
      });
    }
    throw publicError(e);
  }
}

// ───────────────────────────── Catatan informasi atas penjualan yang sudah berkwitansi (LMS-R8, T15-13/T15-14) ─────────────────────────────

export const LMS_INFO_ACTION = "integration.lms-sale.info";
export type LmsInfoKind = "CONFLICT_ON_RECORDED" | "RAW_REJECTION_ON_RECORDED";
const LMS_INFO_LABEL: Record<LmsInfoKind, string> = {
  CONFLICT_ON_RECORDED: "Kiriman berbeda isi untuk penjualan yang sudah tercatat",
  RAW_REJECTION_ON_RECORDED: "Kiriman rusak/berulang untuk penjualan yang sudah tercatat",
};

/** Catatan informasi (bukan baris Pengecualian, tidak menghalangi tutup buku): kiriman LMS ditolak padahal penjualannya sudah berkwitansi. Tidak pernah melempar. */
async function recordLmsInfo(principal: MachinePrincipal, i: { kind: LmsInfoKind; lmsTransactionId: number | null; orderId: string | null; invoiceId: string; message: string }): Promise<void> {
  try {
    await writeMachineAudit(prisma, principal, {
      action: LMS_INFO_ACTION, entityType: "Invoice", entityId: i.invoiceId,
      summary: `Penjualan LMS ${i.lmsTransactionId ?? "(tanpa id)"}: ${LMS_INFO_LABEL[i.kind]} (informasi)`,
      after: { requestId: principal.requestId, kind: i.kind, lmsTransactionId: i.lmsTransactionId, orderId: i.orderId, message: i.message.slice(0, 2_000) },
    });
  } catch (err) {
    console.error("[integration] gagal mencatat informasi LMS:", err);
  }
}

export interface LmsInfoEvent { id: string; at: string; kind: LmsInfoKind; label: string; lmsTransactionId: number | null; orderId: string | null; invoiceId: string | null; receiptNumber: string | null; message: string }

/** Catatan informasi LMS terbaru (90 hari). Hanya membaca; pemegang `integration:exceptions`. */
export async function listLmsInfoEvents(actor: Actor, opts: { limit?: number } = {}): Promise<LmsInfoEvent[]> {
  assertCan(actor, "integration:exceptions");
  const rows = await prisma.auditLog.findMany({
    where: { action: LMS_INFO_ACTION, createdAt: { gte: new Date(Date.now() - 90 * 86_400_000) } }, orderBy: { createdAt: "desc" }, take: opts.limit ?? 50,
  });
  const ids = [...new Set(rows.map((r) => r.entityId).filter((x): x is string => !!x))];
  const invs = ids.length ? await prisma.invoice.findMany({ where: { id: { in: ids } }, select: { id: true, number: true } }) : [];
  const num = new Map(invs.map((x) => [x.id, x.number]));
  return rows.map((r) => {
    const a = (r.after ?? {}) as { kind?: LmsInfoKind; lmsTransactionId?: number | null; orderId?: string | null; message?: string };
    const kind = a.kind ?? "CONFLICT_ON_RECORDED";
    return {
      id: String(r.id), at: r.createdAt.toISOString(), kind, label: LMS_INFO_LABEL[kind] ?? kind, lmsTransactionId: a.lmsTransactionId ?? null, orderId: a.orderId ?? null,
      invoiceId: r.entityId, receiptNumber: r.entityId ? num.get(r.entityId) ?? null : null, message: a.message ?? "",
    };
  });
}

// ───────────────────────────── Daftar catatan penjualan LMS yang DITERIMA (fixture C18) ─────────────────────────────

export interface LmsSaleNotice { invoiceId: string; receiptNumber: string; paymentDate: string; orderId: string; method: string; amount: number; notices: string[] }

/**
 * Penjualan LMS yang DITERIMA tetapi perlu dilihat Finance (bukan penolakan, tidak menghalangi tutup buku): saat ini "metode tidak dikenal" (`payment_type` Midtrans di luar
 * daftar label FMS; kontrak LMS C5: tidak ditolak). Hanya membaca; tampil di halaman Pengecualian integrasi. Pemegang izin `integration:exceptions`.
 */
export async function listLmsSaleNotices(actor: Actor, opts: { limit?: number } = {}): Promise<LmsSaleNotice[]> {
  assertCan(actor, "integration:exceptions");
  const rows = await prisma.payment.findMany({
    where: { externalSource: LMS_SOURCE, entryType: "PAYMENT", externalMeta: { path: ["notices"], array_contains: [METHOD_UNKNOWN_NOTICE] } },
    include: { invoice: { select: { number: true } } }, orderBy: [{ paymentDate: "desc" }, { createdAt: "desc" }], take: opts.limit ?? 50,
  });
  return rows.map((p) => {
    const meta = (p.externalMeta ?? {}) as { notices?: string[]; method?: string | null; midtrans?: { orderId?: string } };
    return {
      invoiceId: p.invoiceId, receiptNumber: p.invoice.number ?? "", paymentDate: dateToIso(p.paymentDate), orderId: meta.midtrans?.orderId ?? p.externalRef ?? "",
      method: meta.method ?? "(kosong)", amount: Number(p.amount), notices: meta.notices ?? [],
    };
  });
}

// ───────────────────────────── Penolakan atas badan MENTAH → kotak Pengecualian (LMS-R2, audit PR #15 T15-2) ─────────────────────────────

const RAW_SUFFIX: Record<string, string> = { PAYLOAD_INVALID: "bentuk", IDEMPOTENCY_KEY_REUSED: "kunci-ganda" };
const RAW_TEXT_MAX = 4_000;
const LONE = /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/g;
/** Teks aman untuk JSONB: tanpa NUL, surrogate tunggal diganti U+FFFD. */
const safeText = (v: string) => v.replace(/\u0000/g, "").replace(LONE, "\uFFFD");
function sanitize(v: unknown, depth = 0): unknown {
  if (typeof v === "string") return safeText(v).slice(0, 5_000);
  if (depth > 6) return null;
  if (Array.isArray(v)) return v.slice(0, 60).map((x) => sanitize(x, depth + 1));
  if (v && typeof v === "object") return Object.fromEntries(Object.entries(v as Record<string, unknown>).slice(0, 60).map(([k, x]) => [safeText(k).slice(0, 100), sanitize(x, depth + 1)]));
  return v;
}

/**
 * Catat penolakan yang terjadi SEBELUM penjualan lolos skema (bentuk data, kunci idempotensi dipakai ulang dengan isi beda) ke kotak Pengecualian
 * bersumber LMS. Badan disimpan apa adanya bila JSON objek (ditandai `_lms: true`, data pribadi `buyer`/`company` ikut retensi #120), selain itu hanya potongan teks awal
 * (`_rawText`, juga dikaburkan oleh retensi). Kunci baris: `<kunci idempotensi atau lms-raw:<sha>>#<jenis>` — tidak menimpa pengecualian bisnis transaksi yang sama.
 * Tidak dapat diproses ulang (`LMS_RAW_REASONS`): Finance mencatat manual lalu Tandai selesai. Tidak pernah melempar.
 */
export async function recordLmsRawRejection(principal: MachinePrincipal, r: { reason: "PAYLOAD_INVALID" | "IDEMPOTENCY_KEY_REUSED"; message: string; rawBody: string; idempotencyKey: string }): Promise<void> {
  try {
    let parsed: unknown = null;
    try { parsed = JSON.parse(r.rawBody); } catch { parsed = null; }
    const obj = parsed && typeof parsed === "object" && !Array.isArray(parsed) ? (sanitize(parsed) as Record<string, unknown>) : null;
    const body = obj ? { ...obj, _lms: true } : { _lms: true, _rawText: safeText(r.rawBody.slice(0, RAW_TEXT_MAX)) };
    const keyOk = /^lms-tx:[1-9][0-9]{0,17}(:r[1-9][0-9]{0,5})?$/.test(r.idempotencyKey);
    const base = keyOk ? r.idempotencyKey : `lms-raw:${createHash("sha256").update(r.rawBody).digest("hex").slice(0, 16)}`;
    const orderId = typeof obj?.order_id === "string" && obj.order_id.trim() ? clip(obj.order_id.trim(), 100) : "(tidak terbaca)";
    // [LMS-R8, T15-14] Transaksi yang SUDAH berkwitansi: penolakan mentah hanya informasi (uang sudah tercatat), bukan baris kotak.
    const txId = parseLmsIdempotencyKey(r.idempotencyKey)?.transactionId ?? (typeof obj?.lms_transaction_id === "number" && Number.isSafeInteger(obj.lms_transaction_id) && obj.lms_transaction_id > 0 ? String(obj.lms_transaction_id) : null);
    if (txId) {
      const inv = await prisma.invoice.findUnique({ where: { externalSource_externalRef: { externalSource: LMS_SOURCE, externalRef: txId } }, select: { id: true } });
      if (inv) {
        await recordLmsInfo(principal, { kind: "RAW_REJECTION_ON_RECORDED", lmsTransactionId: Number(txId), orderId: orderId === "(tidak terbaca)" ? null : orderId, invoiceId: inv.id, message: r.message });
        return;
      }
    }
    const error = new AppError("VALIDATION", r.message.slice(0, 2_000), undefined, { reason: r.reason });
    await recordIntegrationException(prisma, {
      clientId: principal.clientId, requestId: principal.requestId, externalId: `${base}#${RAW_SUFFIX[r.reason]}`, orderId, requestBody: body, error,
      source: {
        reasonOf: () => r.reason, label: (x) => (isLmsExceptionReason(x) ? LMS_EXCEPTION_REASONS[x].label : x),
        invoiceKey: { externalSource: LMS_SOURCE, externalRef: typeof obj?.lms_transaction_id === "number" ? String(obj.lms_transaction_id) : "-" },
      },
    });
  } catch (err) {
    console.error("[integration] gagal mencatat penolakan mentah LMS:", err);
  }
}
