import "server-only";
import { programsEnding } from "./program-bell";
import { Prisma } from "@prisma/client";
import type { Customer, TaxConfiguration } from "@prisma/client";
import { prisma, transaction, type Tx } from "../db";
import { env } from "../env";
import { AppError, Errors } from "../errors";
import { parseInput } from "../validate";
import { actorCan, assertCan, type Actor } from "../actor";
import { writeAudit } from "../audit";
import { dateToIso, isoToDate, toJson } from "../json";
import { lockInvoice } from "./invoice-lock";
import { creditNoteColumns, creditSettledInvoiceIds } from "./credit-notes";
import { findSimilarReceipts, lockReceiptDup, type SimilarReceiptDto } from "./receipt-dup";
import { requireMoneyAccount } from "./cash-accounts";
import { assertClearingPaymentAllowed } from "./integration-clearing-accounts";
import { applyLedger } from "./payments";
import { assertBooksOpen } from "./books-lock";
import { queueNotification } from "./push";
import { vatForPayment } from "@/lib/accounting/tax";
import { allocateInvoiceNumber, type NumberingConfig } from "./numbering";
import { loadSettingsRow } from "./settings";
import { toTaxRule } from "./tax";
import { calculateInvoice, CalcError, type CalcResult, type TaxRule } from "@/lib/finance/calculate";
import { isPastDue, computeDueDate, diffDays, isValidIsoDate } from "@/lib/finance/due-date";

/** R6-B3: batas rentang saringan "program berakhir" (hari kalender, inklusif selisih). */
const PROGRAM_END_MAX_DAYS = 92;
import { formatRupiah } from "@/lib/finance/money";
import { todayIso } from "@/lib/format";
import { cancelSchema, invoiceInputSchema, issueSchema, rejectSchema, type InvoiceInput } from "@/lib/validation/invoice";
import { resolveRemark } from "@/lib/finance/remark";
import { flattenDescription } from "@/lib/finance/description-template";
import { renderProductDescription } from "./products";
import { getAccrualStartDate } from "./accrual-settings";
import { lineRecognition, programPeriodErrors, programPeriodMissing } from "@/lib/accounting/accrual/program-period";
import { INCLUSIVE_TAX_BLOCKED, inclusiveTaxBlocked } from "@/lib/accounting/accrual/accounts";
import type {
  InvoiceAmountsDto, InvoiceDto, InvoiceLineDto, InvoiceListItemDto, InvoiceTaxGroupDto, Paged,
} from "@/lib/types";

// ───────────────────────────── Snapshot yang dibekukan saat terbit ─────────────────────────────

export interface CompanySnapshot {
  schemaVersion: 1;
  name: string; tagline: string | null; address: string; phone: string | null; email: string | null;
  website: string | null; npwp: string | null;
  signerName: string; signerTitle: string; closingText: string;
  logoFileId: string | null; stampFileId: string | null; signatureFileId: string | null;
  paymentNote: string | null; footerNote: string | null;
}
export interface DisplaySnapshot { rupiahStyle: "REFERENCE" | "PLAIN" | "DECIMAL"; terbilangSource: "TOTAL" | "BALANCE" }
export interface CustomerSnapshot {
  address: string | null; city: string | null; npwp: string | null; contactName: string | null;
  contactTitle: string | null; phone: string | null; email: string | null;
}

const customerSnap = (c: Customer): CustomerSnapshot => ({
  address: c.address, city: c.city, npwp: c.npwp, contactName: c.contactName, contactTitle: c.contactTitle, phone: c.phone, email: c.email,
});

// ───────────────────────────── Akses & visibilitas ─────────────────────────────

function visibilityWhere(actor: Actor): Prisma.InvoiceWhereInput {
  if (actorCan(actor, "invoice:view")) return {};
  if (actorCan(actor, "invoice:view_own")) return { createdById: actor.userId };
  throw Errors.forbidden();
}

function canEditDraft(actor: Actor, inv: { createdById: string }): boolean {
  if (!actorCan(actor, "invoice:create")) return false;
  return actor.role !== "STAFF" || inv.createdById === actor.userId;
}

/** Jatuh tempo: terbit, masih ada sisa tagihan SETELAH nota kredit (WP-05), dan lewat jatuh tempo. */
const isOverdue = (status: string, balance: bigint | number, dueDate: string, today: string, credited = 0) =>
  status === "ISSUED" && Number(balance) > 0 && Number(balance) - credited > 0 && isPastDue(dueDate, today);
const creditedOf = (r: { creditNotes: { amount: bigint }[] }) => r.creditNotes.reduce((a, c) => a + Number(c.amount), 0);

// ───────────────────────────── Resolusi input → data tersimpan ─────────────────────────────

type ExistingLine = { productId: string | null; unitPrice: bigint; taxConfigId: string | null };

interface Resolved {
  customer: Customer;
  calc: CalcResult;
  bankAccountId: string | null;
  dueDate: string;
  lineRows: Prisma.InvoiceItemCreateWithoutInvoiceInput[];
  header: Omit<Prisma.InvoiceUncheckedCreateInput, "createdById" | "items">;
}

/**
 * Satu-satunya jalur yang mengubah input pengguna menjadi data invoice tersimpan.
 * Di sini server: memuat master data, menegakkan hak (harga/diskon/pajak), MENGHITUNG ULANG semua nominal,
 * dan menghitung jatuh tempo. Angka apa pun yang dikirim browser selain input mentah diabaikan.
 */
