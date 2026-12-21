import "server-only";
import { queueNotification } from "./push";
import { z } from "zod";
import { Prisma, type Vendor } from "@prisma/client";
import { createHash } from "node:crypto";
import { prisma, transaction, type Tx } from "../db";
import { env } from "../env";
import { AppError, Errors } from "../errors";
import { parseInput } from "../validate";
import { actorCan, assertCan, type Actor } from "../actor";
import { diffFields, writeAudit } from "../audit";
import { dateToIso, isoToDate } from "../json";
import { getAccrualStartDate } from "./accrual-settings";
import { createEntryTx, findSimilarEntry, getEntryDtoById, parseEntryInput, type EntryInput } from "./cash-entries";
import { ACCRUAL_MATERIALITY, CASH_AMOUNT_MAX, PROOF_REQUIRED_ABOVE } from "@/lib/accounting/limits";
import { cashEntryCounterBlock } from "@/lib/accounting/accrual/accounts";
import type { AccrualBillPayment, AccrualVendorBill } from "@/lib/accounting/accrual/types";
import { isPastDue, isValidIsoDate } from "@/lib/finance/due-date";
import { refKey } from "@/lib/finance/reference";
import { formatRupiah } from "@/lib/finance/money";
import { formatDateLong, todayIso } from "@/lib/format";
import {
  isoDate, normalizeName, optionalEmail, optionalNpwp, optionalPhone, optionalText, requiredText, rupiah, uuid,
} from "@/lib/validation/common";
import type { CashEntryDto } from "@/lib/finance-types";
import { assertAccrualOpeningOpen } from "./accrual-opening-lock";
import { assertAccrualPeriodOpen } from "./accrual-period-lock";
import type { Paged } from "@/lib/types";

/**
 * ═══════════ TAGIHAN PEMASOK & UTANG USAHA (WP-07, R7/R8, bagian utang usaha R0) ═══════════
 * Data akrual-saja: buku kas TIDAK berubah. Entri kas pembayaran tetap mencatat akun beban sebagai lawan; tautan `vendor_bill_payments`
 * hanya dibaca mesin akrual (bagian yang ditautkan → Dr 2-1100 menggantikan Dr beban).
 *  • Hak akses (§7): catat `bill:record` (Admin/FM langsung berlaku; Staf menunggu persetujuan); setujui/tolak/batalkan `bill:approve`,
 *    maker ≠ checker (juga untuk tolak). Pencatat boleh MENARIK tagihannya sendiri yang masih menunggu (→ CANCELLED; keputusan 7 Des 2026).
 *    Menautkan pembayaran: `expense:record` (Staf hanya entri miliknya yang masih menunggu).
 *  • Baris tagihan HANYA akun beban (aktif, dapat dipakai entri kas, bukan akun kas/bank). PPN masukan = kolom kepala (1-1410).
 *  • `isOpening` ⇔ `billDate` < tanggal mulai buku akrual (diturunkan, bukan pilihan). Tanggal tagihan tidak di masa depan; jatuh tempo ≥ tanggal tagihan.
 *  • Tautan bayar hanya ke tagihan DISETUJUI; entri kas keluar menunggu/disetujui & belum dibalik; akun lawan ∈ akun baris; tagihan bukan pembuka
 *    hanya dibayar entri bertanggal ≥ tanggal tagihan; Σ tautan hidup ≤ total; Σ tautan per entri ≤ nominal entri. Pembalikan entri = tautan
 *    tidak berlaku sejak tanggal pembalikan (diturunkan, tidak disimpan).
 *  • Batal (tagihan disetujui) hanya bila tidak ada pembayaran tertaut yang hidup; tanggal batal = hari ini (≥ tanggal tagihan).
 *  • Kunci buku kas TIDAK berlaku untuk tagihan & tautan (keputusan 7 Des 2026); pembekuan buku akrual menyusul WP-10.
 *  • Pagar akhirnya trigger database (migrasi 20261211000000_vendor_bills).
 */
export const vendorBillLabel = (n: number) => `TP-${String(n).padStart(6, "0")}`;
export const BILL_MATERIALITY_WARNING = "Di bawah batas materialitas (Rp500.000); boleh dicatat langsung sebagai pengeluaran kas saat dibayar.";

type Db = Tx | typeof prisma;
const rp = (n: number) => formatRupiah(n, "PLAIN");
const norm = (v: string | null | undefined) => (v ?? "").trim().replace(/\s+/g, " ").toLowerCase();
const emptyToNull = (v: unknown) => (v === "" ? null : v ?? null);
const today = () => todayIso(env().APP_TIMEZONE);

async function requireStart(db: Db): Promise<string> {
  const S = await getAccrualStartDate(db);
  if (!S) throw Errors.conflict("Buku akrual belum diaktifkan (tanggal mulai buku akrual belum diisi): tagihan pemasok belum dapat dicatat.");
  return S;
}

// ───────────────────────────── Pemasok ─────────────────────────────

export interface VendorDto {
  id: string; name: string; npwp: string | null; contactName: string | null; phone: string | null; email: string | null; address: string | null;
  internalNote: string | null; isActive: boolean; createdAt: string;
}
type VendorRow = Vendor;
export const toVendorDto = (v: VendorRow): VendorDto => ({
  id: v.id, name: v.name, npwp: v.npwp, contactName: v.contactName, phone: v.phone, email: v.email, address: v.address,
  internalNote: v.internalNote, isActive: v.isActive, createdAt: v.createdAt.toISOString(),
});

export const vendorSchema = z.object({
  name: requiredText(2, 160, "Nama pemasok"),
  npwp: optionalNpwp,
  contactName: optionalText(120, "Nama kontak"),
  phone: optionalPhone,
  email: optionalEmail,
  address: optionalText(400, "Alamat"),
  internalNote: optionalText(1000, "Catatan internal"),
  /** Konfirmasi pengguna bahwa ini memang pemasok berbeda walau NPWP/email sama dengan yang sudah ada. */
  confirmDistinct: z.boolean().optional(),
}).strict();

const npwpKeyOf = (npwp: string | null) => { const k = (npwp ?? "").replace(/\D/g, ""); return k === "" ? null : k; };

/**
 * Pencegahan duplikasi pemasok (pola pelanggan):
 *  1. nama ternormalisasi sama → DITOLAK keras (juga unique index `normalizedName`);
 *  2. NPWP (angka saja) atau email sama → ditolak kecuali `confirmDistinct`.
 */
export async function checkVendorDuplicates(tx: Tx, v: { name: string; npwp: string | null; email: string | null; confirmDistinct?: boolean }, excludeId?: string) {
  const normalizedName = normalizeName(v.name);
  if (!normalizedName) throw Errors.validation("Nama pemasok harus mengandung huruf atau angka.", { name: "Nama tidak valid" });
  const npwpKey = npwpKeyOf(v.npwp);
  const or: Prisma.VendorWhereInput[] = [{ normalizedName }];
  if (npwpKey) or.push({ npwpKey });
  if (v.email) or.push({ email: v.email });
  const dups = await tx.vendor.findMany({ where: { OR: or, ...(excludeId ? { id: { not: excludeId } } : {}) }, take: 5 });
  const brief = (d: VendorRow) => ({ id: d.id, name: d.name, npwp: d.npwp, isActive: d.isActive });
  const exact = dups.find((d) => d.normalizedName === normalizedName);
  if (exact) throw Errors.conflict(`Pemasok "${exact.name}" sudah ada${exact.isActive ? "" : " (diarsipkan — aktifkan kembali)"}.`, { duplicates: [brief(exact)] });
  if (dups.length && !v.confirmDistinct) {
    throw Errors.conflict("Ada pemasok dengan NPWP/email yang sama. Periksa daftar berikut sebelum menyimpan.", { duplicates: dups.map(brief), needsConfirmation: true });
  }
  return { normalizedName, npwpKey };
}

const vendorNameTaken = (err: unknown) => err instanceof Prisma.PrismaClientKnownRequestError && err.code === "P2002";

