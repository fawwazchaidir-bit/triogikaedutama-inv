import "server-only";
import { z } from "zod";
import { Prisma } from "@prisma/client";
import { prisma, transaction, type Tx } from "../db";
import { env } from "../env";
import { AppError, Errors } from "../errors";
import { parseInput } from "../validate";
import { assertCan, type Actor } from "../actor";
import { writeAudit } from "../audit";
import { dateToIso, isoToDate } from "../json";
import { getAccrualStartDate } from "./accrual-settings";
import { loadAccrualGl } from "./accrual-ledger";
import { accrualDashboardFigures } from "@/lib/accounting/accrual/dashboard";
import { isValidIsoDate } from "@/lib/finance/due-date";
import { omzetIndicator, pkpChangeAt, salesSourceOf, type OmzetIndicator, type SalesSource } from "@/lib/finance/pkp";
import { todayIso } from "@/lib/format";
import { isoDate, requiredText } from "@/lib/validation/common";

/**
 * ═══════════ KESIAPAN PKP (keputusan CEO #129; kontrak LMS→FMS v2 F-7) ═══════════
 *  • SAKLAR status PKP manual: Administrator (`tax:manage`) mencatat status PKP beserta TANGGAL BERLAKU dan alasannya; append-only (trigger), diaudit, tidak pernah
 *    diubah otomatis. `company_settings.isPkp` (profil pajak lama) TIDAK diubah oleh saklar ini: pengaman integrasi memeriksa keduanya (gagal-aman, `isPkpForIntegration`).
 *  • INDIKATOR omzet kumulatif tahun berjalan vs Rp4,8 M (peringatan 80%) — informasi saja.
 *  • LAPORAN PENJUALAN bulanan di samping Pendapatan Diakui (buku akrual) — ESTIMASI MANAJEMEN (#139, definisi sementara sampai dikonfirmasi konsultan pajak): Σ (total − PPN)
 *    invoice yang pernah terbit menurut TANGGAL INVOICE, dikurangi pembatalan pada TANGGAL BATAL dan nota kredit pada tanggalnya (LMS-R5) — bulan lampau tidak berubah mundur. Untuk penjualan web/LMS tanggal invoice = tanggal
 *    dibayar (WIB), jadi sama dengan "saat dibayar". Ini estimasi manajemen — bukan SPT; perlakuan pajaknya dikonfirmasi konsultan pajak (#129(c)).
 */

const MAX_YEAR = 2200;

// ───────────────────────────── Saklar status PKP ─────────────────────────────

export interface PkpChangeDto { seq: number; isPkp: boolean; effectiveDate: string; reason: string; createdByName: string; createdAt: string }

export interface PkpStatusDto {
  /** Tanggal acuan (hari ini WIB). */
  asOf: string;
  /** Status menurut saklar pada `asOf` (null = saklar belum pernah dipakai). */
  current: PkpChangeDto | null;
  /** Perubahan yang sudah dicatat tetapi berlaku di masa depan (urut tanggal). */
  upcoming: PkpChangeDto[];
  /** Seluruh riwayat (terbaru dulu). */
  history: PkpChangeDto[];
  /** Profil pajak lama (`company_settings.isPkp`). */
  profileIsPkp: boolean;
  /** Saklar dan profil pajak berbeda pada hari ini — Administrator perlu menyelaraskan profil pajak (PPN invoice manual mengikuti profil). */
  mismatch: boolean;
  /**
   * [LMS-R6, #137 sementara] Perubahan saklar bertanggal ke depan yang AKAN membuat saklar berbeda dengan profil pajak (yang pertama), atau null. Sampai profil diturunkan dari
   * saklar (paket terpisah #137), spanduk mengingatkan Administrator sebelum tanggal itu tiba.
   */
  upcomingMismatch: { effectiveDate: string; isPkp: boolean; seq: number } | null;
  /**
   * [LMS-R7, T15-11b] Bila saklar PKP berlaku hari ini: jumlah invoice integrasi (web/LMS) TANPA PPN yang sudah terbit bertanggal sejak tanggal berlaku itu (mis. perubahan
   * PKP dicatat mundur). Finance/akuntan meninjaunya; sistem tidak mengubahnya. null bila saklar tidak PKP hari ini.
   */
  integrationInvoicesWithoutVatSincePkp: number | null;
}