async function resolveInput(tx: Tx, actor: Actor, input: InvoiceInput, existing: ExistingLine[] = []): Promise<Resolved> {
  const customer = await tx.customer.findUnique({ where: { id: input.customerId } });
  if (!customer) throw Errors.validation("Pelanggan tidak ditemukan.", { customerId: "Pilih pelanggan" });
  if (!customer.isActive) throw Errors.validation("Pelanggan sudah diarsipkan.", { customerId: "Pelanggan diarsipkan" });

  const productIds = [...new Set(input.lines.map((l) => l.productId).filter((v): v is string => !!v))];
  const products = new Map((await tx.product.findMany({ where: { id: { in: productIds } } })).map((p) => [p.id, p]));
  const taxIds = [...new Set(input.lines.map((l) => l.taxConfigId).filter((v): v is string => !!v))];
  const taxes = new Map<string, TaxConfiguration>((await tx.taxConfiguration.findMany({ where: { id: { in: taxIds } } })).map((t) => [t.id, t]));

  const canOverride = actorCan(actor, "invoice:override_price");
  const canDiscount = actorCan(actor, "invoice:discount");
  if (!canDiscount && input.extraDiscount > 0) {
    throw Errors.forbidden("Anda tidak berwenang memberi diskon.");
  }

  const rules: (TaxRule | null)[] = [];
  input.lines.forEach((l, i) => {
    const label = `Baris ${i + 1}`;
    const product = l.productId ? products.get(l.productId) : undefined;
    if (l.productId && !product) throw Errors.validation(`${label}: produk tidak ditemukan.`, { [`lines.${i}.productId`]: "Produk tidak ditemukan" });
    const prev = existing.find((e) => e.productId === l.productId && e.productId !== null);
    if (product && !product.isActive && !prev) {
      throw Errors.validation(`${label}: produk "${product.name}" sudah diarsipkan.`, { [`lines.${i}.productId`]: "Produk diarsipkan" });
    }
    if (!canDiscount && l.discount > 0) throw Errors.forbidden("Anda tidak berwenang memberi diskon.");
    if (!canOverride) {
      // Tanpa hak override: harga & pajak harus sama dengan master (atau tidak berubah dari draft sebelumnya).
      if (!product) throw Errors.forbidden(`${label}: baris tanpa produk hanya dapat dibuat oleh pengguna yang berhak mengubah harga.`);
      const priceOk = BigInt(l.unitPrice) === product.defaultPrice || (prev && BigInt(l.unitPrice) === prev.unitPrice);
      if (!priceOk) throw Errors.forbidden(`${label}: Anda tidak berwenang mengubah harga dari master.`);
      const taxOk = (l.taxConfigId ?? null) === (product.taxConfigId ?? null) || (prev && (l.taxConfigId ?? null) === prev.taxConfigId);
      if (!taxOk) throw Errors.forbidden(`${label}: Anda tidak berwenang mengubah pengaturan pajak.`);
    }
    if (l.taxConfigId) {
      const t = taxes.get(l.taxConfigId);
      if (!t || !t.isActive) throw Errors.validation(`${label}: konfigurasi pajak tidak ditemukan atau tidak aktif.`, { [`lines.${i}.taxConfigId`]: "Pajak tidak aktif" });
      rules.push(toTaxRule(t));
    } else {
      rules.push(null);
    }
  });

  let calc: CalcResult;
  try {
    calc = calculateInvoice({
      lines: input.lines.map((l, i) => ({ quantity: l.quantity, unitPrice: l.unitPrice, discount: l.discount, tax: rules[i] })),
      extraDiscount: input.extraDiscount, transport: input.transport, admin: input.admin, downPayment: input.downPayment,
    });
  } catch (e) {
    if (e instanceof CalcError) {
      const field = e.lineIndex !== undefined ? { [`lines.${e.lineIndex}`]: e.message } : undefined;
      throw Errors.validation(e.lineIndex !== undefined ? `Baris ${e.lineIndex + 1}: ${e.message}` : e.message, field);
    }
    throw e;
  }

  // Rekening: pilihan pengguna, atau default aktif.
  let bankAccountId: string | null = null;
  if (input.bankAccountId) {
    const b = await tx.bankAccount.findUnique({ where: { id: input.bankAccountId } });
    if (!b || !b.isActive) throw Errors.validation("Rekening bank tidak aktif.", { bankAccountId: "Pilih rekening aktif" });
    bankAccountId = b.id;
  } else {
    bankAccountId = (await tx.bankAccount.findFirst({ where: { isActive: true, isDefault: true } }))?.id ?? null;
  }

  const dueDate = computeDueDate(input.invoiceDate, input.paymentTermDays, input.dueDateBasis);

  // Rincian DP diterima: hanya bermakna bila ada DP; tanpa DP seluruh rincian dikosongkan (tidak ada data basi). Draft boleh belum lengkap,
  // tetapi yang sudah diisi harus masuk akal; kelengkapan WAJIB saat diajukan/diterbitkan (lihat assertDpDetails).
  const hasDp = calc.downPaymentAmount > 0;
  if (hasDp && input.dpWithholdingAmount >= calc.downPaymentAmount) {
    throw Errors.validation("PPh dipotong pada DP harus lebih kecil dari nilai DP (harus ada uang yang benar-benar masuk).", { dpWithholdingAmount: "Harus lebih kecil dari DP" });
  }
  if (hasDp && input.dpWithholdingAmount === 0 && input.dpWithholdingRef) {
    throw Errors.validation("Nomor bukti potong DP hanya diisi bila ada PPh yang dipotong.", { dpWithholdingRef: "Isi PPh dipotong lebih dulu" });
  }
  if (hasDp && input.dpCashAccountId) {
    const a = await tx.cashAccount.findUnique({ where: { id: input.dpCashAccountId }, select: { isActive: true } });
    if (!a?.isActive) throw Errors.validation("Akun kas/bank penerima DP tidak ditemukan atau tidak aktif.", { dpCashAccountId: "Pilih akun aktif" });
  }
  if (hasDp && input.dpProofFileId) {
    const f = await tx.storedFile.findUnique({ where: { id: input.dpProofFileId }, select: { kind: true } });
    if (f?.kind !== "PAYMENT_PROOF") throw Errors.validation("Bukti DP tidak valid.", { dpProofFileId: "File tidak valid" });
  }
  const dp = hasDp ? {
    dpReceivedDate: input.dpReceivedDate ? isoToDate(input.dpReceivedDate) : null, dpCashAccountId: input.dpCashAccountId, dpMethod: input.dpMethod,
    dpReference: input.dpReference, dpProofFileId: input.dpProofFileId, dpWithholdingAmount: BigInt(input.dpWithholdingAmount),
    dpWithholdingRef: input.dpWithholdingAmount > 0 ? input.dpWithholdingRef : null, dpOpeningConfirmed: input.dpOpeningConfirmed,
  } : {
    dpReceivedDate: null, dpCashAccountId: null, dpMethod: null, dpReference: null, dpProofFileId: null, dpWithholdingAmount: 0n, dpWithholdingRef: null, dpOpeningConfirmed: false,
  };

  // Periode pelaksanaan program (buku akrual, WP-03): isian yang ada harus masuk akal (keduanya/tidak sama sekali, mulai ≤ selesai, ≤ 366 hari);
  // kelengkapannya baru diwajibkan saat diajukan/diterbitkan (assertProgramPeriods) — draft boleh belum lengkap.
  const periodErrors: Record<string, string> = {};
  input.lines.forEach((l, i) => {
    for (const [k, msg] of Object.entries(programPeriodErrors(l))) periodErrors[`lines.${i}.${k}`] = msg;
  });
  const firstPeriodError = Object.entries(periodErrors)[0];
  if (firstPeriodError) {
    throw Errors.validation(`Baris ${Number(firstPeriodError[0].split(".")[1]) + 1}: ${firstPeriodError[1]}.`, periodErrors);
  }

  const lineRows = input.lines.map((l, i): Prisma.InvoiceItemCreateWithoutInvoiceInput => {
    const cl = calc.lines[i]!;
    const product = l.productId ? products.get(l.productId) : undefined;
    const rule = rules[i];
    return {
      programStart: l.programStart ? isoToDate(l.programStart) : null,
      programEnd: l.programEnd ? isoToDate(l.programEnd) : null,
      // Ditetapkan server dari bendera produk SAAT INI: tanpa periode hanya untuk produk bertanda AT_ISSUE.
      recognition: lineRecognition(product?.revenueRecognition ?? null, l),
      lineNo: i + 1,
      ...(product ? { product: { connect: { id: product.id } } } : {}),
      productCode: product?.code ?? null,
      // Teks program TETAP dari master produk (dasar Remark) — tidak dari isian pengguna.
      programText: product ? flattenDescription(renderProductDescription(product)) : null,
      description: l.description,
      quantity: new Prisma.Decimal(cl.quantityMilli).div(1000),
      unit: l.unit,
      unitPrice: BigInt(l.unitPrice),
      grossAmount: BigInt(cl.grossAmount),
      discountAmount: BigInt(cl.discountAmount),
      netAmount: BigInt(cl.netAmount),
      ...(rule ? { taxConfig: { connect: { id: rule.key } } } : {}),
      taxSnapshot: rule ? toJson({ code: rule.code, name: rule.name, rateBps: rule.rateBps, dppNumerator: rule.dppNumerator, dppDenominator: rule.dppDenominator, method: rule.method }) : Prisma.DbNull,
    };
  });

  const header = {
    invoiceDate: isoToDate(input.invoiceDate), paymentMethod: input.paymentMethod, paymentTermDays: input.paymentTermDays,
    dueDateBasis: input.dueDateBasis, dueDate: isoToDate(dueDate), reference: input.reference, remark: input.remark,
    internalNote: input.internalNote, paymentNote: input.paymentNote, customerId: customer.id, customerNameSnapshot: customer.name, bankAccountId,
    ...dp, ...amountColumns(calc),
  };
  return { customer, calc, bankAccountId, dueDate, lineRows, header };
}

function amountColumns(c: CalcResult) {
  return {
    grossAmount: BigInt(c.grossAmount), discountAmount: BigInt(c.discountAmount), extraDiscountAmount: BigInt(c.extraDiscountAmount),
    subtotalAmount: BigInt(c.subtotalAmount), taxBaseAmount: BigInt(c.taxBaseAmount), taxAmount: BigInt(c.taxAmount),
    transportAmount: BigInt(c.transportAmount), adminAmount: BigInt(c.adminAmount), surchargeAmount: BigInt(c.surchargeAmount),
    totalAmount: BigInt(c.totalAmount), downPaymentAmount: BigInt(c.downPaymentAmount),
    paidAmount: 0n, balanceAmount: BigInt(c.totalAmount),
  };
}

// ───────────────────────────── DTO ─────────────────────────────

const detailInclude = {
  items: { orderBy: { lineNo: "asc" } },
  customer: true,
  bankAccount: true,
  dpCashAccount: { select: { name: true } },
  createdBy: { select: { name: true } },
  issuedBy: { select: { name: true } },
  cancelledBy: { select: { name: true } },
  submittedBy: { select: { name: true } },
  rejectedBy: { select: { name: true } },
  replaces: { select: { id: true, number: true } },
  replacedBy: { select: { id: true, number: true, status: true } },
  duplicatedFrom: { select: { id: true, number: true } },
  creditNotes: { where: { status: "ISSUED" }, select: { amount: true } },
} satisfies Prisma.InvoiceInclude;

type InvoiceRow = Prisma.InvoiceGetPayload<{ include: typeof detailInclude }>;

function toLineDto(it: InvoiceRow["items"][number]): InvoiceLineDto {
  const snap = (it.taxSnapshot ?? null) as { code?: string; name?: string; rateBps?: number } | null;
  return {
    id: it.id, lineNo: it.lineNo, productId: it.productId, productCode: it.productCode, programText: it.programText, description: it.description,
    quantity: it.quantity.toString(), unit: it.unit, unitPrice: Number(it.unitPrice), discountAmount: Number(it.discountAmount),
    grossAmount: Number(it.grossAmount), netAmount: Number(it.netAmount), taxConfigId: it.taxConfigId,
    taxCode: snap?.code ?? null, taxName: snap?.name ?? null, taxRateBps: snap?.rateBps ?? null,
    programStart: it.programStart ? dateToIso(it.programStart) : null, programEnd: it.programEnd ? dateToIso(it.programEnd) : null, recognition: it.recognition,
  };
}

