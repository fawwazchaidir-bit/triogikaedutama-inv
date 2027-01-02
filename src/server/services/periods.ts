import "server-only";
import { z } from "zod";
import type { Prisma, PrismaClient } from "@prisma/client";
import { prisma, transaction } from "../db";
import { env } from "../env";
import { AppError, Errors } from "../errors";
import { parseInput } from "../validate";
import { assertCan, type Actor } from "../actor";
import { writeAudit } from "../audit";
import { dateToIso, isoToDate } from "../json";
import { loadGl } from "./finance-ledger";
import { loadStmtData } from "./finance-data";
import { loadReversalReviewFacts } from "./reversal-review";
import { computeCorporateTax } from "./finance-tax";
import { balanceSheet, glIncome, trialBalance, CODE_UNALLOCATED } from "@/lib/accounting/ledger";
import { accountBalance } from "@/lib/accounting/statements";
import { nextPeriod, periodEnd, periodHasEnded, periodIndex, periodKey, periodLabel, periodStart, periodsBetween, prevPeriod, type CheckItem, type PeriodDto } from "@/lib/accounting/periods";
import { formatRupiah } from "@/lib/finance/money";
import { hashTb } from "./period-hash";
import { ACCRUAL_CHECK_PREFIX, accrualPeriodStatus, computeAccrualChecks, insertAccrualSnapshot, verifyAccrualSnapshots, type AccrualPeriodSnapshot } from "./accrual-periods";
import { getAccrualLockedThrough } from "./accrual-period-lock";
import { getAccrualStartDate } from "./accrual-settings";
import { STALE_UNMATCHED_DAYS, countSettlementAttention } from "./integration-settlement";
import { todayIso } from "@/lib/format";
import { requiredText } from "@/lib/validation/common";

type Client = PrismaClient | Prisma.TransactionClient;

/**
 * ═══════════ TUTUP BUKU BULANAN ═══════════
 * Menutup bulan M (berurutan; M−1 harus sudah ditutup) setelah daftar periksa lolos:
 *  • WAJIB (menghalangi): bulan sudah berakhir, bulan sebelumnya ditutup, neraca saldo & neraca seimbang, saldo buku besar kas = modul kas,
 *    tidak ada pengeluaran menunggu persetujuan, tidak ada pengecualian integrasi OPEN bertanggal bayar ≤ akhir bulan (R7-E3, keputusan CEO #123: kotak Pengecualian wajib bersih;
 *    diselesaikan lewat Proses ulang atau Tandai selesai beralasan).
 *  • PERINGATAN (harus diakui + catatan): penerimaan belum dialokasikan, saldo kas negatif, rekonsiliasi bank belum final, bukti potong belum lengkap,
 *    invoice draft/diajukan bertanggal bulan itu, PPh badan belum dibukukan (Desember/rezim final), pembayaran web SELISIH atau belum dicocokkan > 2 hari
 *    yang belum diberi catatan tinjauan (R7-E3, #123 + #121).
 * Penutupan menyimpan "foto" neraca saldo + hash; pemeriksaan ulang mendeteksi perubahan diam-diam. Tanggal kunci buku dipelihara trigger dari periode CLOSED.
 */
interface Snapshot {
  version: 1; asOf: string; trialBalance: { code: string; net: number }[]; totalDebit: number; totalCredit: number;
  balanceSheet: { assets: number; liabilities: number; equity: number };
  month: { revenue: number; profitBeforeTax: number };
}
const R = (n: number) => formatRupiah(n, "PLAIN");
export { hashTb };

async function bookkeepingStartMonth(db: Client): Promise<{ year: number; month: number } | null> {
  const r = await db.cashAccount.aggregate({ _min: { openingDate: true } });
  if (!r._min.openingDate) return null;
  const iso = dateToIso(r._min.openingDate);
  return { year: Number(iso.slice(0, 4)), month: Number(iso.slice(5, 7)) };
}

