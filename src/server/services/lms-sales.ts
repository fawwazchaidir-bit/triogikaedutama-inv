import "server-only";
import { createHash } from "node:crypto";
import { Prisma, type ApiClient, type Product, type PrismaClient } from "@prisma/client";
import { prisma, type Tx } from "../db";
import { env } from "../env";
import { AppError } from "../errors";
import type { Actor } from "../actor";
import { writeAudit } from "../audit";
import { dateToIso, isoToDate, toJson } from "../json";
import type { MachinePrincipal } from "../integration/machine-route";
import { writeMachineAudit } from "../integration/audit";
import { actorForSystemUser, systemUserForActingTx } from "./integration-system-user";
import { findSimilarReceipts, lockReceiptDup } from "./receipt-dup";
import { requireMoneyAccount, shareLockCashAccount } from "./cash-accounts";
import { insertPaymentRowTx } from "./payments";
import { getBooksLock } from "./books-lock";
import { loadSettingsRow } from "./settings";
import { isClearingAccount, notClearingMessage } from "./integration-clearing-accounts";
import { createDraftTx, issueInvoiceTx } from "./invoices";
import { peekNextInvoiceNumber } from "./numbering";
import { createSettlementMatchTx } from "./integration-settlement";
import { clip, invoiceLineDescription, paymentMethodLabel, translateKnownError } from "./participant-payments";
import { invoiceInputSchema } from "@/lib/validation/invoice";
import { normalizeName } from "@/lib/validation/common";
import { todayIso } from "@/lib/format";
import {
  LMS_FLAG_LABELS, LMS_NUMBER_SERIES, LMS_PRODUCT_PREFIX, LMS_SOURCE, checkLmsSale, idempotencyKeyMatches, lmsFingerprint, lmsFlags, npwpDigits,
  type ItemPeriod, type LmsFlag, type LmsSaleInput,
} from "@/lib/integration/lms-sales";

/**
 * ═══════════ PENJUALAN CHECKOUT LMS → KWITANSI LUNAS ═══════════
 * Lapisan penerjemah tipis di atas mesin integrasi PR #7 (#133). Satu penjualan = SATU transaksi basis data: pelanggan, invoice terbit seri `KW-LMS-`,
 * pembayaran penuh ke akun penampung, baris pencocokan settlement, audit. Gagal di langkah mana pun = tidak ada yang tersimpan.
 *
 * Kunci alami: (`lms-sales`, `lms_transaction_id`) pada invoice DAN pembayaran (unik di DB). Jawaban:
 *   201 kwitansi baru · 200 sudah ada dengan isi sama · 409 `LMS_TRANSACTION_CONFLICT` sudah ada dengan isi berbeda · 422 ber-`reason`.
 * Selain konflik itu, penolakan bisnis TIDAK PERNAH 409: pengirim LMS mengulang 409 lain secara otomatis, padahal jawaban 4xx diputar ulang 7 hari.
 * Produk `EL-…` dibuat manusia di menu Produk; integrasi hanya membacanya. Data pembeli tidak pernah masuk log, pesan galat, atau audit mesin.
 */

const TX_OPTIONS = { maxWait: 10_000, timeout: 30_000 } as const;
const CONFLICT = "LMS_TRANSACTION_CONFLICT";

export interface LmsSaleData {
  receipt_number: string;
  invoice_id: string;
  total: number;
  tax: number;
  payment_date: string;
  flags: LmsFlag[];
}
export interface LmsSaleResult { status: 200 | 201; data: LmsSaleData }

export interface LmsContext {
  principal: MachinePrincipal;
  /** Jam acuan (bawaan: sekarang). Hanya untuk pengujian. */
  now?: Date;
}

const reject = (reason: string, message: string, fieldErrors?: Record<string, string>) => new AppError("VALIDATION", message, fieldErrors, { reason });
/** `code` ikut diisi: pengirim LMS mengenali konflik dari `error.code`, sementara kontrak dan fixture memakai `error.reason`. */
const transactionConflict = () =>
  new AppError("CONFLICT", "Kwitansi untuk lms_transaction_id ini sudah ada dengan isi berbeda.", undefined, { code: CONFLICT, reason: CONFLICT });