export async function createVendor(actor: Actor, raw: unknown): Promise<VendorDto> {
  assertCan(actor, "bill:record");
  const { confirmDistinct, ...input } = parseInput(vendorSchema, raw);
  try {
    return await transaction(async (tx) => {
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext('vendor-identity'))`;
      const keys = await checkVendorDuplicates(tx, { ...input, confirmDistinct });
      const v = await tx.vendor.create({ data: { ...input, ...keys, createdById: actor.userId } });
      await writeAudit(tx, actor, { action: "vendor.create", entityType: "Vendor", entityId: v.id, summary: `Pemasok ${v.name} dibuat`, after: toVendorDto(v) });
      return toVendorDto(v);
    });
  } catch (err) {
    if (vendorNameTaken(err)) throw Errors.conflict("Pemasok dengan nama yang sama sudah ada.", { duplicates: [] });
    throw err;
  }
}

export async function updateVendor(actor: Actor, id: string, raw: unknown): Promise<VendorDto> {
  assertCan(actor, "bill:record");
  uuid.parse(id);
  const { confirmDistinct, ...input } = parseInput(vendorSchema, raw);
  try {
    return await transaction(async (tx) => {
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext('vendor-identity'))`;
      // K-14: kunci baris pemasok (bentrok dengan FOR SHARE trigger salinan saat persetujuan) agar hitungan tagihan disetujui di bawah tetap berlaku.
      await tx.$queryRaw`SELECT 1 FROM "vendors" WHERE "id" = ${id}::uuid FOR NO KEY UPDATE`;
      const before = await tx.vendor.findUnique({ where: { id } });
      if (!before) throw Errors.notFound("Pemasok");
      // K-14 (#81): nama/NPWP pemasok yang sudah punya tagihan DISETUJUI hanya dapat diubah Finance Manager/Administrator; kontak tetap boleh.
      const identityChanged = input.name !== before.name || (input.npwp ?? null) !== (before.npwp ?? null);
      if (identityChanged && !actorCan(actor, "bill:approve")) {
        const approved = await tx.vendorBill.count({ where: { vendorId: id, approvedAt: { not: null } } });
        if (approved > 0) {
          throw Errors.forbidden(`Nama/NPWP pemasok ini hanya dapat diubah Finance Manager/Administrator karena sudah memiliki ${approved} tagihan disetujui; kontak, alamat, dan catatan tetap dapat Anda ubah.`);
        }
      }
      const keys = await checkVendorDuplicates(tx, { ...input, confirmDistinct }, id);
      const after = await tx.vendor.update({ where: { id }, data: { ...input, ...keys } });
      const d = diffFields(toVendorDto(before) as unknown as Record<string, unknown>, toVendorDto(after) as unknown as Record<string, unknown>);
      if (d.changed.length) {
        await writeAudit(tx, actor, { action: "vendor.update", entityType: "Vendor", entityId: id, summary: `Pemasok ${after.name} diperbarui: ${d.changed.join(", ")}`, before: d.before, after: d.after });
      }
      return toVendorDto(after);
    });
  } catch (err) {
    if (vendorNameTaken(err)) throw Errors.conflict("Pemasok dengan nama yang sama sudah ada.", { duplicates: [] });
    throw err;
  }
}

export async function setVendorActive(actor: Actor, id: string, isActive: boolean): Promise<VendorDto> {
  assertCan(actor, "bill:approve");
  uuid.parse(id);
  return transaction(async (tx) => {
    const before = await tx.vendor.findUnique({ where: { id } });
    if (!before) throw Errors.notFound("Pemasok");
    const after = await tx.vendor.update({ where: { id }, data: { isActive, archivedAt: isActive ? null : new Date() } });
    await writeAudit(tx, actor, {
      action: isActive ? "vendor.unarchive" : "vendor.archive", entityType: "Vendor", entityId: id,
      summary: `Pemasok ${after.name} ${isActive ? "diaktifkan kembali" : "diarsipkan"}`, before: { isActive: before.isActive }, after: { isActive },
    });
    return toVendorDto(after);
  });
}

const canViewBills = (actor: Actor) => actorCan(actor, "finance:view") || actorCan(actor, "bill:record");

const vendorListSchema = z.object({
  q: z.string().trim().max(120).optional(), status: z.enum(["active", "archived", "all"]).optional(),
  page: z.number().int().min(1).optional(), pageSize: z.number().int().min(1).max(100).optional(),
});

export async function listVendors(actor: Actor, raw: unknown = {}): Promise<Paged<VendorDto & { openBills: number; outstanding: number; hasApprovedBills: boolean }>> {
  if (!canViewBills(actor)) throw Errors.forbidden();
  const q = parseInput(vendorListSchema, raw ?? {});
  const where: Prisma.VendorWhereInput = {
    ...(q.status === "archived" ? { isActive: false } : q.status === "all" ? {} : { isActive: true }),
    ...(q.q ? { OR: [{ name: { contains: q.q, mode: "insensitive" } }, { npwp: { contains: q.q } }, { email: { contains: q.q, mode: "insensitive" } }] } : {}),
  };
  const pageSize = q.pageSize ?? 25, page = q.page ?? 1;
  const [total, rows] = await Promise.all([
    prisma.vendor.count({ where }),
    prisma.vendor.findMany({ where, orderBy: { name: "asc" }, skip: (page - 1) * pageSize, take: pageSize }),
  ]);
  const open = rows.length ? await openByVendor(prisma, rows.map((r) => r.id)) : new Map<string, { count: number; outstanding: number }>();
  // K-14: pemasok bertagihan DISETUJUI (termasuk yang kemudian dibatalkan) → nama/NPWP terkunci bagi Staf.
  const approved = rows.length ? new Set((await prisma.vendorBill.groupBy({ by: ["vendorId"], where: { vendorId: { in: rows.map((r) => r.id) }, approvedAt: { not: null } } })).map((r) => r.vendorId)) : new Set<string>();
  return {
    items: rows.map((v) => ({ ...toVendorDto(v), openBills: open.get(v.id)?.count ?? 0, outstanding: open.get(v.id)?.outstanding ?? 0, hasApprovedBills: approved.has(v.id) })),
    total, page, pageSize, pageCount: Math.max(Math.ceil(total / pageSize), 1),
  };
}

export async function getVendor(actor: Actor, id: string): Promise<VendorDto> {
  if (!canViewBills(actor)) throw Errors.forbidden();
  uuid.parse(id);
  const v = await prisma.vendor.findUnique({ where: { id } });
  if (!v) throw Errors.notFound("Pemasok");
  return toVendorDto(v);
}

/** Σ sisa tagihan DISETUJUI per pemasok (pembayaran berlaku = entri disetujui & belum dibalik). */
async function openByVendor(db: Db, vendorIds: string[]) {
  const rows = await db.$queryRaw<{ vendorId: string; count: bigint; outstanding: bigint }[]>`
    SELECT b."vendorId", COUNT(*)::bigint AS count, SUM(b."total" - COALESCE(p.paid, 0))::bigint AS outstanding
      FROM "vendor_bills" b
      LEFT JOIN LATERAL (${paidSubquery()}) p ON TRUE
     WHERE b."status" = 'APPROVED' AND b."vendorId" = ANY(${vendorIds}::uuid[]) AND b."total" > COALESCE(p.paid, 0)
     GROUP BY b."vendorId"`;
  return new Map(rows.map((r) => [r.vendorId, { count: Number(r.count), outstanding: Number(r.outstanding) }]));
}

/** Σ tautan BERLAKU tagihan `b` (entri disetujui, belum dibalik). Dipakai sebagai LATERAL dengan alias tagihan `b`. */
const paidSubquery = () => Prisma.sql`
  SELECT SUM(p."amount") AS paid FROM "vendor_bill_payments" p JOIN "cash_entries" e ON e."id" = p."cashEntryId"
   WHERE p."billId" = b."id" AND e."status" = 'APPROVED' AND NOT EXISTS (SELECT 1 FROM "cash_entries" r WHERE r."reversesEntryId" = e."id")`;

// ───────────────────────────── Tagihan ─────────────────────────────

const amount = (label: string) => rupiah(label).max(CASH_AMOUNT_MAX, `${label} melebihi batas wajar`);

export const billInputSchema = z.object({
  vendorId: uuid,
  billNumber: requiredText(1, 80, "Nomor tagihan pemasok"),
  billDate: isoDate.refine(isValidIsoDate, "Tanggal tidak valid"),
  /** Bawaan: sama dengan tanggal tagihan. */
  dueDate: z.preprocess(emptyToNull, isoDate.refine(isValidIsoDate, "Tanggal tidak valid").nullable()).optional(),
  description: requiredText(3, 300, "Keterangan"),
  vatAmount: amount("PPN masukan").optional().default(0),
  proofFileId: z.preprocess(emptyToNull, uuid.nullable()).optional(),
  lines: z.array(z.object({
    accountId: uuid,
    amount: amount("Nominal baris").min(1, "Nominal baris harus lebih dari 0"),
    description: optionalText(200, "Keterangan baris"),
  }).strict()).min(1, "Tagihan minimal satu baris").max(20, "Tagihan maksimal 20 baris"),
  requestKey: z.preprocess((v) => (v === "" || v === null ? undefined : v), uuid.optional()),
  confirmDuplicate: z.boolean().optional(),
  duplicateReason: z.string().trim().max(300).optional(),
}).strict();
export type BillInput = z.infer<typeof billInputSchema>;