const changeInclude = { createdBy: { select: { name: true } } } satisfies Prisma.PkpStatusChangeInclude;
type ChangeRow = Prisma.PkpStatusChangeGetPayload<{ include: typeof changeInclude }>;
const toChangeDto = (r: ChangeRow): PkpChangeDto => ({
  seq: r.seq, isPkp: r.isPkp, effectiveDate: dateToIso(r.effectiveDate), reason: r.reason, createdByName: r.createdBy.name, createdAt: r.createdAt.toISOString(),
});

async function loadChanges(db: Pick<Tx, "pkpStatusChange"> = prisma): Promise<ChangeRow[]> {
  return db.pkpStatusChange.findMany({ include: changeInclude, orderBy: [{ seq: "desc" }] });
}

/**
 * [PKP-1, #137] Garis dasar saklar dari profil pajak lama bila riwayat masih kosong (fungsi SQL `pkp_seed_baseline`, migrasi `20261227000000_pkp_baseline`):
 * `isPkp = company_settings.isPkp`, berlaku sejak saldo awal akun kas/bank paling awal (atau 2026-01-01), pelaku Administrator pertama. Idempoten; 1 = dibuat, 0 = tidak.
 */
export async function seedPkpBaseline(db: Pick<Tx, "$queryRaw"> = prisma): Promise<number> {
  const [r] = await db.$queryRaw<{ n: number }[]>`SELECT pkp_seed_baseline() AS n`;
  return Number(r?.n ?? 0);
}

/** Status PKP menurut saklar pada tanggal `date` (YYYY-MM-DD): true/false, atau null bila belum ada perubahan yang berlaku. Hanya membaca. */
export async function pkpSwitchAt(db: Pick<Tx, "pkpStatusChange">, date: string): Promise<boolean | null> {
  const row = await db.pkpStatusChange.findFirst({
    where: { effectiveDate: { lte: isoToDate(date) } }, orderBy: [{ effectiveDate: "desc" }, { seq: "desc" }], select: { isPkp: true },
  });
  return row ? row.isPkp : null;
}

/**
 * [PKP-2, #137] SATU-SATUNYA cara membaca status PKP pada tanggal `date` (YYYY-MM-DD): perubahan saklar terakhir dengan tanggal berlaku ≤ `date` (seq terbesar bila sama).
 * Membaca dengan `LOCK pkp_status_changes IN SHARE MODE` di dalam transaksi pemanggil (T15-4): pencatatan perubahan yang sedang berjalan ditunggu, dan perubahan baru
 * menunggu transaksi ini selesai. Di luar transaksi (`prisma`) kuncinya lepas seketika — untuk tampilan saja.
 *  • Tanggal sebelum garis dasar → bukan PKP (riwayat dimulai pada garis dasar).
 *  • Riwayat KOSONG (garis dasar PKP-1 belum dapat dibuat, mis. instalasi tanpa Administrator) → garis dasar tersirat = profil pajak lama, PERSIS nilai yang akan ditulis
 *    `pkp_seed_baseline`. Begitu satu baris ada, profil lama tidak dibaca sama sekali.
 */
export async function pkpStatusAt(db: Pick<Tx, "$executeRaw" | "pkpStatusChange" | "companySettings">, date: string): Promise<boolean> {
  return (await pkpStatusDetailAt(db, date)).pkp;
}

/** Seperti `pkpStatusAt`, beserta asal nilainya (untuk pesan): `switch` = baris saklar, `implicit-baseline` = riwayat kosong, `before-baseline` = sebelum garis dasar. */
export async function pkpStatusDetailAt(db: Pick<Tx, "$executeRaw" | "pkpStatusChange" | "companySettings">, date: string): Promise<{ pkp: boolean; source: "switch" | "implicit-baseline" | "before-baseline" }> {
  await db.$executeRaw`LOCK TABLE "pkp_status_changes" IN SHARE MODE`;
  const v = await pkpSwitchAt(db, date);
  if (v !== null) return { pkp: v, source: "switch" };
  if ((await db.pkpStatusChange.count()) > 0) return { pkp: false, source: "before-baseline" };
  const s = await db.companySettings.findUnique({ where: { id: 1 }, select: { isPkp: true } });
  return { pkp: s?.isPkp ?? false, source: "implicit-baseline" };
}

/**
 * Pengaman integrasi #110/#129(c): lembaga PKP pada tanggal invoice (= tanggal bayar, #138) menurut saklar saja (`pkpStatusAt`, #137). Profil pajak lama tidak lagi
 * di-OR-kan (garis dasar PKP-1 menjamin riwayat berisi).
 */
export async function isPkpForIntegration(db: Tx, date: string): Promise<{ pkp: boolean; source: "switch" | "implicit-baseline" | "before-baseline" }> {
  return pkpStatusDetailAt(db, date);
}