const keyMismatch = () =>
  new AppError("BAD_REQUEST", "Idempotency-Key harus lms-tx:<lms_transaction_id> (boleh berakhiran :r<n>) sesuai isi permintaan.", undefined, {
    code: "IDEMPOTENCY_KEY_INVALID", reason: "IDEMPOTENCY_KEY_INVALID",
  });

/** Terjemahkan galat mesin di bawahnya ke katalog `reason` LMS. Galat tak dikenal dikembalikan apa adanya (500, diulang pengirim). */
function toLmsError(e: unknown): unknown {
  const err = translateKnownError(e) ?? e;
  if (!(err instanceof AppError)) return err;
  const reason = typeof err.extra?.reason === "string" ? err.extra.reason : null;
  if (reason === CONFLICT) return err;
  if (reason === "BOOKS_CLOSED") return reject("PERIOD_CLOSED", "Buku sudah ditutup untuk tanggal pembayaran ini. Buka kembali periodenya di FMS lalu kirim ulang.");
  if (reason === "PROGRAM_PERIOD_REQUIRED" || reason === "PROGRAM_PERIOD_INVALID") return reject("ACCESS_PERIOD_INVALID", err.message);
  if (err.status === 409) return reject(reason ?? "REJECTED", err.message, err.fieldErrors);
  return err;
}