const billHash = (i: BillInput) => createHash("sha256").update(JSON.stringify([
  i.vendorId, refKey(i.billNumber), i.billDate, i.dueDate ?? null, norm(i.description), i.vatAmount, i.proofFileId ?? null,
  i.lines.map((l) => [l.accountId, l.amount, norm(l.description)]),
])).digest("hex");

export type VendorBillStatus = "PENDING" | "APPROVED" | "REJECTED" | "CANCELLED";
export const VENDOR_BILL_STATUS_LABEL: Record<VendorBillStatus, string> = {
  PENDING: "Menunggu persetujuan", APPROVED: "Disetujui", REJECTED: "Ditolak", CANCELLED: "Dibatalkan",
};

export interface VendorBillPaymentDto {
  id: string; cashEntryId: string; amount: number; entryDate: string; entryAmount: number; entryStatus: "PENDING" | "APPROVED" | "REJECTED";
  /** PAID = entri disetujui & belum dibalik; PENDING = entri menunggu persetujuan (mencadangkan sisa); VOID = entri ditolak/dibalik (tidak berlaku). */
  state: "PAID" | "PENDING" | "VOID"; reversedOn: string | null; cashAccountName: string; counterCode: string; description: string;
  createdByName: string; createdAt: string;
}
export interface VendorBillDto {
  id: string; number: string; vendorId: string; /** K-14: salinan saat disetujui; nama terkini bila belum disetujui. */ vendorName: string; vendorNpwp: string | null; billNumber: string; billDate: string; dueDate: string; description: string;
  status: VendorBillStatus; statusLabel: string; isOpening: boolean; proofFileId: string | null; total: number; vatAmount: number; subtotal: number;
  lines: { lineNo: number; accountId: string; code: string; name: string; amount: number; description: string | null }[];
  payments: VendorBillPaymentDto[];
  /** Σ pembayaran berlaku. */ paid: number;
  /** Σ pembayaran pada entri yang masih menunggu persetujuan. */ pendingPayment: number;
  /** Tagihan disetujui: total − dibayar; selain itu 0. */ remaining: number;
  /** Yang masih dapat ditautkan: sisa − menunggu. */ available: number;
  overdue: boolean; belowMateriality: boolean;
  createdById: string; createdByName: string; createdAt: string;
  approvedByName: string | null; approvedAt: string | null; approvedDirectly: boolean;
  rejectedByName: string | null; rejectedAt: string | null; rejectionReason: string | null;
  cancelledByName: string | null; cancelledAt: string | null; cancelDate: string | null; cancelReason: string | null;
}

const billInclude = {
  vendor: { select: { name: true, npwp: true } },
  createdBy: { select: { name: true } }, approvedBy: { select: { name: true } }, rejectedBy: { select: { name: true } }, cancelledBy: { select: { name: true } },
  lines: { orderBy: { lineNo: "asc" }, include: { account: { select: { code: true, name: true } } } },
  payments: {
    orderBy: { createdAt: "asc" },
    include: {
      createdBy: { select: { name: true } },
      cashEntry: {
        select: {
          id: true, entryDate: true, amount: true, status: true, description: true, cashAccount: { select: { name: true } }, counterAccount: { select: { code: true } },
          reversal: { select: { entryDate: true } },
        },
      },
    },
  },
} satisfies Prisma.VendorBillInclude;
type BillRow = Prisma.VendorBillGetPayload<{ include: typeof billInclude }>;

/** K-14 (#81): identitas pemasok pada tagihan = salinan saat disetujui; belum disetujui → data pemasok terkini. */
export const billVendorName = (b: { vendorNameSnapshot: string | null; vendor: { name: string } }) => b.vendorNameSnapshot ?? b.vendor.name;
export const billVendorNpwp = (b: { approvedAt: Date | null; vendorNpwpSnapshot: string | null; vendor: { npwp: string | null } }) => (b.approvedAt ? b.vendorNpwpSnapshot : b.vendor.npwp);

const paymentState = (e: BillRow["payments"][number]["cashEntry"]): VendorBillPaymentDto["state"] =>
  e.status === "APPROVED" && !e.reversal ? "PAID" : e.status === "PENDING" ? "PENDING" : "VOID";

export function toVendorBillDto(b: BillRow, asOf = today()): VendorBillDto {
  const payments = b.payments.map((p): VendorBillPaymentDto => ({
    id: p.id, cashEntryId: p.cashEntryId, amount: Number(p.amount), entryDate: dateToIso(p.cashEntry.entryDate), entryAmount: Number(p.cashEntry.amount),
    entryStatus: p.cashEntry.status as VendorBillPaymentDto["entryStatus"], state: paymentState(p.cashEntry),
    reversedOn: p.cashEntry.reversal ? dateToIso(p.cashEntry.reversal.entryDate) : null, cashAccountName: p.cashEntry.cashAccount.name,
    counterCode: p.cashEntry.counterAccount.code, description: p.cashEntry.description, createdByName: p.createdBy.name, createdAt: p.createdAt.toISOString(),
  }));
  const total = Number(b.total), vat = Number(b.vatAmount);
  const paid = payments.filter((p) => p.state === "PAID").reduce((s, p) => s + p.amount, 0);
  const pendingPayment = payments.filter((p) => p.state === "PENDING").reduce((s, p) => s + p.amount, 0);
  const remaining = b.status === "APPROVED" ? total - paid : 0;
  const dueDate = dateToIso(b.dueDate);
  return {
    id: b.id, number: vendorBillLabel(b.numberSeq), vendorId: b.vendorId, vendorName: billVendorName(b), vendorNpwp: billVendorNpwp(b), billNumber: b.billNumber, billDate: dateToIso(b.billDate), dueDate,
    description: b.description, status: b.status, statusLabel: VENDOR_BILL_STATUS_LABEL[b.status], isOpening: b.isOpening, proofFileId: b.proofFileId,
    total, vatAmount: vat, subtotal: total - vat,
    lines: b.lines.map((l) => ({ lineNo: l.lineNo, accountId: l.coaAccountId, code: l.account.code, name: l.account.name, amount: Number(l.amount), description: l.description })),
    payments, paid, pendingPayment, remaining, available: Math.max(remaining - pendingPayment, 0),
    overdue: b.status === "APPROVED" && remaining > 0 && isPastDue(dueDate, asOf), belowMateriality: total < ACCRUAL_MATERIALITY,
    createdById: b.createdById, createdByName: b.createdBy.name, createdAt: b.createdAt.toISOString(),
    approvedByName: b.approvedBy?.name ?? null, approvedAt: b.approvedAt?.toISOString() ?? null, approvedDirectly: b.approvedById !== null && b.approvedById === b.createdById,
    rejectedByName: b.rejectedBy?.name ?? null, rejectedAt: b.rejectedAt?.toISOString() ?? null, rejectionReason: b.rejectionReason,
    cancelledByName: b.cancelledBy?.name ?? null, cancelledAt: b.cancelledAt?.toISOString() ?? null, cancelDate: b.cancelDate ? dateToIso(b.cancelDate) : null, cancelReason: b.cancelReason,
  };
}

const getBillDto = async (id: string, db: Db = prisma) => toVendorBillDto(await db.vendorBill.findUniqueOrThrow({ where: { id }, include: billInclude }));

async function lockBill(tx: Tx, id: string): Promise<void> {
  const r = await tx.$queryRaw<{ id: string }[]>`SELECT id FROM vendor_bills WHERE id = ${id}::uuid FOR UPDATE`;
  if (r.length === 0) throw Errors.notFound("Tagihan pemasok");
}

export interface SimilarVendorBillDto { id: string; number: string; billNumber: string; billDate: string; total: number; status: VendorBillStatus; createdByName: string }
const DUP_WINDOW_DAYS = 7;
const shiftDate = (date: string, days: number) => new Date(Date.parse(`${date}T00:00:00Z`) + days * 86_400_000).toISOString().slice(0, 10);