export function toInvoiceDto(r: InvoiceRow, today: string): InvoiceDto {
  const preIssue = r.status === "DRAFT" || r.status === "SUBMITTED";
  const frozen = !preIssue && r.customerSnapshot;
  const cs = (frozen ? r.customerSnapshot : customerSnap(r.customer)) as unknown as CustomerSnapshot;
  const taxGroups = ((r.taxSnapshot as { groups?: InvoiceTaxGroupDto[] } | null)?.groups ?? []) as InvoiceTaxGroupDto[];
  const total = Number(r.totalAmount);
  const paid = Number(r.paidAmount);
  const balance = r.status === "CANCELLED" ? 0 : preIssue ? total - Number(r.downPaymentAmount) : Number(r.balanceAmount);
  const amounts: InvoiceAmountsDto = {
    gross: Number(r.grossAmount), discount: Number(r.discountAmount), extraDiscount: Number(r.extraDiscountAmount),
    subtotal: Number(r.subtotalAmount), taxBase: Number(r.taxBaseAmount), tax: Number(r.taxAmount),
    includedTax: taxGroups.filter((g) => !g.addedToTotal).reduce((a, g) => a + g.taxAmount, 0),
    transport: Number(r.transportAmount), admin: Number(r.adminAmount), surcharge: Number(r.surchargeAmount),
    total, downPayment: Number(r.downPaymentAmount), paid, balance,
  };
  const dueDate = dateToIso(r.dueDate);
  const credited = creditedOf(r);
  return {
    id: r.id, number: r.number, status: r.status, paymentStatus: r.paymentStatus,
    isOverdue: isOverdue(r.status, r.balanceAmount, dueDate, today, credited),
    ...creditNoteColumns(r.status, Number(r.balanceAmount), credited),
    invoiceDate: dateToIso(r.invoiceDate), paymentMethod: r.paymentMethod, paymentTermDays: r.paymentTermDays,
    dueDateBasis: r.dueDateBasis, dueDate, reference: r.reference, remark: r.remark, internalNote: r.internalNote, paymentNote: r.paymentNote,
    downPaymentDetail: Number(r.downPaymentAmount) > 0 ? {
      receivedDate: r.dpReceivedDate ? dateToIso(r.dpReceivedDate) : null, cashAccountId: r.dpCashAccountId, cashAccountName: r.dpCashAccount?.name ?? null,
      method: r.dpMethod, reference: r.dpReference, proofFileId: r.dpProofFileId, withholdingAmount: Number(r.dpWithholdingAmount), withholdingRef: r.dpWithholdingRef,
      openingConfirmed: r.dpOpeningConfirmed,
    } : null,
    customerId: r.customerId, customerName: r.customerNameSnapshot, customer: cs, customerFrozen: !!frozen,
    bankAccountId: r.bankAccountId,
    bank: r.bankLabel ? { label: r.bankLabel, accountNumber: r.bankAccountNumber ?? "", accountName: r.bankAccountName ?? "" }
      : preIssue && r.bankAccount ? { label: r.bankAccount.label, accountNumber: r.bankAccount.accountNumber, accountName: r.bankAccount.accountName } : null,
    lines: r.items.map(toLineDto), amounts, taxGroups,
    issuedAt: r.issuedAt?.toISOString() ?? null, issuedByName: r.issuedBy?.name ?? null,
    cancelledAt: r.cancelledAt?.toISOString() ?? null, cancelledByName: r.cancelledBy?.name ?? null, cancelReason: r.cancelReason,
    submittedAt: r.submittedAt?.toISOString() ?? null, submittedByName: r.submittedBy?.name ?? null,
    rejectionReason: r.rejectionReason, rejectedAt: r.rejectedAt?.toISOString() ?? null, rejectedByName: r.rejectedBy?.name ?? null,
    replacesInvoice: r.replaces, replacedBy: r.replacedBy, duplicatedFrom: r.duplicatedFrom,
    createdAt: r.createdAt.toISOString(), createdById: r.createdById, createdByName: r.createdBy.name,
    updatedAt: r.updatedAt.toISOString(), version: r.version,
  };
}

async function loadRow(db: Pick<Tx, "invoice">, id: string): Promise<InvoiceRow> {
  const row = await db.invoice.findUnique({ where: { id }, include: detailInclude });
  if (!row) throw Errors.notFound("Invoice");
  return row;
}

export async function getInvoice(actor: Actor, id: string): Promise<InvoiceDto> {
  const where = visibilityWhere(actor);
  const row = await prisma.invoice.findFirst({ where: { id, ...where }, include: detailInclude });
  if (!row) throw Errors.notFound("Invoice"); // 404, bukan 403: tidak membocorkan keberadaan invoice milik orang lain
  return toInvoiceDto(row, todayIso(env().APP_TIMEZONE));
}

/**
 * DTO invoice TANPA Actor, untuk jalur sistem (respons integrasi mesin, ulang-proses Finance): tidak ada pembatasan visibilitas manusia.
 * Pemanggil bertanggung jawab atas otorisasinya (mis. kredensial mesin sudah terautentikasi dan ber-scope). Dapat dipanggil dengan `prisma`
 * (setelah commit) maupun `tx` (di dalam transaksi yang sama dengan pembuatannya).
 */
export async function getInvoiceDtoSystem(db: Pick<Tx, "invoice">, id: string): Promise<InvoiceDto> {
  return toInvoiceDto(await loadRow(db, id), todayIso(env().APP_TIMEZONE));
}

// ───────────────────────────── Draft ─────────────────────────────

export async function createDraft(actor: Actor, raw: unknown): Promise<InvoiceDto> {
  assertCan(actor, "invoice:create");
  const input = parseInput(invoiceInputSchema, raw);
  const { id } = await transaction((tx) => createDraftTx(tx, actor, input));
  return toInvoiceDto(await loadRow(prisma, id), todayIso(env().APP_TIMEZONE));
}

/**
 * Tambahan untuk draft yang dibuat jalur sistem (integrasi). Asal eksternal harus berpasangan (kunci unik `externalSource+externalRef`,
 * dikunci permanen oleh trigger setelah terisi) — dijaga tipe: keduanya diisi, atau keduanya tidak.
 */
export type DraftExtra = { auditAfter?: Record<string, unknown> } & (
  | { externalSource: string; externalRef: string }
  | { externalSource?: undefined; externalRef?: undefined }
);

/** Ringkasan draft yang baru dibuat (angka dari hitungan server). */
export interface DraftTxResult { id: string; customerName: string; totalAmount: number }

/**
 * Isi pembuatan draft, dijalankan DI DALAM transaksi pemanggil (preseden: `cancelInvoiceTx`). `input` harus sudah melalui `invoiceInputSchema`
 * (mis. `parseInput(invoiceInputSchema, …)`); seluruh nominal tetap dihitung ulang server lewat `resolveInput`.
 *
 * PERHATIAN: varian ini TIDAK memanggil `assertCan`. Pemanggil bertanggung jawab atas izin `invoice:create`; untuk jalur manusia gunakan `createDraft`.
 * Yang tetap mengikuti peran `actor`: hak ubah harga/diskon/pajak di `resolveInput` (mis. pengguna sistem integrasi berperan FINANCE).
 * `extra.auditAfter` digabung ke `after` pada audit pembuatan draft (mis. orderId asal).
 */
export async function createDraftTx(tx: Tx, actor: Actor, input: InvoiceInput, extra: DraftExtra = {}): Promise<DraftTxResult> {
  const r = await resolveInput(tx, actor, input);
  const inv = await tx.invoice.create({
    data: {
      ...r.header, createdById: actor.userId, status: "DRAFT", paymentStatus: "UNPAID",
      ...(extra.externalSource !== undefined ? { externalSource: extra.externalSource, externalRef: extra.externalRef } : {}),
      items: { create: r.lineRows },
    },
  });
  await writeAudit(tx, actor, {
    action: "invoice.create_draft", entityType: "Invoice", entityId: inv.id,
    summary: `Draft invoice dibuat untuk ${r.customer.name} (${formatRupiah(r.calc.totalAmount, "PLAIN")})`,
    after: { ...auditView(r.header, input), ...(extra.externalSource !== undefined ? { externalSource: extra.externalSource, externalRef: extra.externalRef } : {}), ...extra.auditAfter },
  });
  return { id: inv.id, customerName: r.customer.name, totalAmount: r.calc.totalAmount };
}

const auditView = (header: Record<string, unknown>, input: InvoiceInput) => ({
  customerId: input.customerId, invoiceDate: input.invoiceDate, paymentMethod: input.paymentMethod,
  paymentTermDays: input.paymentTermDays, dueDateBasis: input.dueDateBasis, reference: input.reference,
  totalAmount: Number(header.totalAmount), extraDiscount: input.extraDiscount, transport: input.transport,
  admin: input.admin, downPayment: input.downPayment,
  lines: input.lines.map((l) => ({
    productId: l.productId, description: l.description, quantity: l.quantity, unit: l.unit, unitPrice: l.unitPrice, discount: l.discount, taxConfigId: l.taxConfigId,
    programStart: l.programStart, programEnd: l.programEnd,
  })),
});

export async function updateDraft(actor: Actor, id: string, raw: unknown): Promise<InvoiceDto> {
  assertCan(actor, "invoice:create");
  const input = parseInput(invoiceInputSchema, raw);
  await transaction(async (tx) => {
    await lockInvoice(tx, id);
    const cur = await tx.invoice.findUniqueOrThrow({ where: { id }, include: { items: { orderBy: { lineNo: "asc" } } } });
    if (!canEditDraft(actor, cur)) throw Errors.notFound("Invoice");
    if (cur.status === "SUBMITTED") {
      throw Errors.conflict("Invoice sedang menunggu verifikasi dan terkunci. Tarik kembali pengajuan terlebih dahulu bila perlu mengubahnya.");
    }
    if (cur.status !== "DRAFT") {
      throw Errors.conflict(`Invoice ${cur.number ?? ""} sudah ${cur.status === "ISSUED" ? "diterbitkan" : "dibatalkan"} dan tidak dapat diedit. Batalkan lalu terbitkan ulang bila perlu.`);
    }
    if (input.expectedVersion !== undefined && input.expectedVersion !== cur.version) {
      throw Errors.conflict("Draft ini baru saja diubah oleh pengguna/tab lain. Muat ulang halaman untuk melihat versi terbaru.");
    }
    const r = await resolveInput(tx, actor, input, cur.items);
    await tx.invoiceItem.deleteMany({ where: { invoiceId: id } });
    await tx.invoice.update({
      where: { id },
      data: { ...r.header, version: { increment: 1 }, items: { create: r.lineRows } },
    });
    await writeAudit(tx, actor, {
      action: "invoice.update_draft", entityType: "Invoice", entityId: id,
      summary: `Draft diubah (total ${formatRupiah(Number(cur.totalAmount), "PLAIN")} → ${formatRupiah(r.calc.totalAmount, "PLAIN")})`,
      before: {
        customerId: cur.customerId, invoiceDate: dateToIso(cur.invoiceDate), totalAmount: Number(cur.totalAmount),
        lines: cur.items.map((i) => ({ description: i.description, quantity: i.quantity.toString(), unitPrice: Number(i.unitPrice), discount: Number(i.discountAmount) })),
      },
      after: auditView(r.header, input),
    });
  });
  return toInvoiceDto(await loadRow(prisma, id), todayIso(env().APP_TIMEZONE));
}