const advisoryLock = (tx: Tx, key: string) => tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${key}, 0))`;

// ───────────────────────────── Pelanggan ─────────────────────────────

const byRef = (tx: Tx, externalSource: string, externalRef: string) =>
  tx.customer.findUnique({ where: { externalSource_externalRef: { externalSource, externalRef } } });

async function reactivate(tx: Tx, actor: Actor, c: { id: string; name: string; isActive: boolean }): Promise<string> {
  if (!c.isActive) {
    await tx.customer.update({ where: { id: c.id }, data: { isActive: true, archivedAt: null } });
    await writeAudit(tx, actor, {
      action: "customer.unarchive", entityType: "Customer", entityId: c.id,
      summary: `Pelanggan ${c.name} diaktifkan kembali otomatis oleh integrasi LMS`, before: { isActive: false }, after: { isActive: true },
    });
  }
  return c.id;
}

async function createCustomer(
  tx: Tx, actor: Actor, externalRef: string, data: { name: string; email: string; contactName?: string; npwp?: string | null },
): Promise<string> {
  const c = await tx.customer.create({
    data: { ...data, normalizedName: normalizeName(data.name), cityKey: "", externalSource: LMS_SOURCE, externalRef, createdById: actor.userId },
  });
  await writeAudit(tx, actor, { action: "customer.create", entityType: "Customer", entityId: c.id, summary: `Pelanggan ${c.name} dibuat dari penjualan LMS`, after: { name: c.name, source: LMS_SOURCE } });
  return c.id;
}

/**
 * Perusahaan: NPWP (termasuk pelanggan yang dibuat manual); tanpa NPWP lengkap: pasangan nama perusahaan + email pembeli, agar dua perusahaan bernama sama
 * tidak tergabung. Individu: email, memakai ulang pelanggan web utama beremail sama (#111). Data pelanggan yang sudah ada tidak ditimpa.
 */
async function resolveCustomer(tx: Tx, actor: Actor, input: LmsSaleInput): Promise<string> {
  const { email } = input.buyer;
  const company = input.company?.is_company_paid && input.company.name ? { name: clip(input.company.name, 160), npwp: input.company.npwp } : null;
  if (!company) {
    await advisoryLock(tx, `web-customer:${email}`); // kunci yang SAMA dengan jalur web utama
    const found = (await byRef(tx, LMS_SOURCE, email)) ?? (await byRef(tx, "web-utama", email));
    return found ? reactivate(tx, actor, found) : createCustomer(tx, actor, email, { name: clip(input.buyer.name, 160), email });
  }
  const digits = npwpDigits(company.npwp);
  const ref = digits ? `npwp:${digits}` : `co:${createHash("sha256").update(`${normalizeName(company.name)}|${email}`).digest("hex")}`;
  await advisoryLock(tx, `lms-customer:${ref}`);
  let found = await byRef(tx, LMS_SOURCE, ref);
  if (!found && digits) {
    const rows = await tx.$queryRaw<{ id: string }[]>`
      SELECT "id" FROM customers WHERE regexp_replace(COALESCE("npwp", ''), '[^0-9]', '', 'g') = ${digits}
      ORDER BY "isActive" DESC, "createdAt" ASC, "id" ASC LIMIT 1`;
    if (rows[0]) found = await tx.customer.findUnique({ where: { id: rows[0].id } });
  }
  if (found) return reactivate(tx, actor, found);
  return createCustomer(tx, actor, ref, { name: company.name, email, contactName: clip(input.buyer.name, 160), npwp: company.npwp ? clip(company.npwp, 30) : null });
}

// ───────────────────────────── Pra-cek ─────────────────────────────

async function assertNonPkp(tx: Tx): Promise<void> {
  const s = await tx.companySettings.findUnique({ where: { id: 1 }, select: { isPkp: true } });
  if (s?.isPkp) {
    throw reject("TAX_PROFILE_MISMATCH", "Pengaturan perusahaan menandai lembaga sebagai PKP, sedangkan penjualan LMS dicatat tanpa PPN (#110, #129). Periksa profil pajak di FMS.");
  }
}

async function precheckAccount(tx: Tx, client: ApiClient, paidDate: string, date: string): Promise<{ id: string; name: string }> {
  const notConfigured = (m: string) => reject("ACCOUNT_NOT_CONFIGURED", m);
  if (!client.receivingCashAccountId) throw notConfigured("Akun penerima pembayaran untuk kredensial LMS belum diatur (Pengaturan → Integrasi).");
  await shareLockCashAccount(tx, client.receivingCashAccountId);
  const account = await tx.cashAccount.findUnique({ where: { id: client.receivingCashAccountId } });
  if (!account || !account.isActive) throw notConfigured("Akun penerima pembayaran kredensial LMS tidak ditemukan atau tidak aktif (Pengaturan → Integrasi).");
  if (!(await isClearingAccount(tx, account.id))) throw notConfigured(notClearingMessage(account.name, "process"));
  if (client.goLiveDate && paidDate < dateToIso(client.goLiveDate)) {
    throw reject("BEFORE_START_DATE", `Pembayaran bertanggal ${paidDate} sebelum tanggal go-live kredensial LMS (${dateToIso(client.goLiveDate)}).`);
  }
  const lock = await getBooksLock(tx);
  if (lock && date <= lock) throw reject("PERIOD_CLOSED", `Buku sudah ditutup sampai ${lock}: penjualan bertanggal ${date} tidak dapat dicatat.`);
  const opening = dateToIso(account.openingDate);
  if (date <= opening) throw reject("ACCOUNT_OPENING_DATE", `Tanggal pembayaran (${date}) sama dengan atau sebelum saldo awal akun penerima "${account.name}" (${opening}).`);
  return { id: account.id, name: account.name };
}

/** Semua kode harus produk e-learning aktif yang diakui sepanjang program. Integrasi tidak membuat atau mengubah produk. */
async function resolveProducts(tx: Tx, input: LmsSaleInput): Promise<Product[]> {
  const codes = input.items.map((i) => (i.product_code ?? "").toUpperCase());
  const found = new Map((await tx.product.findMany({ where: { code: { in: codes } } })).map((p) => [p.code, p]));
  return codes.map((code, n) => {
    const p = found.get(code);
    if (!code.startsWith(LMS_PRODUCT_PREFIX) || !p || !p.isActive) {
      const shown = /^[A-Z0-9_.-]{1,60}$/.test(code) ? ` "${code}"` : "";
      throw reject("PRODUCT_CODE_UNKNOWN", `Item ${n + 1}: kode produk${shown} tidak ada atau tidak aktif di FMS. Buat produk ${LMS_PRODUCT_PREFIX}… di menu Produk lalu kirim ulang.`);
    }
    if (p.revenueRecognition !== "PROGRAM") {
      throw reject("PRODUCT_NOT_PROGRAM", `Item ${n + 1}: produk ${p.code} bertanda "diakui saat terbit", padahal penjualan LMS diakui sepanjang masa akses. Ubah cara pengakuannya di menu Produk.`);
    }
    return p;
  });
}

// ───────────────────────────── Pemrosesan ─────────────────────────────

interface Prepared { input: LmsSaleInput; paidDate: string; periods: ItemPeriod[]; fingerprint: string; flags: LmsFlag[] }

const existingPayment = (db: Pick<PrismaClient, "payment">, lmsTransactionId: number) =>
  db.payment.findUnique({
    where: { externalSource_externalRef: { externalSource: LMS_SOURCE, externalRef: String(lmsTransactionId) } },
    include: { invoice: { select: { number: true, totalAmount: true, taxAmount: true } } },
  });
type Existing = NonNullable<Awaited<ReturnType<typeof existingPayment>>>;

/** Penjualan sudah tercatat: isi sama → 200 dengan kwitansi yang sama; berbeda → 409. */
function duplicateResult(row: Existing, fingerprint: string): LmsSaleResult {
  const meta = (row.externalMeta ?? {}) as { fingerprint?: unknown; flags?: unknown };
  if (meta.fingerprint !== fingerprint) throw transactionConflict();
  return {
    status: 200,
    data: {
      receipt_number: row.invoice.number!, invoice_id: row.invoiceId, total: Number(row.invoice.totalAmount), tax: Number(row.invoice.taxAmount),
      payment_date: dateToIso(row.paymentDate), flags: Array.isArray(meta.flags) ? (meta.flags as LmsFlag[]) : [],
    },
  };
}

const machineAudit = (ctx: LmsContext, action: string, lmsTransactionId: number | null, summary: string, after: Record<string, unknown>, invoiceId: string | null = null) => ({
  action: `integration.lms-sales.${action}`, entityType: "Invoice", entityId: invoiceId,
  summary: `Penjualan LMS ${lmsTransactionId ?? "(tanpa ID)"} ${summary}`,
  after: { requestId: ctx.principal.requestId, lmsTransactionId, ...after },
});

async function processInTx(tx: Tx, p: Prepared, ctx: LmsContext): Promise<LmsSaleResult> {
  const { input } = p;
  const id = input.lms_transaction_id;
  const externalRef = String(id);
  const today = todayIso(env().APP_TIMEZONE, ctx.now ?? new Date());
  // Selisih jam ≤ 5 menit di sekitar tengah malam bisa menghasilkan tanggal esok; pembukuan tidak pernah bertanggal masa depan.
  const date = p.paidDate > today ? today : p.paidDate;

  await advisoryLock(tx, `lms-tx:${id}`);
  const client = await tx.apiClient.findUnique({ where: { id: ctx.principal.clientId } });
  if (!client || !client.isActive) throw reject("CLIENT_INACTIVE", "Kredensial integrasi tidak ditemukan atau sudah dicabut.");

  const existing = await existingPayment(tx, id);
  if (existing) {
    const dup = duplicateResult(existing, p.fingerprint);
    await writeMachineAudit(tx, ctx.principal, machineAudit(ctx, "duplicate", id, "sudah tercatat", { receiptNumber: dup.data.receipt_number, paymentId: existing.id }, existing.invoiceId));
    return dup;
  }

  const systemUser = await systemUserForActingTx(tx, client);
  const actor = actorForSystemUser(systemUser, { ip: ctx.principal.ip, userAgent: ctx.principal.userAgent });
  await assertNonPkp(tx);
  const account = await precheckAccount(tx, client, p.paidDate, date);
  const products = await resolveProducts(tx, input);
  if (!(await loadSettingsRow(tx)).invoiceNumberConfirmedAt) {
    throw reject("NUMBERING_NOT_CONFIRMED", "Nomor awal invoice belum dikonfirmasi Administrator (Pengaturan → Penomoran).");
  }
  const next = await peekNextInvoiceNumber(tx, LMS_NUMBER_SERIES, date);
  if (next.taken) throw reject("NUMBER_COLLISION", `Nomor kwitansi berikutnya (${next.number}) sudah dipakai invoice lain. Administrator perlu memeriksa penomoran.`);

  const customerId = await resolveCustomer(tx, actor, input);
  const method = input.payment_method ?? "";
  const label = method === "manual" ? "Pelunasan manual LMS" : paymentMethodLabel(method || "tidak diketahui");
  const draft = await createDraftTx(tx, actor, invoiceInputSchema.parse({
    customerId, invoiceDate: date, paymentMethod: label, paymentTermDays: 0, dueDateBasis: "CALENDAR_DAYS",
    reference: clip(input.order_id, 120), remark: null,
    internalNote: p.flags.length ? `Perlu ditinjau: ${p.flags.map((f) => LMS_FLAG_LABELS[f]).join("; ")}` : null,
    bankAccountId: null,
    lines: input.items.map((item, n) => ({
      productId: products[n]!.id,
      description: invoiceLineDescription(item.title, input.buyer.name, p.periods[n]!.programStart, p.periods[n]!.programEnd),
      quantity: 1, unit: products[n]!.unit, unitPrice: item.list_price, discount: item.discount, taxConfigId: null,
      programStart: p.periods[n]!.programStart, programEnd: p.periods[n]!.programEnd,
    })),
    extraDiscount: 0, transport: 0, admin: 0, downPayment: 0,
  }), { externalSource: LMS_SOURCE, externalRef, auditAfter: { orderId: input.order_id } });
  if (draft.totalAmount !== input.gross_amount) throw reject("AMOUNT_MISMATCH", `Total invoice (${draft.totalAmount}) tidak sama dengan gross_amount (${input.gross_amount}).`);
  const issued = await issueInvoiceTx(tx, actor, draft.id, {}, { series: LMS_NUMBER_SERIES });

  const amount = input.gross_amount;
  const acct = await requireMoneyAccount(tx, account.id, date, { noun: "penerimaan penjualan LMS" });
  await lockReceiptDup(tx, acct.id, amount);
  const similar = (await findSimilarReceipts(tx, { accountId: acct.id, date, cash: amount, entries: true, payments: false }))[0] ?? null;
  const reference = clip(input.midtrans_transaction_id ?? input.order_id, 120);
  const { payment } = await insertPaymentRowTx(tx, {
    invoiceId: draft.id, settled: amount,
    data: {
      paymentDate: isoToDate(date), amount: BigInt(amount), withholdingAmount: 0n, method: label, reference,
      note: `Penjualan checkout LMS — pesanan ${input.order_id}`, isDownPayment: false, proofFileId: null, requestKey: null, requestHash: null,
      duplicateOverrideReason: similar ? `AUTO: penjualan LMS terverifikasi ${reference}; mirip entri kas ${similar.id}` : null,
      cashAccountId: acct.id, recordedById: systemUser.id, externalSource: LMS_SOURCE, externalRef,
      externalMeta: toJson({
        fingerprint: p.fingerprint, flags: p.flags, paidAt: input.paid_at, grossAmount: amount, method: input.payment_method, orderId: input.order_id,
        midtransTransactionId: input.midtrans_transaction_id, voucherCode: input.voucher_code,
        items: input.items.map((i) => ({ productCode: i.product_code, lmsCourseId: i.lms_course_id, listPrice: i.list_price, discount: i.discount, netAmount: i.net_amount })),
      }),
    },
  });
  // Pelunasan manual tidak punya transaksi Midtrans: tidak ada yang bisa dicocokkan dengan laporan settlement (ditandai pada kwitansinya).
  if (input.midtrans_transaction_id) {
    await createSettlementMatchTx(tx, {
      paymentId: payment.id, externalId: externalRef, midtransOrderId: input.order_id, midtransTransactionId: input.midtrans_transaction_id,
      grossAmount: amount, paidAt: new Date(input.paid_at),
    });
  }
  await writeAudit(tx, actor, {
    action: "payment.record", entityType: "Invoice", entityId: draft.id,
    summary: `Pembayaran penuh dicatat pada kwitansi ${issued.number} (LMS · ${label})`,
    after: { paymentId: payment.id, lmsTransactionId: id, amount, method: label, reference, cashAccountId: acct.id, ...(similar ? { duplicateOverride: { ofCashEntryId: similar.id } } : {}) },
  });
  await writeMachineAudit(tx, ctx.principal, machineAudit(ctx, "recorded", id, "dicatat", { receiptNumber: issued.number, paymentId: payment.id, flags: p.flags }, draft.id));
  return { status: 201, data: { receipt_number: issued.number, invoice_id: draft.id, total: issued.totalAmount, tax: issued.taxAmount, payment_date: date, flags: p.flags } };
}

const uniqueTarget = (e: unknown): string | null => {
  if (!(e instanceof Prisma.PrismaClientKnownRequestError) || e.code !== "P2002") return null;
  const t = e.meta?.target;
  return `${String(e.meta?.modelName ?? "")}:${Array.isArray(t) ? t.join(",") : String(t ?? "")}`;
};

export async function processLmsSale(db: PrismaClient, input: LmsSaleInput, ctx: LmsContext): Promise<LmsSaleResult> {
  const tz = env().APP_TIMEZONE;
  const rules = checkLmsSale(input, tz, ctx.now ?? new Date());
  if (!rules.ok) throw reject(rules.violation.reason, rules.violation.message);
  const prepared: Prepared = { input, paidDate: rules.paidDate, periods: rules.periods, fingerprint: lmsFingerprint(input, tz), flags: lmsFlags(input) };
  try {
    return await db.$transaction((tx) => processInTx(tx, prepared, ctx), TX_OPTIONS);
  } catch (e) {
    const unique = uniqueTarget(e);
    if (unique) {
      // Kalah balapan pada kunci alami: jawab dari baris yang menang, bukan 500.
      const won = await existingPayment(db, input.lms_transaction_id);
      if (won) return duplicateResult(won, prepared.fingerprint);
      if (/\bnumber\b|invoices_number_key/.test(unique)) throw reject("NUMBER_COLLISION", "Nomor kwitansi yang dialokasikan sudah dipakai invoice lain. Administrator perlu memeriksa penomoran.");
    }
    throw toLmsError(e);
  }
}

/** Pintu masuk endpoint: awalan kunci → skema → proses; penolakan dicatat di audit mesin (tanpa data pembeli). */
export async function receiveLmsSale(
  principal: MachinePrincipal, req: { idempotencyKey: string; rawBody: string; parse: () => LmsSaleInput },
): Promise<LmsSaleResult> {
  const ctx: LmsContext = { principal };
  let lmsTransactionId: number | null = null;
  try {
    lmsTransactionId = idFromRaw(req.rawBody);
    if (lmsTransactionId !== null && !idempotencyKeyMatches(req.idempotencyKey, lmsTransactionId)) throw keyMismatch();
    const input = req.parse();
    return await processLmsSale(prisma, input, ctx);
  } catch (e) {
    await auditRejected(ctx, lmsTransactionId, e);
    throw e;
  }
}

function idFromRaw(raw: string): number | null {
  try {
    const v = (JSON.parse(raw) as { lms_transaction_id?: unknown } | null)?.lms_transaction_id;
    return typeof v === "number" && Number.isSafeInteger(v) && v > 0 ? v : null;
  } catch {
    return null; // JSON rusak: `parse()` yang menjawab
  }
}

/** Di luar transaksi yang sudah dibatalkan; tidak pernah melempar. */
async function auditRejected(ctx: LmsContext, lmsTransactionId: number | null, e: unknown): Promise<void> {
  if (!(e instanceof AppError) && !(e instanceof Error && e.name === "ZodError")) return;
  const reason = e instanceof AppError ? String(e.extra?.reason ?? e.code) : "VALIDATION";
  try {
    await writeMachineAudit(prisma, ctx.principal, machineAudit(ctx, "rejected", lmsTransactionId, `ditolak: ${reason}`, { reason }));
  } catch (err) {
    console.error("[integration] gagal mencatat audit penolakan LMS:", err);
  }
}