/** Tagihan pemasok baru. Jalur UI/API (`requireKey`): ID permintaan (kirim ulang aman) + deteksi tagihan serupa. */
export async function createVendorBill(actor: Actor, raw: unknown, opts: { requireKey?: boolean } = {}): Promise<VendorBillDto & { replayed?: boolean }> {
  assertCan(actor, "bill:record");
  const input = parseInput(billInputSchema, raw);
  if (!opts.requireKey) return getBillDto(await transaction((tx) => createVendorBillTx(tx, actor, input)));
  if (!input.requestKey) throw Errors.validation("ID permintaan wajib disertakan.", { requestKey: "Muat ulang halaman lalu coba lagi" });
  const key = input.requestKey;
  const hash = billHash(input);
  const res = await transaction(async (tx): Promise<{ id: string; replayed: boolean }> => {
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${`vendor-bill-key:${key}`}, 0))`;
    const prev = await tx.vendorBill.findUnique({ where: { requestKey: key }, select: { id: true, createdById: true, requestHash: true } });
    if (prev) {
      if (prev.createdById !== actor.userId || prev.requestHash !== hash) {
        throw Errors.conflict("ID permintaan ini sudah dipakai untuk tagihan lain (isi berbeda). Periksa daftar tagihan sebelum mengirim ulang.", { reason: "REQUEST_KEY_MISMATCH" });
      }
      return { id: prev.id, replayed: true };
    }
    return { id: await createVendorBillTx(tx, actor, input, { requestKey: key, requestHash: hash, dedupe: true }), replayed: false };
  });
  return { ...(await getBillDto(res.id)), ...(res.replayed ? { replayed: true } : {}) };
}

/** Dipakai juga oleh impor G0-3 wizard saldo awal akrual (WP-09) di dalam transaksi impornya. */
export async function createVendorBillTx(tx: Tx, actor: Actor, input: BillInput, extra: { requestKey?: string; requestHash?: string; dedupe?: boolean } = {}): Promise<string> {
  assertCan(actor, "bill:record");
  const S = await requireStart(tx);
  const now = today();
  if (input.billDate > now) throw Errors.validation("Tanggal tagihan tidak boleh di masa depan.", { billDate: "Tidak boleh di masa depan" });
  const dueDate = input.dueDate ?? input.billDate;
  if (dueDate < input.billDate) throw Errors.validation("Jatuh tempo tidak boleh sebelum tanggal tagihan.", { dueDate: `Minimal ${input.billDate}` });
  const billNumberKey = refKey(input.billNumber);
  if (!billNumberKey) throw Errors.validation("Nomor tagihan pemasok harus mengandung huruf atau angka.", { billNumber: "Nomor tidak valid" });

  const vendor = await tx.vendor.findUnique({ where: { id: input.vendorId } });
  if (!vendor || !vendor.isActive) throw Errors.validation("Pemasok tidak ditemukan atau sudah diarsipkan.", { vendorId: "Pilih pemasok aktif" });

  const accounts = await tx.coaAccount.findMany({ where: { id: { in: input.lines.map((l) => l.accountId) } } });
  const byId = new Map(accounts.map((a) => [a.id, a]));
  const cashCoa = new Set((await tx.cashAccount.findMany({ select: { coaAccountId: true } })).map((c) => c.coaAccountId));
  input.lines.forEach((l, i) => {
    const a = byId.get(l.accountId);
    const key = `lines.${i}.accountId`;
    if (!a || !a.isActive || !a.manualEntry || cashEntryCounterBlock(a.code)) throw Errors.validation(`Baris ${i + 1}: akun tidak tersedia.`, { [key]: "Pilih akun beban aktif" });
    if (cashCoa.has(a.id)) throw Errors.validation(`Baris ${i + 1}: akun ${a.code} dipetakan ke kas/bank.`, { [key]: "Akun kas/bank tidak boleh" });
    if (a.type !== "BEBAN") throw Errors.validation(`Baris ${i + 1}: tagihan pemasok hanya boleh memakai akun beban (${a.code} bukan beban).`, { [key]: "Hanya akun beban" });
  });
  const subtotal = input.lines.reduce((s, l) => s + l.amount, 0);
  const total = subtotal + input.vatAmount;
  if (total > CASH_AMOUNT_MAX) throw Errors.validation("Total tagihan melebihi batas wajar.", { lines: "Total terlalu besar" });

  if (total > PROOF_REQUIRED_ABOVE && !input.proofFileId) {
    throw Errors.validation(`Tagihan di atas ${rp(PROOF_REQUIRED_ABOVE)} wajib melampirkan bukti (scan/foto tagihan).`, { proofFileId: `Bukti wajib untuk tagihan di atas ${rp(PROOF_REQUIRED_ABOVE)}` });
  }
  if (input.proofFileId) {
    const f = await tx.storedFile.findUnique({ where: { id: input.proofFileId }, select: { kind: true, uploadedById: true } });
    if (f?.kind !== "EXPENSE_PROOF" || f.uploadedById !== actor.userId) throw Errors.validation("Bukti tidak valid.", { proofFileId: "File tidak valid" });
  }

  // Nomor tagihan sama dari pemasok yang sama (tagihan hidup) → ditolak keras; nilai sama ±7 hari → peringatan (dapat dilanjutkan dengan alasan).
  await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${`vendor-bill-dup:${input.vendorId}`}, 0))`;
  const sameNumber = await tx.vendorBill.findFirst({
    where: { vendorId: input.vendorId, billNumberKey, status: { in: ["PENDING", "APPROVED"] } }, select: { numberSeq: true, billDate: true },
  });
  if (sameNumber) {
    throw Errors.conflict(`Nomor tagihan ${input.billNumber} dari ${vendor.name} sudah tercatat (${vendorBillLabel(sameNumber.numberSeq)}, ${dateToIso(sameNumber.billDate)}).`, { reason: "BILL_NUMBER_EXISTS" });
  }
  let similar: SimilarVendorBillDto | null = null;
  if (extra.dedupe) {
    const s = await tx.vendorBill.findFirst({
      where: {
        vendorId: input.vendorId, total: BigInt(total), status: { in: ["PENDING", "APPROVED"] },
        billDate: { gte: isoToDate(shiftDate(input.billDate, -DUP_WINDOW_DAYS)), lte: isoToDate(shiftDate(input.billDate, DUP_WINDOW_DAYS)) },
      },
      include: { createdBy: { select: { name: true } } }, orderBy: { numberSeq: "desc" },
    });
    if (s) {
      similar = { id: s.id, number: vendorBillLabel(s.numberSeq), billNumber: s.billNumber, billDate: dateToIso(s.billDate), total: Number(s.total), status: s.status, createdByName: s.createdBy.name };
      if (!input.confirmDuplicate) {
        throw new AppError("DUPLICATE_SUSPECTED",
          `Tagihan ${vendor.name} senilai ${rp(total)} sudah tercatat (${similar.number}, no. ${similar.billNumber}, tanggal ${similar.billDate}, oleh ${similar.createdByName}). Periksa apakah ini tagihan yang sama.`,
          undefined, { reason: "SIMILAR_BILL", similar });
      }
      if ((input.duplicateReason ?? "").trim().length < 5) {
        throw Errors.validation("Alasan pencatatan terpisah wajib diisi (minimal 5 karakter).", { duplicateReason: "Wajib diisi, minimal 5 karakter" });
      }
    }
  }

  const approvedDirectly = actorCan(actor, "bill:approve");
  const isOpening = input.billDate < S;
  if (isOpening) await assertAccrualOpeningOpen(tx, "tagihan pemasok pembuka");
  else await assertAccrualPeriodOpen(tx, input.billDate, "tagihan pemasok", "billDate"); // WP-10: periode akrual beku
  let b;
  try {
    b = await tx.vendorBill.create({
      data: {
        vendorId: input.vendorId, billNumber: input.billNumber, billNumberKey, billDate: isoToDate(input.billDate), dueDate: isoToDate(dueDate),
        description: input.description, isOpening, proofFileId: input.proofFileId ?? null, total: BigInt(total), vatAmount: BigInt(input.vatAmount),
        createdById: actor.userId, requestKey: extra.requestKey ?? null, requestHash: extra.requestKey ? (extra.requestHash ?? null) : null,
        duplicateOverrideReason: similar ? input.duplicateReason!.trim() : null,
        ...(approvedDirectly ? { status: "APPROVED", approvedById: actor.userId, approvedAt: new Date() } : { status: "PENDING" }),
        lines: { create: input.lines.map((l, i) => ({ lineNo: i + 1, coaAccountId: l.accountId, amount: BigInt(l.amount), description: l.description })) },
      },
    });
  } catch (err) {
    if (err instanceof Prisma.PrismaClientKnownRequestError && err.code === "P2002") {
      throw Errors.conflict(`Nomor tagihan ${input.billNumber} dari ${vendor.name} sudah tercatat.`, { reason: "BILL_NUMBER_EXISTS" });
    }
    throw err;
  }
  await writeAudit(tx, actor, {
    action: "vendorbill.create", entityType: "VendorBill", entityId: b.id,
    summary: `Tagihan pemasok ${vendorBillLabel(b.numberSeq)} ${b.vendorNameSnapshot ?? vendor.name} no. ${input.billNumber} ${rp(total)}${isOpening ? " (pembuka)" : ""}${approvedDirectly ? "" : " — menunggu persetujuan"}`,
    after: {
      number: vendorBillLabel(b.numberSeq), vendor: b.vendorNameSnapshot ?? vendor.name, billNumber: input.billNumber, billDate: input.billDate, dueDate, total, vat: input.vatAmount, isOpening, status: b.status,
      lines: input.lines.map((l) => ({ account: byId.get(l.accountId)!.code, amount: l.amount })), requestKey: extra.requestKey ?? null,
      ...(similar ? { duplicateOverride: { ofBillId: similar.id, reason: input.duplicateReason!.trim() } } : {}),
    },
  });
  // WP-11: push untuk penyetuju — ikut transaksi (batal bersama pencatatan); maker ≠ checker (pencatat tidak dikirimi); isi tanpa nominal.
  if (!approvedDirectly) {
    await queueNotification(tx, {
      category: "bill.pending", exceptUserId: actor.userId, title: "Tagihan pemasok menunggu persetujuan",
      body: `${vendorBillLabel(b.numberSeq)} ${vendor.name} — dicatat oleh ${actor.name}`, url: `/bills/${b.id}`, tag: `bill-${b.id}`,
      dedupeKey: `bill.pending:${b.id}`,
    });
  }
  return b.id;
}