export async function deleteDraft(actor: Actor, id: string): Promise<void> {
  assertCan(actor, "invoice:create");
  await transaction(async (tx) => {
    await lockInvoice(tx, id);
    const cur = await tx.invoice.findUniqueOrThrow({ where: { id }, include: { items: true } });
    if (!canEditDraft(actor, cur)) throw Errors.notFound("Invoice");
    if (cur.status === "SUBMITTED") throw Errors.conflict("Invoice sedang menunggu verifikasi. Tarik kembali pengajuan sebelum menghapus.");
    if (cur.status !== "DRAFT") throw Errors.conflict("Hanya draft yang dapat dihapus. Invoice terbit harus dibatalkan.");
    await tx.invoiceItem.deleteMany({ where: { invoiceId: id } });
    await tx.invoice.delete({ where: { id } });
    await writeAudit(tx, actor, {
      action: "invoice.delete_draft", entityType: "Invoice", entityId: id,
      summary: `Draft untuk ${cur.customerNameSnapshot} (${formatRupiah(Number(cur.totalAmount), "PLAIN")}) dihapus`,
      before: { customerName: cur.customerNameSnapshot, totalAmount: Number(cur.totalAmount), lines: cur.items.map((i) => ({ description: i.description, quantity: i.quantity.toString(), unitPrice: Number(i.unitPrice) })) },
    });
  });
}

// ───────────────────────────── Pengajuan, verifikasi, penerbitan ─────────────────────────────

type StoredInvoice = Prisma.InvoiceGetPayload<{ include: { items: true; customer: true; bankAccount: true } }>;

const ruleSnapshot = (r: TaxRule) => ({ code: r.code, name: r.name, rateBps: r.rateBps, dppNumerator: r.dppNumerator, dppDenominator: r.dppDenominator, method: r.method });

/** Bandingkan snapshot pajak tersimpan (JSONB — urutan key tidak dijamin) dengan aturan pajak saat ini, per field. */
function sameTaxSnapshot(stored: unknown, rule: TaxRule | null): boolean {
  if (!rule) return stored === null || stored === undefined;
  if (typeof stored !== "object" || stored === null) return false;
  const a = stored as Record<string, unknown>;
  const b = ruleSnapshot(rule);
  return (Object.keys(b) as (keyof typeof b)[]).every((k) => a[k] === b[k]);
}

/**
 * Hitung ulang seluruh nominal dari DATA TERSIMPAN (bukan dari input klien) dengan konfigurasi pajak AKTIF saat ini.
 * Dipakai oleh pengajuan (validasi + pembekuan baris) dan penerbitan.
 */
async function evaluateStored(tx: Tx, inv: StoredInvoice, forWhat: string) {
  const taxIds = [...new Set(inv.items.map((i) => i.taxConfigId).filter((v): v is string => !!v))];
  const taxes = new Map((await tx.taxConfiguration.findMany({ where: { id: { in: taxIds } } })).map((t) => [t.id, t]));
  const rules = inv.items.map((it) => {
    if (!it.taxConfigId) return null;
    const t = taxes.get(it.taxConfigId);
    if (!t || !t.isActive) throw Errors.conflict(`Baris ${it.lineNo}: konfigurasi pajak tidak aktif. Perbarui draft sebelum ${forWhat}.`);
    return toTaxRule(t);
  });
  let calc: CalcResult;
  try {
    calc = calculateInvoice({
      lines: inv.items.map((it, i) => ({ quantity: it.quantity.toString(), unitPrice: Number(it.unitPrice), discount: Number(it.discountAmount), tax: rules[i] })),
      extraDiscount: Number(inv.extraDiscountAmount), transport: Number(inv.transportAmount), admin: Number(inv.adminAmount), downPayment: Number(inv.downPaymentAmount),
    });
  } catch (e) {
    if (e instanceof CalcError) throw Errors.validation(e.message);
    throw e;
  }
  if (calc.totalAmount <= 0) throw Errors.validation(`Total invoice harus lebih dari Rp 0 untuk ${forWhat}.`);
  return { calc, rules };
}

/** Bekukan nilai & snapshot pajak per baris (hanya boleh selagi invoice masih DRAFT — dijaga trigger). */
async function freezeLines(tx: Tx, inv: StoredInvoice, calc: CalcResult, rules: (TaxRule | null)[]) {
  for (const [i, it] of inv.items.entries()) {
    const cl = calc.lines[i]!;
    const rule = rules[i];
    await tx.invoiceItem.update({
      where: { id: it.id },
      data: { grossAmount: BigInt(cl.grossAmount), netAmount: BigInt(cl.netAmount), taxSnapshot: rule ? toJson(ruleSnapshot(rule)) : Prisma.DbNull },
    });
  }
}

const loadStored = (tx: Tx, id: string) =>
  tx.invoice.findUniqueOrThrow({ where: { id }, include: { items: { orderBy: { lineNo: "asc" } }, customer: true, bankAccount: true } });

/**
 * AJUKAN draft untuk diverifikasi Finance Manager. Setelah diajukan isinya TERKUNCI (aplikasi + trigger DB) —
 * staff tidak dapat mengubah apa yang sedang diperiksa. Dokumen tetap berwatermark DRAFT, tanpa nomor/cap/tanda tangan.
 */
// ───────────────────────────── Down Payment (DP) yang DITERIMA ─────────────────────────────

/**
 * DP yang dinyatakan "diterima" pada invoice = uang NYATA yang sudah masuk (bukan rencana). Karena dibukukan sebagai pembayaran saat invoice terbit,
 * tanggal uang diterima, akun kas/bank penerima, metode, dan BUKTI penerimaan WAJIB jelas (tidak diambil diam-diam dari tanggal invoice atau akun default; referensi tetap opsional).
 * Dipanggil saat diajukan (staf melihat kekurangannya lebih awal) dan saat diterbitkan/disetujui. Draft boleh belum lengkap; invoice tanpa DP tidak terpengaruh.
 */
async function assertDpDetails(tx: Tx, inv: StoredInvoice, today: string): Promise<{ date: string; accountId: string; accountName: string; method: string; cash: number; withholding: number }> {
  const dp = Number(inv.downPaymentAmount);
  const fe: Record<string, string> = {};
  if (!inv.dpReceivedDate) fe.dpReceivedDate = "Isi tanggal uang diterima";
  if (!inv.dpCashAccountId) fe.dpCashAccountId = "Pilih akun kas/bank penerima";
  if (!inv.dpMethod || inv.dpMethod.trim().length < 2) fe.dpMethod = "Isi metode penerimaan";
  if (!inv.dpProofFileId) fe.dpProofFileId = "Lampirkan bukti penerimaan DP (bukti transfer / kuitansi)"; // keputusan pemilik: bukti DP WAJIB (referensi tetap opsional)
  if (Object.keys(fe).length > 0) {
    throw Errors.validation("Down Payment dinyatakan sudah DITERIMA, tetapi rincian penerimaannya belum lengkap (tanggal uang diterima, akun kas/bank penerima, metode, dan bukti penerimaan wajib). Lengkapi pada draft, atau kosongkan DP bila belum ada uang yang diterima.", fe);
  }
  const date = dateToIso(inv.dpReceivedDate!);
  if (date > today) throw Errors.validation("Tanggal DP diterima tidak boleh di masa depan.", { dpReceivedDate: "Tidak boleh di masa depan" });
  await assertBooksOpen(tx, date, "Down Payment", "dpReceivedDate");
  // R7-G3 (keputusan CEO #145 (b)): DP yang dibukukan saat diajukan/diterbitkan adalah pembayaran MANUAL; pada akun PENAMPUNG payment gateway (#108) hanya invoice asal website (`externalSource` terisi) yang
  // boleh. Invoice lokal tidak punya externalSource ketika DP dicatat (invoice web terbit lewat mesin tanpa DP), jadi pada praktiknya DP ke akun penampung ditolak 422 TANPA galat kolom (dialog Ajukan/Setujui di invoice-actions.tsx tidak punya kolom DP dan menyembunyikan Notice bila ada galat kolom; `message` mandiri yang tampil) — sebelum nomor
  // dialokasikan dan sebelum baris pembayaran dibuat. URUTAN KUNCI: pagar (baris kedua di bawah) SESUDAH `requireMoneyAccount` (FOR SHARE pada baris akun; penetapan memegangnya FOR UPDATE) — jangan dipindah ke atas kunci.
  const acct = await requireMoneyAccount(tx, inv.dpCashAccountId, date, { noun: "Down Payment", field: "dpCashAccountId", dateField: "dpReceivedDate", confirmOpeningDate: inv.dpOpeningConfirmed });
  await assertClearingPaymentAllowed(tx, { cashAccountId: acct.id, invoice: { id: inv.id, number: inv.number, externalSource: inv.externalSource }, channel: "DOWN_PAYMENT" });
  const withholding = Number(inv.dpWithholdingAmount);
  return { date, accountId: acct.id, accountName: acct.name, method: inv.dpMethod!.trim(), cash: dp - withholding, withholding };
}