async function computeChecks(db: Client, year: number, month: number): Promise<{ checks: CheckItem[]; snapshot: Snapshot; accrual: Awaited<ReturnType<typeof computeAccrualChecks>>["snapshot"] }> {
  const today = todayIso(env().APP_TIMEZONE);
  const start = periodStart(year, month), end = periodEnd(year, month);
  const first = await bookkeepingStartMonth(db);
  const cash = await loadGl(end, db);
  const { lines, coa } = cash;
  const tb = trialBalance(lines, coa, end);
  const bs = balanceSheet(lines, coa, end);
  const pl = glIncome(lines, coa, start, end);
  const checks: CheckItem[] = [];
  const add = (id: string, label: string, severity: "HARD" | "SOFT", ok: boolean, detail: string) => checks.push({ id, label, severity, ok, detail });

  add("ended", "Bulan sudah berakhir", "HARD", periodHasEnded(year, month, today), periodHasEnded(year, month, today) ? `Berakhir ${end}` : `Bulan berjalan (berakhir ${end}); tutup setelah bulan berganti`);
  const prev = prevPeriod(year, month);
  const prevClosed = first !== null && periodIndex(year, month) > periodIndex(first.year, first.month)
    ? (await db.accountingPeriod.findUnique({ where: { year_month: { year: prev.year, month: prev.month } } }))?.status === "CLOSED" : first !== null && periodIndex(year, month) === periodIndex(first.year, first.month);
  add("previous", "Bulan sebelumnya sudah ditutup", "HARD", !!prevClosed,
    first === null ? "Belum ada akun kas/bank" : periodIndex(year, month) < periodIndex(first.year, first.month) ? "Mendahului bulan mulai pembukuan" : prevClosed ? (periodIndex(year, month) === periodIndex(first.year, first.month) ? "Bulan pertama pembukuan" : `${periodLabel(prev.year, prev.month)} sudah ditutup`) : `${periodLabel(prev.year, prev.month)} belum ditutup`);
  // Periode yang sudah ditutup tidak boleh berubah diam-diam: hitung ulang neraca saldo tiap periode tertutup dan cocokkan dengan hash fotonya.
  const closedBefore = (await db.accountingPeriod.findMany({ where: { status: "CLOSED" } })).filter((p) => periodIndex(p.year, p.month) < periodIndex(year, month));
  const changed = closedBefore.filter((p) => {
    const pe = periodEnd(p.year, p.month);
    return hashTb(pe, trialBalance(lines, coa, pe).rows.map((r) => ({ code: r.code, net: r.net }))) !== p.snapshotHash;
  }).map((p) => periodLabel(p.year, p.month));
  add("snapshots", "Foto periode yang sudah ditutup masih cocok dengan buku besar", "HARD", changed.length === 0,
    changed.length === 0 ? `${closedBefore.length} periode tertutup terverifikasi` : `Angka ${changed.join(", ")} berubah sejak ditutup — periksa audit log sebelum melanjutkan`);
  add("trial-balance", "Neraca saldo seimbang", "HARD", tb.balanced, tb.balanced ? `Debit = kredit = ${R(tb.totalDebit)}` : `Debit ${R(tb.totalDebit)} ≠ kredit ${R(tb.totalCredit)}`);
  add("balance-sheet", "Neraca seimbang (aset = liabilitas + ekuitas)", "HARD", bs.balanced, bs.balanced ? `Aset ${R(bs.totalAssets)}` : `Selisih ${R(bs.difference)}`);

  // Saldo buku besar akun kas = saldo modul kas (dikelompokkan per akun bagan akun)
  const stmt = await loadStmtData(end, db);
  const gl = new Map(tb.rows.map((r) => [r.accountId, r.net]));
  const accts = await db.cashAccount.findMany({ select: { id: true, name: true, coaAccountId: true } });
  const byCoa = new Map<string, number>();
  for (const a of accts) byCoa.set(a.coaAccountId, (byCoa.get(a.coaAccountId) ?? 0) + accountBalance(stmt.accounts.find((x) => x.id === a.id)!, stmt, end));
  const drift = [...byCoa].filter(([coaId, bal]) => (gl.get(coaId) ?? 0) !== bal);
  add("cash-identity", "Saldo buku besar kas/bank = modul kas", "HARD", drift.length === 0, drift.length === 0 ? "Cocok untuk semua akun" : `${drift.length} akun bagan akun berselisih`);

  const pending = await db.cashEntry.count({ where: { status: "PENDING", entryDate: { lte: isoToDate(end) } } });
  add("pending-expenses", "Tidak ada pengeluaran menunggu persetujuan", "HARD", pending === 0, pending === 0 ? "Semua pengajuan sudah diputuskan" : `${pending} pengeluaran bertanggal ≤ ${end} menunggu persetujuan (setujui atau tolak)`);

  // PERINGATAN
  const unalloc = tb.rows.find((r) => r.code === CODE_UNALLOCATED)?.net ?? 0;
  add("unallocated", "Tidak ada penerimaan invoice yang belum dialokasikan ke kas/bank", "SOFT", unalloc === 0, unalloc === 0 ? "Bersih" : `Saldo penampung 1-1450 ${R(unalloc)}`);
  const negative = stmt.accounts.map((a) => ({ name: a.name, bal: accountBalance(a, stmt, end) })).filter((a) => a.bal < 0);
  add("negative-cash", "Tidak ada saldo kas/bank negatif", "SOFT", negative.length === 0, negative.length === 0 ? "Semua saldo ≥ 0" : negative.map((a) => `${a.name} ${R(a.bal)}`).join("; "));

  const bankAccts = await db.cashAccount.findMany({ where: { kind: "BANK", isActive: true }, select: { id: true, name: true, openingDate: true } });
  const unrec: string[] = [];
  for (const a of bankAccts) {
    const active = (await db.payment.count({ where: { cashAccountId: a.id, paymentDate: { gte: isoToDate(start), lte: isoToDate(end) } } }))
      + (await db.cashEntry.count({ where: { cashAccountId: a.id, status: "APPROVED", entryDate: { gte: isoToDate(start), lte: isoToDate(end) } } }))
      + (await db.cashTransfer.count({ where: { OR: [{ fromAccountId: a.id }, { toAccountId: a.id }], transferDate: { gte: isoToDate(start), lte: isoToDate(end) } } }));
    if (active === 0 || dateToIso(a.openingDate) > end) continue;
    const fin = await db.bankStatement.findFirst({ where: { cashAccountId: a.id, status: "FINALIZED", periodEnd: { gte: isoToDate(end) } } });
    if (!fin) unrec.push(a.name);
  }
  add("bank-recon", "Rekonsiliasi bank final sampai akhir bulan", "SOFT", unrec.length === 0, unrec.length === 0 ? "Semua rekening bank aktif sudah direkonsiliasi (atau tanpa mutasi)" : `Belum final: ${unrec.join(", ")}`);

  const unreviewed = (await loadReversalReviewFacts(db)).filter((f) => f.needsReview && f.reversalDate <= end);
  add("reversal-review", "Semua pembalikan atas pembayaran sebelum saldo awal sudah diklasifikasikan", "SOFT", unreviewed.length === 0,
    unreviewed.length === 0 ? "Bersih" : `${unreviewed.length} pembalikan bertanggal ≤ ${end} atas pembayaran yang dilewati buku (sebelum saldo awal) belum diputuskan: sementara dihitung sebagai uang keluar — periksa apakah salah catat (Kas & Bank → Pembalikan perlu klasifikasi)`);

  const missingRef = await db.payment.count({ where: { entryType: "PAYMENT", withholdingAmount: { gt: 0n }, withholdingRef: null, paymentDate: { lte: isoToDate(end) } } });
  add("withholding-ref", "Semua PPh dipotong pelanggan sudah punya nomor bukti potong", "SOFT", missingRef === 0, missingRef === 0 ? "Lengkap" : `${missingRef} pembayaran belum ada nomor bukti potong`);

  const drafts = await db.invoice.count({ where: { status: { in: ["DRAFT", "SUBMITTED"] }, invoiceDate: { lte: isoToDate(end) } } });
  add("draft-invoices", "Tidak ada invoice draft/diajukan bertanggal ≤ akhir bulan", "SOFT", drafts === 0, drafts === 0 ? "Bersih" : `${drafts} invoice belum terbit — invoice ber-PPN tidak dapat diterbitkan bertanggal di bulan tertutup (ubah tanggalnya)`);

  // WI-9 (integrasi web utama; #116, diperjelas #123 — R7-E3): pengecualian OPEN yang diselesaikan SESUDAH bulannya ditutup memaksa bulan itu dibuka kembali; membuka kembali bulan
  // akrual yang sudah beku itu mahal (foto akrual dibatalkan, dibekukan ulang berurutan). Karena itu butir ini WAJIB (HARD, bukan peringatan): kotak Pengecualian harus bersih lebih dulu.
  // Tanggal = tanggal bayar (WIB) dari payload tersimpan, cadangan: tanggal pertama terlihat. Tanpa pengecualian OPEN (integrasi tidak dipakai) = lolos.
  const tz = env().APP_TIMEZONE;
  const openExceptions = (await db.integrationEvent.findMany({ where: { status: "OPEN" }, select: { requestBody: true, firstSeenAt: true } })).filter((e) => {
    // [LMS-F2] Badan penjualan LMS (format kontrak LMS) membawa `paid_at` di akar.
    const body = e.requestBody as { payment?: { paidAt?: unknown }; paid_at?: unknown } | null;
    const paidAt = body?.payment?.paidAt ?? body?.paid_at;
    const t = typeof paidAt === "string" ? Date.parse(paidAt) : Number.NaN;
    return todayIso(tz, Number.isNaN(t) ? e.firstSeenAt : new Date(t)) <= end;
  }).length;
  add("integration-exceptions", "Tidak ada pengecualian integrasi menunggu penanganan bertanggal ≤ akhir bulan", "HARD", openExceptions === 0,
    openExceptions === 0 ? "Bersih" : `${openExceptions} pengecualian integrasi OPEN bertanggal bayar ≤ ${end} menghalangi penutupan (kotak Pengecualian wajib bersih): buka Pengecualian integrasi lalu Proses ulang, atau Tandai selesai dengan alasan (≥ 5 karakter) SEBELUM menutup — bila diselesaikan sesudahnya, bulan ini harus dibuka kembali dan bulan akrual yang sudah beku dibekukan ulang`);

  // R7-E3 (#123 + #121): pembayaran web yang masih perlu perhatian pencocokan settlement dan BELUM diberi catatan tinjauan — SATU definisi dengan lonceng dan ringkasan harian
  // (`countSettlementAttention`: SELISIH berapa pun umurnya, atau belum dicocokkan lebih dari STALE_UNMATCHED_DAYS hari; yang ditinjau tidak dihitung). Dibatasi tanggal bayar ≤ akhir bulan.
  // Peringatan (SOFT, diakui dengan catatan), bukan penghalang. Tanpa pembayaran web (integrasi tidak dipakai) = lolos.
  const settlement = await countSettlementAttention(db, new Date(), { paidThrough: end });
  const settlementOpen = settlement.mismatch + settlement.staleUnmatched;
  add("settlement-review", `Tidak ada pembayaran web SELISIH atau belum dicocokkan > ${STALE_UNMATCHED_DAYS} hari yang belum ditinjau (tanggal bayar ≤ akhir bulan)`, "SOFT", settlementOpen === 0,
    settlementOpen === 0 ? "Bersih" : `${settlementOpen} pembayaran web bertanggal bayar ≤ ${end} belum ditinjau (${settlement.mismatch} selisih, ${settlement.staleUnmatched} belum dicocokkan > ${STALE_UNMATCHED_DAYS} hari): buka Pencocokan settlement (/integration-settlement), impor laporan settlement terbaru atau beri catatan tinjauan (Tinjau) bila selisihnya sudah ditangani`);

  const profile = await db.companySettings.findUnique({ where: { id: 1 }, select: { corporateTaxRegime: true } });
  if (profile && profile.corporateTaxRegime !== "NONE" && (month === 12 || profile.corporateTaxRegime === "FINAL")) {
    try {
      const ct = await computeCorporateTax({ year, month: profile.corporateTaxRegime === "FINAL" ? month : undefined }, db);
      add("pph-badan", "Estimasi PPh badan sudah dibukukan", "SOFT", ct.suggestion === null, ct.suggestion === null ? "Sesuai estimasi" : "Ada jurnal penyesuaian PPh yang belum dicatat (halaman Pajak → Estimasi PPh badan)");
    } catch { /* estimasi tidak tersedia untuk periode ini */ }
  }

  // WP-10: daftar periksa buku akrual (id `accrual-…`) untuk bulan ≥ S — foto akrual dibuat dalam transaksi tutup buku yang sama.
  const accrual = await computeAccrualChecks(db, year, month, cash); // B-09: buku kas per akhir bulan yang sama, transaksi yang sama
  checks.push(...accrual.checks);

  const snapshot: Snapshot = {
    version: 1, asOf: end, trialBalance: tb.rows.map((r) => ({ code: r.code, net: r.net })), totalDebit: tb.totalDebit, totalCredit: tb.totalCredit,
    balanceSheet: { assets: bs.totalAssets, liabilities: bs.totalLiabilities, equity: bs.totalEquity }, month: { revenue: pl.totalRevenue, profitBeforeTax: pl.profitBeforeTax },
  };
  return { checks, snapshot, accrual: accrual.snapshot };
}