export async function getPkpStatus(actor: Actor): Promise<PkpStatusDto> {
  assertCan(actor, "finance:view");
  const asOf = todayIso(env().APP_TIMEZONE);
  const [rows, s] = await Promise.all([loadChanges(), prisma.companySettings.findUnique({ where: { id: 1 }, select: { isPkp: true } })]);
  const history = rows.map(toChangeDto);
  const current = pkpChangeAt(history, asOf);
  const profileIsPkp = s?.isPkp ?? false;
  return {
    asOf, current, upcoming: history.filter((h) => h.effectiveDate > asOf).sort((a, b) => (a.effectiveDate === b.effectiveDate ? a.seq - b.seq : a.effectiveDate < b.effectiveDate ? -1 : 1)),
    history, profileIsPkp, mismatch: current !== null && current.isPkp !== profileIsPkp,
    upcomingMismatch: upcomingMismatchOf(history, asOf, profileIsPkp),
    integrationInvoicesWithoutVatSincePkp: current?.isPkp
      ? await prisma.invoice.count({ where: { externalSource: { not: null }, status: "ISSUED", taxAmount: 0n, invoiceDate: { gte: isoToDate(current.effectiveDate) } } })
      : null,
  };
}

/** Perubahan bertanggal > `asOf` pertama yang status BERLAKU-nya (pada tanggal itu) berbeda dengan profil pajak; null bila tidak ada. Murni. */
export function upcomingMismatchOf(history: PkpChangeDto[], asOf: string, profileIsPkp: boolean): PkpStatusDto["upcomingMismatch"] {
  const dates = [...new Set(history.filter((h) => h.effectiveDate > asOf).map((h) => h.effectiveDate))].sort();
  for (const d of dates) {
    const inForce = pkpChangeAt(history, d)!;
    if (inForce.isPkp !== profileIsPkp) return { effectiveDate: d, isPkp: inForce.isPkp, seq: inForce.seq };
  }
  return null;
}

export const pkpChangeSchema = z.object({
  isPkp: z.boolean({ error: "Status PKP wajib dipilih" }),
  effectiveDate: isoDate.refine(isValidIsoDate, "Tanggal tidak valid").refine((d) => d >= "2000-01-01" && d <= `${MAX_YEAR}-12-31`, "Tanggal berlaku di luar rentang"),
  reason: requiredText(5, 400, "Alasan"),
});

/**
 * Catat perubahan status PKP (hanya Administrator, #129(a)). Ditolak bila status yang berlaku pada tanggal itu sudah sama (catatan tanpa perubahan hanya membingungkan
 * riwayat). Seri dialokasikan di dalam transaksi (trigger mengunci tabel dan memeriksa urutan; pencatatan bersamaan yang kalah mendapat galat konflik, bukan 500).
 * Perubahan TIDAK menyentuh `company_settings.isPkp`, invoice, maupun buku.
 */