/** Item penerimaan yang mirip dengan DP (entri kas masuk atau pembayaran invoice lain) — pencari bersama di `receipt-dup.ts` (semua pintu uang masuk memakainya). */
export type SimilarDpItemDto = SimilarReceiptDto;

// ───────────────────────────── Periode pelaksanaan program (buku akrual, WP-03) ─────────────────────────────

/**
 * Kelengkapan periode program saat DIAJUKAN/DITERBITKAN: untuk invoice bertanggal ≥ accrualStartDate setiap baris PROGRAM wajib berperiode (K-3);
 * baris tanpa periode (AT_ISSUE) hanya sah bila produknya MASIH bertanda AT_ISSUE. Pagar akhirnya trigger `invoices_recognition_plans` saat COMMIT.
 * `frozen` = isi sudah dikunci (SUBMITTED): kekurangan berarti invoice harus dikembalikan ke staf (konflik), bukan galat isian.
 */
async function assertProgramPeriods(tx: Tx, inv: StoredInvoice, forWhat: string, frozen = false): Promise<void> {
  const start = await getAccrualStartDate(tx);
  const invoiceDate = dateToIso(inv.invoiceDate);
  const atIssueProducts = inv.items.filter((it) => it.recognition === "AT_ISSUE").map((it) => it.productId).filter((v): v is string => !!v);
  const flags = new Map((await tx.product.findMany({ where: { id: { in: atIssueProducts } }, select: { id: true, revenueRecognition: true } })).map((p) => [p.id, p.revenueRecognition]));
  const fe: Record<string, string> = {};
  for (const [i, it] of inv.items.entries()) {
    const period = { programStart: it.programStart ? dateToIso(it.programStart) : null, programEnd: it.programEnd ? dateToIso(it.programEnd) : null };
    const missing = programPeriodMissing({ ...period, recognition: it.recognition }, invoiceDate, start);
    if (missing) fe[`lines.${i}.programStart`] = missing;
    if (it.recognition === "AT_ISSUE" && (!it.productId || flags.get(it.productId) !== "AT_ISSUE")) {
      fe[`lines.${i}.programStart`] = "Produk ini tidak lagi bertanda \"diakui saat terbit\": isi periode pelaksanaan program";
    }
  }
  const keys = Object.keys(fe);
  if (keys.length === 0) return;
  const rows = keys.map((k) => Number(k.split(".")[1]) + 1).join(", ");
  if (frozen) {
    throw Errors.conflict(`Periode pelaksanaan program baris ${rows} belum lengkap/berlaku untuk invoice bertanggal mulai ${start}. Kembalikan ke staf untuk dilengkapi sebelum ${forWhat}.`);
  }
  throw Errors.validation(`Periode pelaksanaan program wajib diisi sebelum invoice ${forWhat} (baris ${rows}).`, fe);
}

/**
 * K-13 cabang A: invoice bertanggal ≥ accrualStartDate tidak boleh memakai pajak bermetode INCLUSIVE (porsi PPN-nya tidak masuk 2-1210 di buku
 * akrual). Diperiksa saat DIAJUKAN/DITERBITKAN; pagar akhirnya trigger `invoices_zz_inclusive_tax`. `frozen` seperti assertProgramPeriods.
 */
/**
 * P0-6 / P-06: tolak pajak "harga sudah termasuk PPN" pada invoice ≥ S. `rules` = konfigurasi pajak baris yang SAMA dengan yang dibekukan ke snapshot
 * baris (freezeLines) sebelum status berubah; trigger invoices_zz_inclusive_tax memeriksa konfigurasi ATAU snapshot saat status berubah — karena urutan
 * bekukan → ubah status, keduanya melihat metode yang sama. Baris invoice non-DRAFT tidak dapat diubah/ditambah (invoice_items_guard).
 */
async function assertNoInclusiveTax(tx: Tx, inv: StoredInvoice, rules: ({ method: string } | null)[], forWhat: string, frozen = false): Promise<void> {
  if (!inclusiveTaxBlocked(dateToIso(inv.invoiceDate), await getAccrualStartDate(tx))) return;
  const fe: Record<string, string> = {};
  rules.forEach((r, i) => { if (r?.method === "INCLUSIVE") fe[`lines.${i}.taxConfigId`] = INCLUSIVE_TAX_BLOCKED; });
  const keys = Object.keys(fe);
  if (keys.length === 0) return;
  const rows = keys.map((k) => Number(k.split(".")[1]) + 1).join(", ");
  if (frozen) throw Errors.conflict(`${INCLUSIVE_TAX_BLOCKED} (baris ${rows}). Kembalikan ke staf untuk diganti sebelum ${forWhat}.`);
  throw Errors.validation(`${INCLUSIVE_TAX_BLOCKED} (baris ${rows})`, fe);
}

/** Rencana pengakuan seq 1 dari isian draft — dalam transaksi penerbitan (dipanggil SETELAH status ISSUED; trigger memeriksanya saat COMMIT). */
async function createInitialPlans(tx: Tx, actor: Actor, inv: StoredInvoice): Promise<number> {
  const rows = inv.items
    .filter((it) => it.recognition === "AT_ISSUE" || it.programStart)
    .map((it) => ({
      invoiceItemId: it.id, seq: 1, recognition: it.recognition, programStart: it.programStart, programEnd: it.programEnd,
      effectiveFrom: inv.invoiceDate, reason: null, createdById: actor.userId,
    }));
  for (const data of rows) await tx.revenueRecognitionPlan.create({ data }); // satu per satu: trigger memeriksa urutan seq per baris
  return rows.length;
}

export async function submitInvoice(actor: Actor, id: string): Promise<InvoiceDto> {
  assertCan(actor, "invoice:submit");
  await transaction(async (tx) => {
    await lockInvoice(tx, id);
    const inv = await loadStored(tx, id);
    if (!canEditDraft(actor, inv)) throw Errors.notFound("Invoice");
    if (inv.status === "SUBMITTED") throw Errors.conflict("Invoice ini sudah diajukan dan menunggu verifikasi.");
    if (inv.status !== "DRAFT") throw Errors.conflict(`Invoice ini sudah ${inv.status === "ISSUED" ? "diterbitkan" : "dibatalkan"}.`);
    if (!inv.customer.isActive) throw Errors.conflict("Pelanggan sudah diarsipkan; aktifkan kembali atau ganti pelanggan.");

    const { calc, rules } = await evaluateStored(tx, inv, "diajukan");
    await assertNoInclusiveTax(tx, inv, rules, "diajukan");
    await assertProgramPeriods(tx, inv, "diajukan");
    if (calc.downPaymentAmount > 0) await assertDpDetails(tx, inv, todayIso(env().APP_TIMEZONE)); // rincian DP diterima harus lengkap sebelum Finance memeriksanya
    await freezeLines(tx, inv, calc, rules);
    await tx.invoice.update({
      where: { id },
      data: {
        status: "SUBMITTED", submittedAt: new Date(), submittedById: actor.userId,
        rejectedAt: null, rejectedById: null, rejectionReason: null,
        customerNameSnapshot: inv.customer.name, ...amountColumns(calc), version: { increment: 1 },
      },
    });
    await writeAudit(tx, actor, {
      action: "invoice.submit", entityType: "Invoice", entityId: id,
      summary: `Invoice untuk ${inv.customer.name} (${formatRupiah(calc.totalAmount, "PLAIN")}) diajukan untuk verifikasi`,
      before: { status: "DRAFT" }, after: { status: "SUBMITTED", totalAmount: calc.totalAmount },
    });
    // Notifikasi desktop untuk penyetuju — ikut transaksi (batal bersama bila pengajuan batal); kegagalan kirim tidak pernah memengaruhi pengajuan.
    await queueNotification(tx, {
      category: "invoice.submitted", exceptUserId: actor.userId, title: "Invoice menunggu verifikasi", body: `${inv.customer.name} — diajukan oleh ${actor.name}`,
      url: `/invoices/${id}`, tag: `invoice-${id}`, dedupeKey: `invoice.submitted:${id}:${inv.version}`,
    });
  });
  return toInvoiceDto(await loadRow(prisma, id), todayIso(env().APP_TIMEZONE));
}