// ───────────────────────────── Daftar periode ─────────────────────────────
export type { CheckItem, PeriodDto };

export interface PeriodList {
  periods: PeriodDto[];
  /** Tanggal kunci buku yang berlaku sekarang (`company_settings`). */
  lockedThrough: string | null;
  /** Kunci buku seharusnya = akhir bulan periode CLOSED terakhir; false bila ada yang mengubahnya di luar prosedur. */
  lockConsistent: boolean;
  /** WP-10: tanggal mulai buku akrual (null = belum aktif) dan akhir bulan akrual terakhir yang dibekukan. */
  accrualStartDate: string | null;
  accrualLockedThrough: string | null;
  /** Saldo awal akrual sudah dikunci (aksi Bekukan hanya tersedia setelahnya). */
  accrualOpeningLocked: boolean;
}

export async function listPeriods(actor: Actor): Promise<PeriodList> {
  assertCan(actor, "finance:view");
  const today = todayIso(env().APP_TIMEZONE);
  const first = await bookkeepingStartMonth(prisma);
  const cur = { year: Number(today.slice(0, 4)), month: Number(today.slice(5, 7)) };
  const S = await getAccrualStartDate(prisma);
  const openingLocked = S ? (await accrualPeriodStatus(prisma, Number(S.slice(0, 4)), Number(S.slice(5, 7)))).kind !== "OPENING_UNLOCKED" : false;
  const rows = await prisma.accountingPeriod.findMany({ include: { closedBy: { select: { name: true } } } });
  const byKey = new Map(rows.map((r) => [periodKey(r.year, r.month), r]));
  const lockedThrough = (await prisma.companySettings.findUnique({ where: { id: 1 }, select: { booksLockedThrough: true } }))?.booksLockedThrough;
  const out: PeriodDto[] = [];
  if (first) {
    const closedRows = rows.filter((r) => r.status === "CLOSED");
    const lastClosed = closedRows.length ? Math.max(...closedRows.map((r) => periodIndex(r.year, r.month))) : null;
    // verifikasi foto: satu kali muat buku besar sampai akhir periode tertutup terakhir
    let verify: ((end: string) => ReturnType<typeof trialBalance>) | null = null;
    if (lastClosed !== null) {
      const lastY = Math.floor((lastClosed - 1) / 12), lastM = ((lastClosed - 1) % 12) + 1;
      const { lines, coa } = await loadGl(periodEnd(lastY, lastM));
      verify = (end) => trialBalance(lines, coa, end);
    }
    // WP-10: foto buku akrual aktif per bulan + verifikasi (satu muat buku akrual sampai bulan beku terakhir).
    const accrualRows = S ? await prisma.accountingPeriodAccrualSnapshot.findMany({ where: { supersededAt: null }, include: { createdBy: { select: { name: true } } } }) : [];
    const accrualByKey = new Map(accrualRows.map((r) => [periodKey(r.year, r.month), r]));
    let accrualVerified: Map<string, boolean> | null = null;
    if (accrualRows.length) {
      // Buku akrual tidak dapat dihitung ulang (data rusak) = bukti perubahan juga: tampilkan "Foto akrual berubah!", bukan menyembunyikannya.
      try { accrualVerified = new Map((await verifyAccrualSnapshots())!.map((v) => [v.key, v.ok])); }
      // Hanya galat deterministik (buku akrual tidak dapat disusun = AppError) yang ditandai "berubah"; galat sementara (koneksi/batas waktu) → tidak diperiksa.
      catch (e) {
        console.error("[periods] verifikasi foto akrual gagal:", e);
        accrualVerified = e instanceof AppError ? new Map(accrualRows.map((r) => [periodKey(r.year, r.month), false])) : null;
      }
    }
    for (const p of periodsBetween(first, cur)) {
      const k = periodKey(p.year, p.month);
      const r = byKey.get(k);
      const end = periodEnd(p.year, p.month);
      const snap = r?.snapshot as Snapshot | null | undefined;
      const prevOk = periodIndex(p.year, p.month) === periodIndex(first.year, first.month) || byKey.get(periodKey(prevPeriod(p.year, p.month).year, prevPeriod(p.year, p.month).month))?.status === "CLOSED";
      const closed = r?.status === "CLOSED";
      out.push({
        ...p, key: k, label: periodLabel(p.year, p.month), start: periodStart(p.year, p.month), end,
        state: closed ? "CLOSED" : r ? "REOPENED" : !periodHasEnded(p.year, p.month, today) ? "CURRENT" : "OPEN",
        closedAt: r?.closedAt?.toISOString() ?? null, closedByName: r?.closedBy?.name ?? null, note: r?.note ?? null,
        acknowledged: (r?.acknowledged as PeriodDto["acknowledged"] | null) ?? [],
        reopenReason: r?.reopenReason ?? null, reopenedAt: r?.reopenedAt?.toISOString() ?? null,
        verified: closed && snap && verify ? hashTb(end, verify(end).rows.map((x) => ({ code: x.code, net: x.net }))) === r!.snapshotHash : null,
        snapshot: closed && snap ? { totalDebit: snap.totalDebit, assets: snap.balanceSheet.assets, liabilities: snap.balanceSheet.liabilities, equity: snap.balanceSheet.equity, revenue: snap.month.revenue, profitBeforeTax: snap.month.profitBeforeTax } : null,
        canClose: !closed && periodHasEnded(p.year, p.month, today) && prevOk,
        canReopen: closed && lastClosed === periodIndex(p.year, p.month),
        accrual: !S || periodStart(p.year, p.month) < `${S.slice(0, 7)}-01` ? null : (() => {
          const a = accrualByKey.get(k);
          const snap = a?.snapshot as AccrualPeriodSnapshot | undefined;
          const prevKey = periodKey(prevPeriod(p.year, p.month).year, prevPeriod(p.year, p.month).month);
          const isFirst = periodStart(p.year, p.month) === `${S.slice(0, 7)}-01`;
          return {
            frozen: !!a, source: (a?.source as "CLOSE" | "FREEZE" | undefined) ?? null, frozenAt: a?.createdAt.toISOString() ?? null, frozenByName: a?.createdBy.name ?? null,
            note: a?.note ?? null, acknowledged: (a?.acknowledged as { id: string; label: string; detail: string }[] | undefined) ?? [],
            verified: a ? accrualVerified?.get(k) ?? null : null,
            snapshot: snap ? { assets: snap.balanceSheet.assets, revenue: snap.month.revenue, profitBeforeTax: snap.month.profitBeforeTax } : null,
            canFreeze: closed && !a && openingLocked && (isFirst || accrualByKey.has(prevKey)),
          };
        })(),
      });
    }
  }
  const closedEnds = rows.filter((r) => r.status === "CLOSED").map((r) => periodEnd(r.year, r.month)).sort();
  const locked = lockedThrough ? dateToIso(lockedThrough) : null;
  return {
    periods: out.reverse(), lockedThrough: locked, lockConsistent: locked === (closedEnds.at(-1) ?? null),
    accrualStartDate: S, accrualLockedThrough: S ? await getAccrualLockedThrough(prisma) : null, accrualOpeningLocked: openingLocked,
  };
}