/** Pemulihan setelah koneksi terputus: tagihan milik pengguna ini menurut ID permintaannya, atau `null`. */
export async function getVendorBillByRequestKey(actor: Actor, key: string): Promise<VendorBillDto | null> {
  assertCan(actor, "bill:record");
  const k = parseInput(z.object({ key: uuid }), { key }).key;
  const b = await prisma.vendorBill.findFirst({ where: { requestKey: k, createdById: actor.userId }, select: { id: true } });
  return b ? getBillDto(b.id) : null;
}

export const billDecisionSchema = z.object({ reason: z.string().trim().min(5, "Alasan minimal 5 karakter").max(300) }).strict();

export async function approveVendorBill(actor: Actor, id: string): Promise<VendorBillDto> {
  assertCan(actor, "bill:approve");
  uuid.parse(id);
  await transaction(async (tx) => {
    await lockBill(tx, id);
    const b = await tx.vendorBill.findUniqueOrThrow({ where: { id }, include: { vendor: { select: { name: true } } } });
    if (b.status !== "PENDING") throw Errors.conflict(b.status === "APPROVED" ? "Tagihan ini sudah disetujui." : "Hanya tagihan yang menunggu persetujuan yang dapat disetujui.");
    if (b.createdById === actor.userId) throw Errors.forbidden("Anda tidak dapat menyetujui tagihan yang Anda catat sendiri.");
    if (!b.isOpening) await assertAccrualPeriodOpen(tx, dateToIso(b.billDate), "persetujuan tagihan pemasok", "billDate"); // WP-10: tolak lalu catat ulang bertanggal baru
    // K-14: salinan nama/NPWP diisi trigger saat persetujuan — nilai yang dikembalikan UPDATE (RETURNING) dipakai untuk audit.
    const u = await tx.vendorBill.update({ where: { id }, data: { status: "APPROVED", approvedById: actor.userId, approvedAt: new Date() } });
    await writeAudit(tx, actor, {
      action: "vendorbill.approve", entityType: "VendorBill", entityId: id, summary: `Tagihan pemasok ${vendorBillLabel(b.numberSeq)} ${u.vendorNameSnapshot ?? b.vendor.name} ${rp(Number(b.total))} disetujui`,
      before: { status: "PENDING" }, after: { status: "APPROVED", vendorName: u.vendorNameSnapshot, vendorNpwp: u.vendorNpwpSnapshot },
    });
  });
  return getBillDto(id);
}

export async function rejectVendorBill(actor: Actor, id: string, raw: unknown): Promise<VendorBillDto> {
  assertCan(actor, "bill:approve");
  uuid.parse(id);
  const { reason } = parseInput(billDecisionSchema, raw);
  await transaction(async (tx) => {
    await lockBill(tx, id);
    const b = await tx.vendorBill.findUniqueOrThrow({ where: { id } });
    if (b.status !== "PENDING") throw Errors.conflict("Hanya tagihan yang menunggu persetujuan yang dapat ditolak.");
    if (b.createdById === actor.userId) throw Errors.forbidden("Anda tidak dapat menolak tagihan yang Anda catat sendiri. Tarik tagihan bila tidak jadi diajukan.");
    await tx.vendorBill.update({ where: { id }, data: { status: "REJECTED", rejectedById: actor.userId, rejectedAt: new Date(), rejectionReason: reason } });
    await writeAudit(tx, actor, {
      action: "vendorbill.reject", entityType: "VendorBill", entityId: id, summary: `Tagihan pemasok ${vendorBillLabel(b.numberSeq)} ditolak`,
      before: { status: "PENDING" }, after: { status: "REJECTED" }, reason,
    });
  });
  return getBillDto(id);
}

const withdrawSchema = z.object({ reason: z.string().trim().max(300).optional() }).strict();

/** Pencatat menarik tagihannya sendiri yang masih menunggu (→ CANCELLED; riwayat tetap ada, nomor tagihan boleh dicatat ulang). */
export async function withdrawVendorBill(actor: Actor, id: string, raw: unknown = {}): Promise<VendorBillDto> {
  assertCan(actor, "bill:record");
  uuid.parse(id);
  const input = parseInput(withdrawSchema, raw ?? {});
  const reason = input.reason && input.reason.length >= 5 ? input.reason : "Ditarik oleh pencatat";
  await transaction(async (tx) => {
    await lockBill(tx, id);
    const b = await tx.vendorBill.findUniqueOrThrow({ where: { id } });
    if (b.createdById !== actor.userId) throw Errors.forbidden("Hanya pencatat yang dapat menarik tagihan yang menunggu persetujuan.");
    if (b.status !== "PENDING") throw Errors.conflict("Hanya tagihan yang masih menunggu persetujuan yang dapat ditarik.");
    const date = [today(), dateToIso(b.billDate)].sort().at(-1)!;
    await tx.vendorBill.update({ where: { id }, data: { status: "CANCELLED", cancelledById: actor.userId, cancelledAt: new Date(), cancelDate: isoToDate(date), cancelReason: reason } });
    await writeAudit(tx, actor, {
      action: "vendorbill.withdraw", entityType: "VendorBill", entityId: id, summary: `Tagihan pemasok ${vendorBillLabel(b.numberSeq)} ditarik oleh pencatat`,
      before: { status: "PENDING" }, after: { status: "CANCELLED" }, reason,
    });
  });
  return getBillDto(id);
}

/** Pembatalan tagihan yang sudah disetujui: hanya bila tidak ada pembayaran tertaut yang hidup. Tanggal batal = hari ini (≥ tanggal tagihan). */
export async function cancelVendorBill(actor: Actor, id: string, raw: unknown): Promise<VendorBillDto> {
  assertCan(actor, "bill:approve");
  uuid.parse(id);
  const { reason } = parseInput(billDecisionSchema, raw);
  await transaction(async (tx) => {
    await lockBill(tx, id);
    const b = await tx.vendorBill.findUniqueOrThrow({ where: { id }, include: { vendor: { select: { name: true } } } });
    if (b.status !== "APPROVED") throw Errors.conflict(b.status === "PENDING" ? "Tagihan yang menunggu persetujuan ditolak atau ditarik, bukan dibatalkan." : "Tagihan ini tidak dapat dibatalkan.");
    const live = await reservedOf(tx, id);
    if (live > 0) throw Errors.conflict(`Tagihan ini sudah (atau sedang) dibayar ${rp(live)}. Balikkan/tolak dulu entri kas pembayarannya, lalu batalkan tagihan.`, { reason: "BILL_HAS_PAYMENTS" });
    const date = [today(), dateToIso(b.billDate)].sort().at(-1)!;
    await assertAccrualPeriodOpen(tx, date, "pembatalan tagihan pemasok", "reason"); // WP-10
    await tx.vendorBill.update({ where: { id }, data: { status: "CANCELLED", cancelledById: actor.userId, cancelledAt: new Date(), cancelDate: isoToDate(date), cancelReason: reason } });
    await writeAudit(tx, actor, {
      action: "vendorbill.cancel", entityType: "VendorBill", entityId: id, summary: `Tagihan pemasok ${vendorBillLabel(b.numberSeq)} ${b.vendorNameSnapshot ?? b.vendor.name} ${rp(Number(b.total))} dibatalkan`,
      before: { status: "APPROVED" }, after: { status: "CANCELLED", cancelDate: date }, reason,
    });
  });
  return getBillDto(id);
}