/** Pengaju menarik kembali pengajuannya (selama belum diverifikasi) → kembali DRAFT agar dapat diedit. */
export async function recallInvoice(actor: Actor, id: string): Promise<InvoiceDto> {
  assertCan(actor, "invoice:submit");
  await transaction(async (tx) => {
    await lockInvoice(tx, id);
    const inv = await tx.invoice.findUniqueOrThrow({ where: { id } });
    if (!canEditDraft(actor, inv)) throw Errors.notFound("Invoice");
    if (inv.status !== "SUBMITTED") throw Errors.conflict("Hanya invoice yang menunggu verifikasi yang dapat ditarik kembali.");
    await tx.invoice.update({ where: { id }, data: { status: "DRAFT", submittedAt: null, submittedById: null, version: { increment: 1 } } });
    await writeAudit(tx, actor, {
      action: "invoice.recall", entityType: "Invoice", entityId: id, summary: "Pengajuan ditarik kembali menjadi draft",
      before: { status: "SUBMITTED" }, after: { status: "DRAFT" },
    });
  });
  return toInvoiceDto(await loadRow(prisma, id), todayIso(env().APP_TIMEZONE));
}

/** Penyetuju (Finance Manager/Admin) mengembalikan pengajuan ke staff dengan alasan wajib. */
export async function rejectInvoice(actor: Actor, id: string, raw: unknown): Promise<InvoiceDto> {
  assertCan(actor, "invoice:approve");
  const { reason } = parseInput(rejectSchema, raw);
  await transaction(async (tx) => {
    await lockInvoice(tx, id);
    const inv = await tx.invoice.findUniqueOrThrow({ where: { id } });
    if (inv.status !== "SUBMITTED") throw Errors.conflict("Hanya invoice yang menunggu verifikasi yang dapat dikembalikan.");
    await tx.invoice.update({
      where: { id },
      data: { status: "DRAFT", submittedAt: null, submittedById: null, rejectedAt: new Date(), rejectedById: actor.userId, rejectionReason: reason, version: { increment: 1 } },
    });
    await writeAudit(tx, actor, {
      action: "invoice.reject", entityType: "Invoice", entityId: id, summary: `Pengajuan invoice ${inv.customerNameSnapshot} dikembalikan ke staff`,
      before: { status: "SUBMITTED" }, after: { status: "DRAFT" }, reason,
    });
    await queueNotification(tx, {
      category: "invoice.returned", userIds: [...new Set([inv.createdById, inv.submittedById].filter((u): u is string => !!u && u !== actor.userId))],
      title: "Invoice dikembalikan", body: `${inv.customerNameSnapshot} — dikembalikan oleh ${actor.name}. Buka untuk melihat catatannya.`,
      url: `/invoices/${id}`, tag: `invoice-${id}`, dedupeKey: `invoice.returned:${id}:${inv.version}`,
    });
  });
  return toInvoiceDto(await loadRow(prisma, id), todayIso(env().APP_TIMEZONE));
}

/**
 * SETUJUI & TERBITKAN invoice (hanya penyetuju). Dapat dari status SUBMITTED (alur normal) atau DRAFT (penyetuju
 * menerbitkan draftnya sendiri). Seluruhnya dalam SATU transaksi (`issueInvoiceTx`):
 *   kunci baris → validasi ulang → hitung ulang di server → alokasi nomor → bekukan snapshot →
 *   (opsional) catat DP sebagai pembayaran → audit.
 * Bila satu langkah gagal, tidak ada yang tersimpan (termasuk nomor). Klik ganda/dua pengguna: yang kedua menunggu
 * kunci lalu melihat status ISSUED dan ditolak — tidak ada nomor ganda maupun penerbitan ganda.
 * Untuk SUBMITTED, yang disetujui HARUS sama dengan yang diajukan; bila konfigurasi (mis. pajak) berubah sejak itu,
 * penerbitan ditolak dan invoice dikembalikan ke staff untuk diajukan ulang.
 */
export async function issueInvoice(actor: Actor, id: string, raw: unknown = {}): Promise<InvoiceDto> {
  assertCan(actor, "invoice:approve");
  const input = parseInput(issueSchema, raw ?? {});
  await transaction((tx) => issueInvoiceTx(tx, actor, id, input));
  return toInvoiceDto(await loadRow(prisma, id), todayIso(env().APP_TIMEZONE));
}

/** Masukan penerbitan di dalam transaksi pemanggil (bentuk sama dengan `issueSchema` setelah diparse). */
export interface IssueTxInput {
  /** Total yang sudah ditinjau pemanggil; berbeda dari hitungan server → ditolak. */
  expectedTotalAmount?: number;
  /** DP pada invoice ini bukan duplikat penerimaan lain yang mirip (wajib disertai `duplicateReason`). */
  confirmDuplicate?: boolean;
  duplicateReason?: string | null;
}

/** Ringkasan invoice yang baru diterbitkan (angka dari hitungan server, bukan dari masukan). */
export interface IssueTxResult {
  invoiceId: string;
  number: string;
  totalAmount: number;
  taxAmount: number;
  /** Jatuh tempo (YYYY-MM-DD). */
  dueDate: string;
  customerName: string;
  /** Kunci cakupan penomoran dan urutan yang dipakai (mis. "2026" dan 457). */
  scope: string;
  seq: number;
}

/**
 * Isi transaksi penerbitan invoice, dijalankan DI DALAM transaksi pemanggil (preseden: `cancelInvoiceTx`) — mis. penerbitan otomatis
 * integrasi yang harus berhasil/batal bersama pembuatan draft dan pencatatan pembayaran.
 *
 * PERHATIAN: varian ini TIDAK memanggil `assertCan`. Pemanggil bertanggung jawab memastikan `actor` berhak menerbitkan
 * (`invoice:approve`); untuk jalur manusia gunakan `issueInvoice`. Perilaku, urutan pemeriksaan, dan pesan error identik dengan `issueInvoice`.
 * Error numbering membawa `reason: "NUMBERING_NOT_CONFIRMED"` agar dapat dipetakan pemanggil mesin.
 */