export async function recordPkpStatusChange(actor: Actor, raw: unknown): Promise<PkpStatusDto> {
  assertCan(actor, "tax:manage"); // hanya Administrator (matriks izin); trigger basis data menjaga hal yang sama
  const input = parseInput(pkpChangeSchema, raw);
  try {
    await transaction(async (tx) => {
      await tx.$executeRaw`LOCK TABLE "pkp_status_changes" IN SHARE ROW EXCLUSIVE MODE`;
      const rows = await loadChanges(tx);
      const inForce = pkpChangeAt(rows.map(toChangeDto), input.effectiveDate);
      // [LMS-R7, T15-11a] Catatan pertama "bukan PKP" diterima sebagai GARIS DASAR (riwayat dimulai jelas); sesudah ada riwayat, status yang sama ditolak.
      if (rows.length > 0 && (inForce?.isPkp ?? false) === input.isPkp) {
        throw Errors.conflict(`Status pada ${input.effectiveDate} sudah ${input.isPkp ? "PKP" : "bukan PKP"}${inForce ? ` (perubahan #${inForce.seq})` : ""}; tidak ada yang perlu dicatat.`, { reason: "PKP_STATUS_UNCHANGED" });
      }
      const seq = (rows[0]?.seq ?? 0) + 1;
      await tx.pkpStatusChange.create({ data: { seq, isPkp: input.isPkp, effectiveDate: isoToDate(input.effectiveDate), reason: input.reason, createdById: actor.userId } });
      await writeAudit(tx, actor, {
        action: "tax.pkp_status", entityType: "PkpStatusChange", entityId: String(seq),
        summary: `Status PKP dicatat: ${input.isPkp ? "PKP" : "bukan PKP"} berlaku ${input.effectiveDate}`,
        before: { isPkp: inForce?.isPkp ?? null, fromSeq: inForce?.seq ?? null },
        after: { seq, isPkp: input.isPkp, effectiveDate: input.effectiveDate }, reason: input.reason,
      });
    });
  } catch (e) {
    if (e instanceof AppError) throw e;
    if (e instanceof Error && /Urutan riwayat status PKP/.test(e.message)) throw Errors.conflict("Ada perubahan status PKP lain yang dicatat bersamaan. Muat ulang lalu coba lagi.");
    throw e;
  }
  return getPkpStatus(actor);
}

// ───────────────────────────── Laporan Penjualan & indikator omzet ─────────────────────────────

export interface SalesMonthRow {
  month: string;
  bySource: Record<SalesSource, number>;
  invoices: number;
  /** Penjualan bruto di luar PPN (Σ bySource): invoice yang pernah terbit, pada tanggal invoice. */
  gross: number;
  /** Pembatalan invoice (di luar PPN) pada tanggal batalnya, positif = pengurang (LMS-R5). */
  cancellations: number;
  /** Nota kredit terbit (di luar PPN), positif = pengurang. */
  creditNotes: number;
  net: number;
  /** Pendapatan diakui (buku akrual, 4-1xxx neto) bulan itu; null = buku akrual belum aktif/bulan sebelum S/masa depan/tidak dapat dimuat. */
  recognized: number | null;
}

export interface SalesReport {
  year: number;
  asOf: string;
  rows: SalesMonthRow[];
  total: Omit<SalesMonthRow, "month" | "recognized"> & { recognized: number | null };
  /** Omzet kumulatif tahun ini sampai `asOf` (neto) terhadap Rp4,8 M. */
  indicator: OmzetIndicator;
  accrualStartDate: string | null;
  recognizedError: string | null;
}

const zeroBySource = (): Record<SalesSource, number> => ({ manual: 0, web: 0, lms: 0 });
export const salesQuerySchema = z.object({
  // [LMS-R7, T15-11d] `?year=` kosong = tahun berjalan (bukan 422)
  year: z.preprocess((v) => (v === "" || v === null ? undefined : v), z.coerce.number().int().min(2000).max(MAX_YEAR).optional()),
});

/**
 * [LMS-R5, audit PR #15 T15-5, #139] Penjualan per bulan dan asal, dihitung PER TANGGAL KEJADIAN sehingga bulan yang sudah lewat tidak berubah mundur (hanya membaca):
 *  • invoice yang pernah TERBIT (bernomor; status terbit atau batal) dihitung pada tanggal invoicenya;
 *  • pembatalan invoice dikurangkan pada TANGGAL BATAL (APP_TIMEZONE; tidak sebelum tanggal invoice — sama dengan buku akrual);
 *  • nota kredit yang pernah terbit dikurangkan pada tanggal nota kredit, dan pembatalan nota kredit menambah kembali pada tanggal batalnya.
 * Semua nilai di luar PPN. Rentang: 1 Jan – `upTo`.
 */
async function salesRows(year: number, upTo: string) {
  const from = isoToDate(`${year}-01-01`), to = isoToDate(upTo);
  const tz = env().APP_TIMEZONE; // [LMS-R8, catatan rendah] zona waktu aplikasi, bukan teks tetap (cancelledAt selalu terisi: CHECK invoices_cancel_info)
  const [sales, cancels, cns, cnCancels] = await Promise.all([
    prisma.$queryRaw<{ month: string; source: string | null; amount: bigint; n: bigint }[]>`
      SELECT to_char("invoiceDate", 'YYYY-MM') AS "month", "externalSource" AS "source", sum("totalAmount" - "taxAmount")::bigint AS "amount", count(*)::bigint AS "n"
        FROM invoices WHERE "status" IN ('ISSUED', 'CANCELLED') AND "number" IS NOT NULL AND "invoiceDate" BETWEEN ${from} AND ${to}
       GROUP BY 1, 2`,
    prisma.$queryRaw<{ month: string; source: string | null; amount: bigint }[]>`
      SELECT to_char(d, 'YYYY-MM') AS "month", "source", sum("amount")::bigint AS "amount" FROM (
        SELECT GREATEST(("cancelledAt" AT TIME ZONE 'UTC' AT TIME ZONE ${tz})::date, "invoiceDate") AS d, "externalSource" AS "source", "totalAmount" - "taxAmount" AS "amount"
          FROM invoices WHERE "status" = 'CANCELLED' AND "number" IS NOT NULL AND "cancelledAt" IS NOT NULL) c
       WHERE d BETWEEN ${from} AND ${to} GROUP BY 1, 2`,
    prisma.$queryRaw<{ month: string; amount: bigint }[]>`
      SELECT to_char("creditNoteDate", 'YYYY-MM') AS "month", sum("amount" - "vatAmount")::bigint AS "amount"
        FROM credit_notes WHERE "status" IN ('ISSUED', 'CANCELLED') AND "issuedAt" IS NOT NULL AND "creditNoteDate" BETWEEN ${from} AND ${to}
       GROUP BY 1`,
    prisma.$queryRaw<{ month: string; amount: bigint }[]>`
      SELECT to_char("cancelDate", 'YYYY-MM') AS "month", sum("amount" - "vatAmount")::bigint AS "amount"
        FROM credit_notes WHERE "status" = 'CANCELLED' AND "issuedAt" IS NOT NULL AND "cancelDate" BETWEEN ${from} AND ${to}
       GROUP BY 1`,
  ]);
  return { sales, cancels, cns, cnCancels };
}

export async function getSalesReport(actor: Actor, raw: unknown = {}): Promise<SalesReport> {
  assertCan(actor, "finance:view");
  const q = parseInput(salesQuerySchema, raw ?? {});
  const today = todayIso(env().APP_TIMEZONE);
  const year = q.year ?? Number(today.slice(0, 4));
  const yearEnd = `${year}-12-31`;
  const asOf = yearEnd < today ? yearEnd : today;
  const months = Array.from({ length: 12 }, (_, i) => `${year}-${String(i + 1).padStart(2, "0")}`);
  const rows: SalesMonthRow[] = months.map((month) => ({ month, bySource: zeroBySource(), invoices: 0, gross: 0, cancellations: 0, creditNotes: 0, net: 0, recognized: null }));
  const byMonth = new Map(rows.map((r) => [r.month, r]));
  if (`${year}-01-01` <= asOf) {
    const { sales, cancels, cns, cnCancels } = await salesRows(year, asOf);
    for (const s of sales) {
      const r = byMonth.get(s.month);
      if (!r) continue;
      r.bySource[salesSourceOf(s.source)] += Number(s.amount);
      r.invoices += Number(s.n);
    }
    for (const c of cancels) { const r = byMonth.get(c.month); if (r) r.cancellations += Number(c.amount); }
    for (const c of cns) { const r = byMonth.get(c.month); if (r) r.creditNotes += Number(c.amount); }
    for (const c of cnCancels) { const r = byMonth.get(c.month); if (r) r.creditNotes -= Number(c.amount); }
  }
  for (const r of rows) { r.gross = r.bySource.manual + r.bySource.web + r.bySource.lms; r.net = r.gross - r.cancellations - r.creditNotes; }

  // Pendapatan diakui (buku akrual) — kolom pembanding; kegagalan memuat buku akrual tidak menggagalkan laporan Penjualan.
  const S = await getAccrualStartDate();
  let recognizedError: string | null = null;
  if (S && asOf >= S && `${year}-01-01` <= asOf) {
    try {
      const gl = await loadAccrualGl(asOf);
      const fig = accrualDashboardFigures(gl.lines, gl.coa, S, `${year}-01-01`, asOf, months);
      for (const t of fig.trend) { const r = byMonth.get(t.month); if (r) r.recognized = t.recognized; }
    } catch (e) {
      recognizedError = e instanceof AppError ? e.message : "Buku akrual tidak dapat dimuat; hubungi Administrator.";
      if (!(e instanceof AppError)) console.error("[laporan-penjualan]", e);
    }
  }
  const sum = (f: (r: SalesMonthRow) => number) => rows.reduce((a, r) => a + f(r), 0);
  const anyRecognized = rows.some((r) => r.recognized !== null);
  const total = {
    bySource: { manual: sum((r) => r.bySource.manual), web: sum((r) => r.bySource.web), lms: sum((r) => r.bySource.lms) },
    invoices: sum((r) => r.invoices), gross: sum((r) => r.gross), cancellations: sum((r) => r.cancellations), creditNotes: sum((r) => r.creditNotes), net: sum((r) => r.net),
    recognized: anyRecognized ? sum((r) => r.recognized ?? 0) : null,
  };
  return { year, asOf, rows, total, indicator: omzetIndicator(total.net), accrualStartDate: S, recognizedError };
}