/** Σ tautan HIDUP (mencadangkan sisa): entri menunggu/disetujui yang belum dibalik. */
async function reservedOf(tx: Tx, billId: string): Promise<number> {
  const r = await tx.$queryRaw<{ s: bigint | null }[]>`
    SELECT SUM(p."amount")::bigint AS s FROM "vendor_bill_payments" p JOIN "cash_entries" e ON e."id" = p."cashEntryId"
     WHERE p."billId" = ${billId}::uuid AND e."status" IN ('PENDING', 'APPROVED')
       AND NOT EXISTS (SELECT 1 FROM "cash_entries" r WHERE r."reversesEntryId" = e."id")`;
  return Number(r[0]?.s ?? 0);
}

/**
 * Sisa yang dapat DITAUTKAN untuk entri bertanggal `entryDate`: total − Σ tautan yang berlaku terbesar pada tanggal mana pun ≥ entryDate.
 * Selain tautan hidup, tautan yang entrinya sudah dibalik tetap berlaku pada [tanggal entri, tanggal pembalikan) — entri baru yang
 * bertanggal mundur ke dalam rentang itu akan membuat tagihan "terbayar dua kali" pada tanggal lampau (dan buku akrual menolaknya).
 */
async function linkCapacity(tx: Tx, billId: string, total: number, entryDate: string): Promise<number> {
  const rows = await tx.$queryRaw<{ amount: bigint; d: Date; r: Date | null }[]>`
    SELECT p."amount"::bigint AS amount, e."entryDate" AS d,
           (SELECT MIN(x."entryDate") FROM "cash_entries" x WHERE x."reversesEntryId" = e."id") AS r
      FROM "vendor_bill_payments" p JOIN "cash_entries" e ON e."id" = p."cashEntryId"
     WHERE p."billId" = ${billId}::uuid AND e."status" IN ('PENDING', 'APPROVED')`;
  const links = rows.map((x) => ({ amount: Number(x.amount), d: dateToIso(x.d), r: x.r ? dateToIso(x.r) : null }));
  const checkpoints = [entryDate, ...links.map((l) => l.d).filter((d) => d > entryDate)];
  const peak = Math.max(...checkpoints.map((t) => links.filter((l) => l.d <= t && !(l.r !== null && l.r <= t)).reduce((s, l) => s + l.amount, 0)), 0);
  const live = links.filter((l) => l.r === null).reduce((s, l) => s + l.amount, 0);
  return total - Math.max(peak, live);
}

/** Entri kas ini punya tautan tagihan pemasok yang masih berlaku (dipakai aksi Koreksi rekonsiliasi bank). */
export async function entryBillLinks(db: Db, cashEntryId: string): Promise<{ billId: string; number: string; amount: number }[]> {
  const rows = await db.vendorBillPayment.findMany({ where: { cashEntryId }, include: { bill: { select: { numberSeq: true } } } });
  return rows.map((r) => ({ billId: r.billId, number: vendorBillLabel(r.bill.numberSeq), amount: Number(r.amount) }));
}

interface LinkTarget { id: string; proofFileId: string | null; numberSeq: number; status: VendorBillStatus; billDate: Date; isOpening: boolean; total: bigint; vendorName: string; accounts: Set<string> }
async function lockLinkTarget(tx: Tx, billId: string): Promise<LinkTarget> {
  await lockBill(tx, billId);
  const b = await tx.vendorBill.findUniqueOrThrow({ where: { id: billId }, include: { lines: { select: { coaAccountId: true } }, vendor: { select: { name: true } } } });
  if (b.status !== "APPROVED") throw Errors.conflict("Hanya tagihan yang sudah disetujui yang dapat dibayar.");
  return { id: b.id, proofFileId: b.proofFileId, numberSeq: b.numberSeq, status: b.status, billDate: b.billDate, isOpening: b.isOpening, total: b.total, vendorName: b.vendorNameSnapshot ?? b.vendor.name, accounts: new Set(b.lines.map((l) => l.coaAccountId)) };
}
/** Keputusan 7 Des 2026: bukti tagihan (scan tagihan pemasok) bukan bukti pembayaran. Unggah ulang berkas yang sama mengembalikan berkas lama (dedup sha256). */
const BILL_PROOF_AS_PAYMENT = "Bukti tagihan tidak dapat dipakai sebagai bukti pembayaran. Lampirkan bukti transfer/kuitansi pembayaran.";
function checkLinkFits(b: LinkTarget, e: { counterAccountId: string; entryDate: string; amount: number; proofFileId?: string | null }, available: number) {
  if (b.proofFileId && e.proofFileId === b.proofFileId) throw Errors.validation(BILL_PROOF_AS_PAYMENT, { proofFileId: "Bukti tagihan, bukan bukti bayar" });
  if (!b.accounts.has(e.counterAccountId)) throw Errors.validation("Kategori entri kas harus salah satu akun beban pada tagihan.", { counterAccountId: "Pilih akun dari baris tagihan" });
  if (!b.isOpening && e.entryDate < dateToIso(b.billDate)) {
    throw Errors.validation(`Pembayaran tidak boleh bertanggal sebelum tanggal tagihan (${formatDateLong(dateToIso(b.billDate))}).`, { entryDate: `Minimal ${dateToIso(b.billDate)}` });
  }
  if (e.amount > available) throw Errors.validation(`Nominal melebihi sisa tagihan yang dapat dibayar per tanggal entri (${rp(available)}).`, { amount: `Maksimal ${rp(available)}` });
}

const payHash = (billId: string, i: EntryInput) => createHash("sha256").update(JSON.stringify([
  "bill-pay", billId, i.entryDate, i.cashAccountId, i.counterAccountId, i.amount, norm(i.description), norm(i.payee), norm(i.reference), i.proofFileId ?? null,
])).digest("hex");

/**
 * "Bayar tagihan": entri kas keluar (akun lawan = akun beban baris tagihan) + tautan senilai entri, DI TRANSAKSI YANG SAMA.
 * Buku kas mencatat entri seperti biasa (Staf: menunggu persetujuan). Anti-ganda sama dengan entri kas (ID permintaan + entri serupa).
 */