export async function issueInvoiceTx(
  tx: Tx, actor: Actor, id: string, input: IssueTxInput = {},
  /** Seri nomor selain seri invoice perusahaan. Parameter terpisah dari `input` agar isian pengguna tidak pernah dapat memilih seri. */
  opts: { series?: NumberingConfig } = {},
): Promise<IssueTxResult> {
  const { expectedTotalAmount, confirmDuplicate, duplicateReason } = input;
  await lockInvoice(tx, id);
  const inv = await loadStored(tx, id);
  if (inv.status === "ISSUED") throw Errors.conflict(`Invoice ini sudah diterbitkan sebagai ${inv.number}.`, { number: inv.number, alreadyIssued: true });
  if (inv.status === "CANCELLED") throw Errors.conflict("Invoice ini sudah dibatalkan.");
  const wasStatus = inv.status;

  const settings = await loadSettingsRow(tx);
  if (!settings.invoiceNumberConfirmedAt) {
    throw Errors.conflict(
      "Nomor awal invoice belum dikonfirmasi. Administrator harus mengonfirmasinya di Pengaturan → Penomoran sebelum invoice dapat diterbitkan.",
      { reason: "NUMBERING_NOT_CONFIRMED" },
    );
  }
  if (!inv.customer.isActive) throw Errors.conflict("Pelanggan sudah diarsipkan; aktifkan kembali atau ganti pelanggan.");

  const { calc, rules } = await evaluateStored(tx, inv, "diterbitkan");
  await assertNoInclusiveTax(tx, inv, rules, "diterbitkan", wasStatus === "SUBMITTED");
  await assertProgramPeriods(tx, inv, "diterbitkan", wasStatus === "SUBMITTED");
  // DP diterima: rincian (tanggal, akun, metode) divalidasi SEBELUM nomor dialokasikan; seluruh penerbitan + pembukuan DP satu transaksi (berhasil bersama / batal bersama).
  const dpInfo = calc.downPaymentAmount > 0 ? await assertDpDetails(tx, inv, todayIso(env().APP_TIMEZONE)) : null;
  if (expectedTotalAmount !== undefined && expectedTotalAmount !== calc.totalAmount) {
    throw Errors.conflict(
      `Total berubah sejak Anda meninjau (${formatRupiah(expectedTotalAmount, "PLAIN")} → ${formatRupiah(calc.totalAmount, "PLAIN")}), mungkin karena konfigurasi pajak diperbarui. Muat ulang dan tinjau kembali.`,
    );
  }

  if (wasStatus === "SUBMITTED") {
    // Baris sudah dibekukan saat diajukan: pastikan hasil hitung sekarang IDENTIK dengan yang diajukan.
    const same = calc.totalAmount === Number(inv.totalAmount) && inv.items.every((it, i) => {
      return sameTaxSnapshot(it.taxSnapshot, rules[i] ?? null) && it.netAmount === BigInt(calc.lines[i]!.netAmount);
    });
    if (!same) {
      throw Errors.conflict("Konfigurasi (mis. tarif pajak) berubah sejak invoice diajukan, sehingga hasil hitung berbeda. Kembalikan ke staff untuk diajukan ulang.");
    }
  } else {
    // Item lebih dulu (trigger mengizinkan hanya selagi induk masih DRAFT): bekukan snapshot pajak per baris.
    await freezeLines(tx, inv, calc, rules);
  }

  const bank = inv.bankAccount?.isActive ? inv.bankAccount : await tx.bankAccount.findFirst({ where: { isActive: true, isDefault: true } });
  const invoiceDate = dateToIso(inv.invoiceDate);
  await assertBooksOpen(tx, invoiceDate, "invoice", "invoiceDate", "diterbitkan (ubah tanggal invoice pada draft)");
  const dueDate = computeDueDate(invoiceDate, inv.paymentTermDays, inv.dueDateBasis);
  const { number, scopeKey, seq } = await allocateInvoiceNumber(tx, opts.series ?? settings, invoiceDate);

  const company: CompanySnapshot = {
    schemaVersion: 1, name: settings.name, tagline: settings.tagline, address: settings.address, phone: settings.phone,
    email: settings.email, website: settings.website, npwp: settings.npwp, signerName: settings.signerName,
    signerTitle: settings.signerTitle, closingText: settings.closingText,
    logoFileId: settings.showLogo ? settings.logoFileId : null,
    stampFileId: settings.showStamp ? settings.stampFileId : null,
    signatureFileId: settings.showSignature ? settings.signatureFileId : null,
    paymentNote: settings.paymentNote, footerNote: settings.footerNote,
  };
  const display: DisplaySnapshot = { rupiahStyle: settings.rupiahStyle, terbilangSource: settings.terbilangSource };

  await tx.invoice.update({
    where: { id },
    data: {
      status: "ISSUED", number, numberScope: scopeKey, numberSeq: seq,
      issuedAt: new Date(), issuedById: actor.userId,
      dueDate: isoToDate(dueDate),
      ...amountColumns(calc),
      remark: resolveRemark(inv.remark, inv.items.map((i) => i.programText), inv.items.map((i) => i.description)),
      customerNameSnapshot: inv.customer.name, customerSnapshot: toJson(customerSnap(inv.customer)),
      bankAccountId: bank?.id ?? null, bankLabel: bank?.label ?? null, bankAccountNumber: bank?.accountNumber ?? null, bankAccountName: bank?.accountName ?? null,
      taxSnapshot: toJson({ groups: calc.taxGroups }), companySnapshot: toJson(company), displaySnapshot: toJson(display),
      version: { increment: 1 },
    },
  });
  const plans = await createInitialPlans(tx, actor, inv);

  // DP yang DITERIMA dicatat SEKALI sebagai baris ledger dari rincian di draft (tanggal uang diterima, akun penerima, metode, referensi, bukti, PPh) —
  // bukan lagi tanggal invoice + akun default. Penerimaan lain yang mirip pada akun itu → ditahan sampai Finance memastikan bukan duplikat (dengan alasan).
  let dpOverrideReason: string | null = null;
  if (dpInfo) {
    // Kunci (akun, nominal) yang SAMA dengan pencatatan penerimaan lain / pembayaran invoice: dua pengguna hampir bersamaan tidak lolos tanpa peringatan.
    await lockReceiptDup(tx, dpInfo.accountId, dpInfo.cash);
    const similar = await findSimilarReceipts(tx, { accountId: dpInfo.accountId, date: dpInfo.date, cash: dpInfo.cash, entries: true, payments: true });
    if (similar.length > 0) {
      if (!confirmDuplicate) {
        throw new AppError("DUPLICATE_SUSPECTED", `DP ${formatRupiah(dpInfo.cash, "PLAIN")} pada ${dpInfo.accountName} (${dpInfo.date}) mirip dengan penerimaan yang sudah tercatat. Periksa agar uang yang sama tidak dibukukan dua kali.`, undefined, { reason: "DP_SIMILAR_BOOK_ITEM", similar });
      }
      if ((duplicateReason ?? "").trim().length < 5) throw Errors.validation("Alasan DP tetap dibukukan wajib diisi (minimal 5 karakter).", { duplicateReason: "Wajib diisi, minimal 5 karakter" });
      dpOverrideReason = duplicateReason!.trim();
    }
    await tx.payment.create({
      data: {
        invoiceId: id, entryType: "PAYMENT", paymentDate: isoToDate(dpInfo.date), amount: BigInt(dpInfo.cash), withholdingAmount: BigInt(dpInfo.withholding),
        withholdingRef: dpInfo.withholding > 0 ? inv.dpWithholdingRef : null,
        vatAmount: BigInt(vatForPayment({ total: calc.totalAmount, vat: calc.taxAmount, settledBefore: 0, vatBefore: 0, settled: calc.downPaymentAmount })),
        method: dpInfo.method, reference: inv.dpReference, note: "Down Payment (dicatat saat penerbitan invoice)", isDownPayment: true, proofFileId: inv.dpProofFileId,
        recordedById: actor.userId, cashAccountId: dpInfo.accountId, duplicateOverrideReason: dpOverrideReason,
      },
    });
  }
  await applyLedger(tx, id);

  await writeAudit(tx, actor, {
    action: "invoice.issue", entityType: "Invoice", entityId: id,
    summary: `Invoice ${number} ${wasStatus === "SUBMITTED" ? "disetujui dan " : ""}diterbitkan untuk ${inv.customer.name} (${formatRupiah(calc.totalAmount, "PLAIN")})`,
    before: { status: wasStatus, number: null, submittedById: inv.submittedById },
    after: {
      status: "ISSUED", number, totalAmount: calc.totalAmount, taxAmount: calc.taxAmount, downPayment: calc.downPaymentAmount,
      dueDate, customerName: inv.customer.name, scope: scopeKey, seq, approvedBy: actor.email, recognitionPlans: plans,
    },
  });
  await queueNotification(tx, {
    category: "invoice.issued", userIds: [...new Set([inv.createdById, inv.submittedById].filter((u): u is string => !!u && u !== actor.userId))],
    title: "Invoice diterbitkan", body: `${number} — ${inv.customer.name}`,
    url: `/invoices/${id}`, tag: `invoice-${id}`, dedupeKey: `invoice.issued:${id}`,
  });
  return { invoiceId: id, number, totalAmount: calc.totalAmount, taxAmount: calc.taxAmount, dueDate, customerName: inv.customer.name, scope: scopeKey, seq };
}

// ───────────────────────────── Pembatalan & duplikasi ─────────────────────────────

/**
 * Batalkan invoice terbit. Nomor TETAP melekat pada invoice batal (tidak dipakai ulang), alasan & pelaku tercatat.
 * Invoice dengan pembayaran aktif tidak dapat dibatalkan: balikkan pembayaran dahulu (jejak uang tetap utuh).
 */
export async function cancelInvoice(actor: Actor, id: string, raw: unknown): Promise<{ invoice: InvoiceDto; replacementId: string | null }> {
  assertCan(actor, "invoice:cancel");
  const { reason, createReplacement } = parseInput(cancelSchema, raw);
  const replacementId = await transaction((tx) => cancelInvoiceTx(tx, actor, id, { reason, createReplacement }));
  return { invoice: toInvoiceDto(await loadRow(prisma, id), todayIso(env().APP_TIMEZONE)), replacementId };
}

/** Pembatalan di dalam transaksi pemanggil (mis. refund penuh + batalkan invoice dalam satu langkah). Pemanggil memastikan izin `invoice:cancel`. */
export async function cancelInvoiceTx(tx: Tx, actor: Actor, id: string, opts: { reason: string; createReplacement?: boolean }): Promise<string | null> {
  const { reason, createReplacement } = opts;
  await lockInvoice(tx, id);
  const inv = await tx.invoice.findUniqueOrThrow({ where: { id }, include: { items: { orderBy: { lineNo: "asc" } } } });
  if (inv.status === "CANCELLED") throw Errors.conflict("Invoice ini sudah dibatalkan.");
  if (inv.status === "DRAFT" || inv.status === "SUBMITTED") throw Errors.conflict("Hanya invoice terbit yang dapat dibatalkan. Draft dihapus, pengajuan dikembalikan/ditarik.");
  if (Number(inv.paidAmount) !== 0) {
    throw Errors.conflict("Invoice ini masih memiliki pembayaran tercatat. Refund atau balikkan seluruh pembayaran terlebih dahulu sebelum membatalkan.");
  }
  await tx.invoice.update({
    where: { id },
    data: { status: "CANCELLED", cancelledAt: new Date(), cancelledById: actor.userId, cancelReason: reason, version: { increment: 1 } },
  });
  let newId: string | null = null;
  if (createReplacement) newId = await duplicateTx(tx, actor, inv, { replaces: inv.id });
  await writeAudit(tx, actor, {
    action: "invoice.cancel", entityType: "Invoice", entityId: id,
    summary: `Invoice ${inv.number} dibatalkan`,
    before: { status: "ISSUED", totalAmount: Number(inv.totalAmount) }, after: { status: "CANCELLED", replacementDraftId: newId }, reason,
  });
  return newId;
}

type DupSource = Prisma.InvoiceGetPayload<{ include: { items: true } }>;