export const monthSchema = z.object({ year: z.coerce.number().int().min(2000).max(2200), month: z.coerce.number().int().min(1).max(12) });

export async function getPeriodChecklist(actor: Actor, raw: unknown): Promise<{ year: number; month: number; label: string; checks: CheckItem[]; closable: boolean }> {
  assertCan(actor, "finance:view");
  const { year, month } = parseInput(monthSchema, raw);
  const { checks } = await prisma.$transaction((tx) => computeChecks(tx, year, month), { isolationLevel: "RepeatableRead", maxWait: 10_000, timeout: 90_000 });
  return { year, month, label: periodLabel(year, month), checks, closable: checks.filter((c) => c.severity === "HARD").every((c) => c.ok) };
}

// ───────────────────────────── Tutup & buka kembali ─────────────────────────────
export const closePeriodSchema = monthSchema.extend({
  /** id peringatan lunak yang diakui pengguna */
  acknowledge: z.array(z.string().max(40)).max(20).default([]),
  note: requiredText(5, 300, "Catatan penutupan"),
});

export async function closePeriod(actor: Actor, raw: unknown): Promise<PeriodDto> {
  assertCan(actor, "books:lock");
  const input = parseInput(closePeriodSchema, raw);
  await prisma.$transaction(async (tx) => {
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext('books_lock'))`; // menunggu transaksi pencatatan yang sedang berjalan
    const existing = await tx.accountingPeriod.findUnique({ where: { year_month: { year: input.year, month: input.month } } });
    if (existing?.status === "CLOSED") throw Errors.conflict(`${periodLabel(input.year, input.month)} sudah ditutup.`);
    const { checks, snapshot, accrual } = await computeChecks(tx, input.year, input.month);
    const hard = checks.filter((c) => c.severity === "HARD" && !c.ok);
    if (hard.length) throw Errors.conflict(`Belum dapat ditutup: ${hard.map((c) => `${c.label} (${c.detail})`).join("; ")}.`);
    const soft = checks.filter((c) => c.severity === "SOFT" && !c.ok);
    const unack = soft.filter((c) => !input.acknowledge.includes(c.id));
    if (unack.length) throw Errors.validation(`Akui peringatan berikut sebelum menutup: ${unack.map((c) => c.label).join("; ")}.`, { acknowledge: "Ada peringatan yang belum diakui" });
    // Peringatan akrual yang diakui disimpan di foto akrual (bila ada); periode kas menyimpan peringatannya sendiri seperti sebelum WP-10.
    const ack = soft.filter((c) => !accrual || !c.id.startsWith(ACCRUAL_CHECK_PREFIX)).map((c) => ({ id: c.id, label: c.label, detail: c.detail }));
    const hash = hashTb(snapshot.asOf, snapshot.trialBalance);
    const data = { status: "CLOSED" as const, closedAt: new Date(), closedById: actor.userId, note: input.note, acknowledged: ack as unknown as Prisma.InputJsonValue, snapshot: snapshot as unknown as Prisma.InputJsonValue, snapshotHash: hash };
    if (existing) await tx.accountingPeriod.update({ where: { id: existing.id }, data });
    else await tx.accountingPeriod.create({ data: { year: input.year, month: input.month, ...data } });
    const accrualRow = accrual
      ? await insertAccrualSnapshot(tx, actor, { year: input.year, month: input.month, source: "CLOSE", note: input.note, checks: checks.filter((c) => c.id.startsWith(ACCRUAL_CHECK_PREFIX)), built: accrual })
      : null;
    await writeAudit(tx, actor, {
      action: "period.close", entityType: "AccountingPeriod", entityId: periodKey(input.year, input.month),
      summary: `${periodLabel(input.year, input.month)} ditutup${accrualRow ? " (buku kas & buku akrual)" : ""}`,
      after: {
        hash, totalDebit: snapshot.totalDebit, assets: snapshot.balanceSheet.assets, acknowledged: soft.map((a) => a.id),
        ...(accrual && accrualRow ? { accrualHash: accrualRow.hash, accrualAssets: accrual.snapshot.balanceSheet.assets } : {}),
      }, reason: input.note,
    });
  }, { maxWait: 10_000, timeout: 90_000 });
  return (await listPeriods(actor)).periods.find((p) => p.year === input.year && p.month === input.month)!;
}

export const reopenPeriodSchema = monthSchema.extend({ reason: z.string().trim().min(5, "Alasan minimal 5 karakter").max(300) });
export async function reopenPeriod(actor: Actor, raw: unknown): Promise<PeriodDto> {
  assertCan(actor, "books:lock");
  const input = parseInput(reopenPeriodSchema, raw);
  await transaction(async (tx) => {
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext('books_lock'))`;
    const r = await tx.accountingPeriod.findUnique({ where: { year_month: { year: input.year, month: input.month } } });
    if (!r || r.status !== "CLOSED") throw Errors.conflict(`${periodLabel(input.year, input.month)} belum ditutup.`);
    const later = await tx.accountingPeriod.findMany({ where: { status: "CLOSED" } });
    if (later.some((x) => periodIndex(x.year, x.month) > periodIndex(r.year, r.month))) throw Errors.conflict("Buka kembali dimulai dari periode terakhir yang ditutup.");
    const frozen = await tx.accountingPeriodAccrualSnapshot.findFirst({ where: { year: r.year, month: r.month, supersededAt: null }, select: { snapshotHash: true } });
    // Trigger `accounting_periods_zz_accrual_supersede` menandai foto akrual bulan ini tidak berlaku (WP-10).
    await tx.accountingPeriod.update({ where: { id: r.id }, data: { status: "OPEN", reopenedAt: new Date(), reopenedById: actor.userId, reopenReason: input.reason } });
    await writeAudit(tx, actor, {
      action: "period.reopen", entityType: "AccountingPeriod", entityId: periodKey(input.year, input.month),
      summary: `${periodLabel(input.year, input.month)} dibuka kembali${frozen ? " (foto buku akrual bulan ini tidak berlaku lagi)" : ""}`, reason: input.reason,
      ...(frozen ? { before: { accrualHash: frozen.snapshotHash } } : {}),
    });
  });
  return (await listPeriods(actor)).periods.find((p) => p.year === input.year && p.month === input.month)!;
}

export { nextPeriod };