export async function payVendorBill(actor: Actor, billId: string, raw: unknown, opts: { requireKey?: boolean } = {}): Promise<{ bill: VendorBillDto; entry: CashEntryDto; replayed?: boolean }> {
  assertCan(actor, "expense:record");
  uuid.parse(billId);
  const input = parseEntryInput(actor, { ...(typeof raw === "object" && raw !== null ? raw : {}), direction: "OUT" });
  if (opts.requireKey && !input.requestKey) throw Errors.validation("ID permintaan wajib disertakan.", { requestKey: "Muat ulang halaman lalu coba lagi" });
  const key = opts.requireKey ? input.requestKey! : undefined;
  const hash = payHash(billId, input);
  const res = await transaction(async (tx): Promise<{ entryId: string; replayed: boolean }> => {
    if (key) {
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${`entry-key:${key}`}, 0))`;
      const prev = await tx.cashEntry.findUnique({ where: { requestKey: key }, select: { id: true, createdById: true, requestHash: true } });
      if (prev) {
        if (prev.createdById !== actor.userId || prev.requestHash !== hash) {
          throw Errors.conflict("ID permintaan ini sudah dipakai untuk entri lain (nominal, kategori, atau isi berbeda). Periksa daftar entri sebelum mengirim ulang.", { reason: "REQUEST_KEY_MISMATCH" });
        }
        return { entryId: prev.id, replayed: true };
      }
      const gone = await tx.requestTombstone.findUnique({ where: { requestKey: key } });
      if (gone) {
        // R6-A4 (A-05): jejak dari cakupan lain (mis. draft nota kredit yang dihapus) = ID dipakai untuk dokumen lain, bukan "pengajuan dibatalkan".
        if (gone.scope !== "CASH_ENTRY" || gone.actorId !== actor.userId || (gone.requestHash && gone.requestHash !== hash)) {
          throw Errors.conflict("ID permintaan ini sudah dipakai untuk entri lain (nominal, kategori, atau isi berbeda). Periksa daftar entri sebelum mengirim ulang.", { reason: "REQUEST_KEY_MISMATCH" });
        }
        throw Errors.conflict("Pengajuan ini sudah dibatalkan oleh pencatat. Mulai pengajuan baru bila masih diperlukan.", { reason: "REQUEST_CANCELLED" });
      }
    }
    const b = await lockLinkTarget(tx, billId);
    checkLinkFits(b, input, await linkCapacity(tx, billId, Number(b.total), input.entryDate));
    let override: string | undefined;
    if (key) {
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${`entry-dup:${input.cashAccountId}:${input.direction}:${input.amount}`}, 0))`;
      const similar = await findSimilarEntry(tx, input);
      if (similar && !input.confirmDuplicate) {
        throw new AppError("DUPLICATE_SUSPECTED", similar.matchedBy === "NO_BUKTI"
          ? `Nomor bukti ini sudah tercatat pada entri ${rp(similar.amount)} tanggal ${similar.entryDate} (${similar.counterName}, oleh ${similar.createdByName}). Periksa apakah ini transaksi yang sama.`
          : `Entri serupa sudah tercatat (${similar.counterName}, ${rp(similar.amount)} pada ${similar.entryDate}, oleh ${similar.createdByName}). Periksa apakah ini transaksi yang sama.`, undefined, { similar });
      }
      if (similar) {
        if ((input.duplicateReason ?? "").trim().length < 5) throw Errors.validation("Alasan pencatatan terpisah wajib diisi (minimal 5 karakter).", { duplicateReason: "Wajib diisi, minimal 5 karakter" });
        override = input.duplicateReason!.trim();
      }
    }
    const e = await createEntryTx(tx, actor, input, key ? { requestKey: key, requestHash: hash, duplicateOverrideReason: override } : {});
    await tx.vendorBillPayment.create({ data: { billId, cashEntryId: e.id, amount: BigInt(input.amount), createdById: actor.userId } });
    await writeAudit(tx, actor, {
      action: "vendorbill.pay", entityType: "VendorBill", entityId: billId,
      summary: `Pembayaran ${rp(input.amount)} untuk tagihan ${vendorBillLabel(b.numberSeq)} ${b.vendorName}${e.status === "PENDING" ? " — entri menunggu persetujuan" : ""}`,
      after: { cashEntryId: e.id, amount: input.amount, entryDate: input.entryDate, entryStatus: e.status, ...(key ? { requestKey: key } : {}) },
    });
    return { entryId: e.id, replayed: false };
  });
  return { bill: await getBillDto(billId), entry: await getEntryDtoById(res.entryId), ...(res.replayed ? { replayed: true } : {}) };
}

export const linkPaymentSchema = z.object({ cashEntryId: uuid, amount: amount("Nominal").min(1, "Nominal harus lebih dari 0") }).strict();

/**
 * Tautkan entri kas keluar yang SUDAH ada ke tagihan (mis. dibayar sebelum tagihan dicatat). Admin/FM: entri mana pun yang memenuhi syarat;
 * Staf: hanya entri miliknya yang masih menunggu persetujuan (§7). Satu tautan per pasangan tagihan–entri.
 */
export async function linkVendorBillPayment(actor: Actor, billId: string, raw: unknown): Promise<VendorBillDto> {
  assertCan(actor, "expense:record");
  uuid.parse(billId);
  const input = parseInput(linkPaymentSchema, raw);
  await transaction(async (tx) => {
    const b = await lockLinkTarget(tx, billId);
    const lock = await tx.$queryRaw<{ id: string }[]>`SELECT id FROM cash_entries WHERE id = ${input.cashEntryId}::uuid FOR UPDATE`;
    if (lock.length === 0) throw Errors.notFound("Entri kas");
    const e = await tx.cashEntry.findUniqueOrThrow({ where: { id: input.cashEntryId }, include: { reversal: { select: { id: true } } } });
    if (!actorCan(actor, "expense:approve") && (e.createdById !== actor.userId || e.status !== "PENDING")) {
      throw Errors.forbidden("Anda hanya dapat menautkan entri kas milik Anda yang masih menunggu persetujuan.");
    }
    if (e.entryType !== "ENTRY" || e.direction !== "OUT" || !["PENDING", "APPROVED"].includes(e.status) || e.reversal) {
      throw Errors.conflict("Hanya pengeluaran yang menunggu persetujuan atau sudah berlaku (dan belum dibalik) yang dapat ditautkan.");
    }
    if (await tx.prepaidSchedule.count({ where: { cashEntryId: e.id } })) {
      throw Errors.conflict("Entri kas ini memiliki jadwal beban dibayar di muka; entri berjadwal tidak dapat ditautkan ke tagihan.", { reason: "ENTRY_HAS_PREPAID" });
    }
    if (await tx.vendorBillPayment.findFirst({ where: { billId, cashEntryId: e.id }, select: { id: true } })) {
      throw Errors.conflict("Entri kas ini sudah ditautkan ke tagihan ini.", { reason: "ALREADY_LINKED" });
    }
    const onEntry = Number((await tx.vendorBillPayment.aggregate({ where: { cashEntryId: e.id }, _sum: { amount: true } }))._sum.amount ?? 0n);
    if (onEntry + input.amount > Number(e.amount)) {
      throw Errors.validation(`Nominal melebihi bagian entri kas yang belum ditautkan (${rp(Number(e.amount) - onEntry)}).`, { amount: `Maksimal ${rp(Number(e.amount) - onEntry)}` });
    }
    const entryDate = dateToIso(e.entryDate);
    await assertAccrualPeriodOpen(tx, entryDate, "tautan pembayaran tagihan untuk entri kas", "cashEntryId"); // WP-10: angka bulan beku tidak berubah
    checkLinkFits(b, { counterAccountId: e.counterAccountId, entryDate, amount: input.amount, proofFileId: e.proofFileId }, await linkCapacity(tx, billId, Number(b.total), entryDate));
    await tx.vendorBillPayment.create({ data: { billId, cashEntryId: e.id, amount: BigInt(input.amount), createdById: actor.userId } });
    await writeAudit(tx, actor, {
      action: "vendorbill.link", entityType: "VendorBill", entityId: billId,
      summary: `Entri kas ${rp(Number(e.amount))} (${dateToIso(e.entryDate)}) ditautkan ${rp(input.amount)} ke tagihan ${vendorBillLabel(b.numberSeq)} ${b.vendorName}`,
      after: { cashEntryId: e.id, amount: input.amount, entryStatus: e.status },
    });
  });
  return getBillDto(billId);
}

export interface LinkableEntryDto { id: string; entryDate: string; amount: number; unlinked: number; status: "PENDING" | "APPROVED"; counterCode: string; counterName: string; cashAccountName: string; description: string; createdByName: string }

/** Entri kas yang dapat ditautkan ke tagihan: keluar, menunggu/disetujui, belum dibalik, akun lawan ∈ akun baris, masih ada bagian yang belum ditautkan. */
export async function listLinkableEntries(actor: Actor, billId: string): Promise<LinkableEntryDto[]> {
  assertCan(actor, "expense:record");
  uuid.parse(billId);
  const b = await prisma.vendorBill.findUnique({ where: { id: billId }, include: { lines: { select: { coaAccountId: true } } } });
  if (!b) throw Errors.notFound("Tagihan pemasok");
  if (b.status !== "APPROVED") return [];
  const own = !actorCan(actor, "expense:approve");
  const rows = await prisma.cashEntry.findMany({
    where: {
      entryType: "ENTRY", direction: "OUT", reversal: { is: null }, counterAccountId: { in: b.lines.map((l) => l.coaAccountId) },
      ...(own ? { status: "PENDING", createdById: actor.userId } : { status: { in: ["PENDING", "APPROVED"] } }),
      ...(b.isOpening ? {} : { entryDate: { gte: b.billDate } }),
      billPayments: { none: { billId } }, prepaidSchedules: { none: {} },
    },
    include: { counterAccount: { select: { code: true, name: true } }, cashAccount: { select: { name: true } }, createdBy: { select: { name: true } }, billPayments: { select: { amount: true } } },
    orderBy: [{ entryDate: "desc" }, { createdAt: "desc" }], take: 100,
  });
  return rows.map((e) => ({
    id: e.id, entryDate: dateToIso(e.entryDate), amount: Number(e.amount), unlinked: Number(e.amount) - e.billPayments.reduce((s, p) => s + Number(p.amount), 0),
    status: e.status as "PENDING" | "APPROVED", counterCode: e.counterAccount.code, counterName: e.counterAccount.name, cashAccountName: e.cashAccount.name,
    description: e.description, createdByName: e.createdBy.name,
  })).filter((e) => e.unlinked > 0);
}