/** Salin invoice menjadi DRAFT baru: tanpa nomor, pembayaran, atau status lunas dari sumber. */
async function duplicateTx(tx: Tx, actor: Actor, src: DupSource, opts: { replaces?: string } = {}): Promise<string> {
  const settings = await loadSettingsRow(tx);
  const today = todayIso(env().APP_TIMEZONE);
  const dueDate = computeDueDate(today, src.paymentTermDays, src.dueDateBasis);
  const customer = await tx.customer.findUniqueOrThrow({ where: { id: src.customerId } });
  const copy = await tx.invoice.create({
    data: {
      status: "DRAFT", paymentStatus: "UNPAID", createdById: actor.userId,
      invoiceDate: isoToDate(today), dueDate: isoToDate(dueDate),
      paymentMethod: src.paymentMethod || settings.defaultPaymentMethod, paymentTermDays: src.paymentTermDays, dueDateBasis: src.dueDateBasis,
      reference: src.reference, remark: src.remark, internalNote: src.internalNote,
      customerId: src.customerId, customerNameSnapshot: customer.name, bankAccountId: src.bankAccountId,
      grossAmount: src.grossAmount, discountAmount: src.discountAmount, extraDiscountAmount: src.extraDiscountAmount,
      subtotalAmount: src.subtotalAmount, taxBaseAmount: src.taxBaseAmount, taxAmount: src.taxAmount,
      transportAmount: src.transportAmount, adminAmount: src.adminAmount, surchargeAmount: src.surchargeAmount,
      totalAmount: src.totalAmount, downPaymentAmount: 0n, paidAmount: 0n, balanceAmount: src.totalAmount, paymentNote: src.paymentNote,
      duplicatedFromId: src.id, replacesInvoiceId: opts.replaces ?? null,
      items: {
        create: src.items.map((i) => ({
          lineNo: i.lineNo, productId: i.productId, productCode: i.productCode, programText: i.programText, description: i.description, quantity: i.quantity,
          unit: i.unit, unitPrice: i.unitPrice, grossAmount: i.grossAmount, discountAmount: i.discountAmount, netAmount: i.netAmount,
          taxConfigId: i.taxConfigId, taxSnapshot: i.taxSnapshot ?? Prisma.DbNull,
          programStart: i.programStart, programEnd: i.programEnd, recognition: i.recognition, // periode ikut disalin; periksa kembali sebelum diajukan
        })),
      },
    },
  });
  await writeAudit(tx, actor, {
    action: "invoice.duplicate", entityType: "Invoice", entityId: copy.id,
    summary: `Draft dibuat dari ${src.number ?? "draft"}${opts.replaces ? " (pengganti invoice batal)" : ""}`,
    after: { duplicatedFrom: src.id, replaces: opts.replaces ?? null },
  });
  return copy.id;
}

export async function duplicateInvoice(actor: Actor, id: string): Promise<InvoiceDto> {
  assertCan(actor, "invoice:create");
  const where = visibilityWhere(actor);
  const newId = await transaction(async (tx) => {
    const src = await tx.invoice.findFirst({ where: { id, ...where }, include: { items: { orderBy: { lineNo: "asc" } } } });
    if (!src) throw Errors.notFound("Invoice");
    return duplicateTx(tx, actor, src);
  });
  return toInvoiceDto(await loadRow(prisma, newId), todayIso(env().APP_TIMEZONE));
}

// ───────────────────────────── Daftar & pencarian ─────────────────────────────

export interface InvoiceListQuery {
  q?: string;
  /** #95 (WP-11): saringan lonceng "program berakhir" — keduanya wajib. */
  programEndFrom?: string;
  programEndTo?: string;
  from?: string;
  to?: string;
  customerId?: string;
  status?: "DRAFT" | "SUBMITTED" | "ISSUED" | "CANCELLED";
  /** UNPAID | PARTIALLY_PAID | PAID | OVERDUE (OVERDUE diturunkan dari jatuh tempo) */
  paymentStatus?: "UNPAID" | "PARTIALLY_PAID" | "PAID" | "OVERDUE";
  createdById?: string;
  sort?: "date" | "total" | "due" | "number";
  dir?: "asc" | "desc";
  page?: number;
  pageSize?: number;
}

/**
 * `creditSettled`: ID invoice yang sisa tagihannya habis oleh nota kredit (lihat `creditSettledInvoiceIds`) — dikeluarkan dari filter OVERDUE (WP-05).
 * Pemanggil yang memakai filter OVERDUE wajib mengisinya (`listInvoices`/ekspor melakukannya).
 */
export function buildInvoiceWhere(actor: Actor, f: InvoiceListQuery, today: string, creditSettled: string[] = [], programIds?: string[]): Prisma.InvoiceWhereInput {
  const and: Prisma.InvoiceWhereInput[] = [visibilityWhere(actor)];
  const q = f.q?.trim();
  if (q) and.push({ OR: [{ number: { contains: q, mode: "insensitive" } }, { customerNameSnapshot: { contains: q, mode: "insensitive" } }, { reference: { contains: q, mode: "insensitive" } }] });
  if (f.from) and.push({ invoiceDate: { gte: isoToDate(f.from) } });
  if (f.to) and.push({ invoiceDate: { lte: isoToDate(f.to) } });
  if (f.customerId) and.push({ customerId: f.customerId });
  if (f.createdById) and.push({ createdById: f.createdById });
  if (f.status) and.push({ status: f.status });
  if (f.paymentStatus === "OVERDUE") and.push({ status: "ISSUED", balanceAmount: { gt: 0 }, dueDate: { lt: isoToDate(today) }, ...(creditSettled.length ? { id: { notIn: creditSettled } } : {}) });
  else if (f.paymentStatus) and.push({ status: "ISSUED", paymentStatus: f.paymentStatus });
  if (programIds) and.push({ id: { in: programIds } }); // #95: saringan "program berakhir" (ID dihitung `programIdsFor`)
  return { AND: and };
}

function orderBy(f: InvoiceListQuery): Prisma.InvoiceOrderByWithRelationInput[] {
  const dir = f.dir === "asc" ? "asc" : "desc";
  switch (f.sort) {
    case "total": return [{ totalAmount: dir }, { createdAt: "desc" }];
    case "due": return [{ dueDate: dir }, { createdAt: "desc" }];
    case "number": return [{ numberSeq: { sort: dir, nulls: "last" } }, { createdAt: "desc" }];
    default: return [{ invoiceDate: dir }, { createdAt: "desc" }];
  }
}

const listInclude = { createdBy: { select: { name: true } }, creditNotes: { where: { status: "ISSUED" }, select: { amount: true } } } satisfies Prisma.InvoiceInclude;

export function toListItem(r: Prisma.InvoiceGetPayload<{ include: typeof listInclude }>, today: string): InvoiceListItemDto {
  const dueDate = dateToIso(r.dueDate);
  const credited = creditedOf(r);
  return {
    id: r.id, number: r.number, status: r.status, paymentStatus: r.paymentStatus, isOverdue: isOverdue(r.status, r.balanceAmount, dueDate, today, credited),
    ...creditNoteColumns(r.status, Number(r.balanceAmount), credited),
    invoiceDate: dateToIso(r.invoiceDate), dueDate, customerId: r.customerId, customerName: r.customerNameSnapshot,
    totalAmount: Number(r.totalAmount), paidAmount: Number(r.paidAmount),
    balanceAmount: r.status === "ISSUED" ? Number(r.balanceAmount) : 0,
    createdById: r.createdById, createdByName: r.createdBy.name,
  };
}

/** #95: ID invoice untuk saringan "program berakhir" (keduanya wajib; tanpa saringan → `undefined`). */
async function programIdsFor(f: InvoiceListQuery): Promise<string[] | undefined> {
  if (!f.programEndFrom && !f.programEndTo) return undefined;
  // R6-B3 (review): tanggal yang lolos pola YYYY-MM-DD tetapi tidak ada di kalender (2027-02-30) → 422, bukan RangeError 500.
  for (const k of ["programEndFrom", "programEndTo"] as const) if (f[k] && !isValidIsoDate(f[k])) throw Errors.validation("Tanggal selesai program tidak valid.", { [k]: "Tanggal tidak ada di kalender" });
  if (!f.programEndFrom || !f.programEndTo || f.programEndFrom > f.programEndTo) throw Errors.validation("Rentang tanggal selesai program tidak valid.", { programEndFrom: "Isi tanggal awal ≤ tanggal akhir" });
  // R6-B3 (audit PR #6 A-10): rentang dibatasi ≤ 92 hari (lonceng memakai satu bulan) — saringan rentang lebar ditolak 422, bukan beban kueri besar.
  if (diffDays(f.programEndFrom, f.programEndTo) > PROGRAM_END_MAX_DAYS) throw Errors.validation(`Rentang tanggal selesai program maksimal ${PROGRAM_END_MAX_DAYS} hari.`, { programEndTo: `Maksimal ${PROGRAM_END_MAX_DAYS} hari dari tanggal awal` });
  return (await programsEnding(f.programEndFrom, f.programEndTo)).invoiceIds;
}

export async function listInvoices(actor: Actor, f: InvoiceListQuery = {}): Promise<Paged<InvoiceListItemDto>> {
  const today = todayIso(env().APP_TIMEZONE);
  const where = buildInvoiceWhere(actor, f, today, f.paymentStatus === "OVERDUE" ? await creditSettledInvoiceIds() : [], await programIdsFor(f));
  const pageSize = Math.min(Math.max(f.pageSize ?? 20, 1), 200);
  const page = Math.max(f.page ?? 1, 1);
  const [total, rows] = await Promise.all([
    prisma.invoice.count({ where }),
    prisma.invoice.findMany({ where, include: listInclude, orderBy: orderBy(f), skip: (page - 1) * pageSize, take: pageSize }),
  ]);
  return { items: rows.map((r) => toListItem(r, today)), total, page, pageSize, pageCount: Math.max(Math.ceil(total / pageSize), 1) };
}

/** Untuk ekspor: seluruh hasil filter (maks 20.000 baris), tanpa paginasi. */
export async function listInvoicesForExport(actor: Actor, f: InvoiceListQuery = {}): Promise<InvoiceListItemDto[]> {
  const today = todayIso(env().APP_TIMEZONE);
  const rows = await prisma.invoice.findMany({ where: buildInvoiceWhere(actor, f, today, f.paymentStatus === "OVERDUE" ? await creditSettledInvoiceIds() : [], await programIdsFor(f)), include: listInclude, orderBy: orderBy(f), take: 20_000 });
  return rows.map((r) => toListItem(r, today));
}