// ───────────────────────────── Daftar & detail ─────────────────────────────

const billListSchema = z.object({
  status: z.enum(["PENDING", "APPROVED", "REJECTED", "CANCELLED"]).optional(),
  /** OPEN = disetujui & masih bersisa; OVERDUE = OPEN dan lewat jatuh tempo. */
  view: z.enum(["OPEN", "OVERDUE", "ALL"]).optional(),
  vendorId: uuid.optional(), q: z.string().trim().max(120).optional(), mine: z.boolean().optional(),
  page: z.number().int().min(1).optional(), pageSize: z.number().int().min(1).max(100).optional(),
});

export async function listVendorBills(actor: Actor, raw: unknown = {}): Promise<Paged<VendorBillDto>> {
  if (!canViewBills(actor)) throw Errors.forbidden();
  const q = parseInput(billListSchema, raw ?? {});
  const asOf = today();
  let openIds: string[] | undefined;
  if (q.view === "OPEN" || q.view === "OVERDUE") {
    const rows = await prisma.$queryRaw<{ id: string }[]>`
      SELECT b."id" FROM "vendor_bills" b LEFT JOIN LATERAL (${paidSubquery()}) p ON TRUE
       WHERE b."status" = 'APPROVED' AND b."total" > COALESCE(p.paid, 0)
         ${q.view === "OVERDUE" ? Prisma.sql`AND b."dueDate" < ${isoToDate(asOf)}` : Prisma.empty}`;
    openIds = rows.map((r) => r.id);
  }
  const where: Prisma.VendorBillWhereInput = {
    ...(q.status ? { status: q.status } : {}),
    ...(openIds ? { id: { in: openIds } } : {}),
    ...(q.vendorId ? { vendorId: q.vendorId } : {}),
    ...(q.mine ? { createdById: actor.userId } : {}),
    ...(q.q ? { OR: [
      { billNumber: { contains: q.q, mode: "insensitive" } }, { description: { contains: q.q, mode: "insensitive" } }, { vendor: { name: { contains: q.q, mode: "insensitive" } } }, { vendorNameSnapshot: { contains: q.q, mode: "insensitive" } },
      ...(/^tp-?\d{1,9}$/i.test(q.q) ? [{ numberSeq: Number(q.q.replace(/\D/g, "")) }] : []),
    ] } : {}),
  };
  const pageSize = q.pageSize ?? 25, page = q.page ?? 1;
  const [total, rows] = await Promise.all([
    prisma.vendorBill.count({ where }),
    prisma.vendorBill.findMany({
      where, include: billInclude, skip: (page - 1) * pageSize, take: pageSize,
      orderBy: q.view === "OPEN" || q.view === "OVERDUE" ? [{ dueDate: "asc" }, { numberSeq: "asc" }] : [{ billDate: "desc" }, { numberSeq: "desc" }],
    }),
  ]);
  return { items: rows.map((b) => toVendorBillDto(b, asOf)), total, page, pageSize, pageCount: Math.max(Math.ceil(total / pageSize), 1) };
}

export async function getVendorBill(actor: Actor, id: string): Promise<VendorBillDto> {
  if (!canViewBills(actor)) throw Errors.forbidden();
  if (!uuid.safeParse(id).success) throw Errors.notFound("Tagihan pemasok");
  const b = await prisma.vendorBill.findUnique({ where: { id }, include: billInclude });
  if (!b) throw Errors.notFound("Tagihan pemasok");
  return toVendorBillDto(b);
}

/** Tagihan menunggu persetujuan (lonceng & daftar periksa WP-10). `exceptUserId`: tagihan catatan pengguna ini tidak dihitung (maker ≠ checker). */
export async function countPendingVendorBills(db: Db, exceptUserId?: string): Promise<number> {
  return db.vendorBill.count({ where: { status: "PENDING", ...(exceptUserId ? { createdById: { not: exceptUserId } } : {}) } });
}

/** Tagihan DISETUJUI yang lewat jatuh tempo (`dueDate` < `asOf`) dan masih bersisa (lonceng & daftar periksa WP-10). */
export async function countOverdueVendorBills(db: Db, asOf: string): Promise<{ count: number; outstanding: number }> {
  const r = await db.$queryRaw<{ count: bigint; outstanding: bigint | null }[]>`
    SELECT COUNT(*)::bigint AS count, SUM(b."total" - COALESCE(p.paid, 0))::bigint AS outstanding
      FROM "vendor_bills" b LEFT JOIN LATERAL (${paidSubquery()}) p ON TRUE
     WHERE b."status" = 'APPROVED' AND b."dueDate" < ${isoToDate(asOf)} AND b."total" > COALESCE(p.paid, 0)`;
  return { count: Number(r[0]?.count ?? 0), outstanding: Number(r[0]?.outstanding ?? 0) };
}

// ───────────────────────────── pemuat mesin (R7/R8, R0) ─────────────────────────────

export interface VendorBillInfo { number: string; vendorName: string; billNumber: string; billDate: string; dueDate: string; description: string }

/**
 * Masukan mesin akrual per `upTo`: tagihan yang PERNAH disetujui (APPROVED, atau CANCELLED setelah disetujui) bertanggal ≤ `upTo`
 * (tanggal batal hanya bila ≤ `upTo`), dan tautan pada entri kas DISETUJUI bertanggal ≤ `upTo` (pembalikan hanya bila ≤ `upTo`).
 * Tautan pada entri menunggu/ditolak tidak dibukukan.
 */
export async function loadAccrualVendorBills(db: Db, upTo: string): Promise<{ vendorBills: AccrualVendorBill[]; billPayments: AccrualBillPayment[]; info: Map<string, VendorBillInfo> }> {
  const until = isoToDate(upTo);
  const rows = await db.vendorBill.findMany({
    where: { approvedById: { not: null }, billDate: { lte: until } },
    include: {
      vendor: { select: { name: true } }, lines: { orderBy: { lineNo: "asc" } },
      payments: {
        where: { cashEntry: { status: "APPROVED", entryDate: { lte: until } } }, orderBy: { createdAt: "asc" },
        include: { cashEntry: { select: { reversal: { select: { id: true, entryDate: true } } } } },
      },
    },
    orderBy: [{ billDate: "asc" }, { numberSeq: "asc" }],
  });
  const vendorBills: AccrualVendorBill[] = [];
  const billPayments: AccrualBillPayment[] = [];
  const info = new Map<string, VendorBillInfo>();
  for (const b of rows) {
    const cancelled = b.cancelDate && dateToIso(b.cancelDate) <= upTo ? b : null;
    vendorBills.push({
      id: b.id, label: vendorBillLabel(b.numberSeq), billDate: dateToIso(b.billDate), createdAt: b.createdAt.toISOString(), isOpening: b.isOpening,
      total: Number(b.total), vat: Number(b.vatAmount), lines: b.lines.map((l) => ({ accountId: l.coaAccountId, amount: Number(l.amount) })),
      cancelDate: cancelled ? dateToIso(cancelled.cancelDate!) : null, ...(cancelled ? { cancelledAt: cancelled.cancelledAt!.toISOString() } : {}),
    });
    info.set(b.id, { number: vendorBillLabel(b.numberSeq), vendorName: b.vendorNameSnapshot ?? b.vendor.name, billNumber: b.billNumber, billDate: dateToIso(b.billDate), dueDate: dateToIso(b.dueDate), description: b.description });
    for (const p of b.payments) {
      const r = p.cashEntry.reversal && dateToIso(p.cashEntry.reversal.entryDate) <= upTo ? p.cashEntry.reversal : null;
      billPayments.push({ id: p.id, billId: b.id, cashEntryId: p.cashEntryId, amount: Number(p.amount), reversal: r ? { entryId: r.id, date: dateToIso(r.entryDate) } : null });
    }
  }
  return { vendorBills, billPayments, info };
}
