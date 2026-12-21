import "server-only";
import { describeDiagnostic, errorDiagnostics } from "@/lib/accounting/accrual/types";
import { z } from "zod";
import type { Prisma, PrismaClient } from "@prisma/client";
import { prisma, type Tx } from "../db";
import { AppError, Errors } from "../errors";
import { parseInput } from "../validate";
import { assertCan, type Actor } from "../actor";
import { writeAudit } from "../audit";
import { getAccrualStartDate } from "./accrual-settings";
import { loadAccrualGlTx, type AccrualGl, type LoadedCashGl } from "./accrual-ledger";
import { accrualTemplatesNotRecorded } from "./accrual-journals";
import { recomputeOpeningHash } from "./accrual-opening";
import { hashTb } from "./period-hash";
import { balanceSheet, glIncome, trialBalance } from "@/lib/accounting/ledger";
import { isVatRounding, VAT_ROUNDING_LIMIT, vatRoundingResiduals } from "@/lib/accounting/accrual/vat-residual";
import { checkConservation, checkCrossInvariants, checkProfitBridge, checkSubledgers, checkVatSubledger, crossViolations, type InvariantViolation } from "@/lib/accounting/accrual/invariants";
import { profitBridge } from "@/lib/accounting/accrual/bridge";
import { dppPerLine } from "@/lib/accounting/accrual/allocation";
import { billRemainingAt } from "@/lib/accounting/accrual/bills";
import { ACCRUAL_MATERIALITY } from "@/lib/accounting/limits";
import { isPastDue } from "@/lib/finance/due-date";
import { periodEnd, periodIndex, periodKey, periodLabel, periodStart, prevPeriod, type CheckItem } from "@/lib/accounting/periods";
import { formatRupiah } from "@/lib/finance/money";
import { formatDateLong } from "@/lib/format";
import { requiredText } from "@/lib/validation/common";

type Client = PrismaClient | Prisma.TransactionClient;

/**
 * ═══════════ TUTUP BUKU AKRUAL (WP-10) ═══════════
 * Foto buku akrual per bulan (`accounting_period_accrual_snapshots`, append-only) — neraca saldo AKRUAL per akhir bulan + hash (rumus `hashTb`,
 * sama dengan foto kas). `accrualLockedThrough` = akhir bulan foto aktif terakhir; pagar beku menolak tanggal ≤ itu pada semua tabel akrual-saja.
 * Keputusan pimpinan 8 Des 2026 (WP-10):
 *  1. Bulan ≥ S boleh ditutup buku KAS-nya sebelum saldo awal akrual dikunci (peringatan); foto akrualnya dibuat menyusul lewat aksi
 *     "Bekukan buku akrual bulan …" (berurutan, alasan wajib, daftar periksa akrual berlaku).
 *  2. Setelah saldo awal dikunci (dan bulan sebelumnya sudah dibekukan), tutup buku = satu tombol & satu transaksi: syarat WAJIB kas DAN akrual,
 *     foto kas dan foto akrual dibuat bersamaan. Buka kembali periode kas menonaktifkan foto akrual bulan itu (trigger).
 * Daftar periksa akrual (id berawalan `accrual-`):
 *  • WAJIB: saldo awal terkunci; bulan sebelumnya sudah dibekukan; I-1, I-2, I-3, I-6 cocok per akhir bulan; foto akrual bulan-bulan sebelumnya masih
 *    cocok (hash); tidak ada tagihan pemasok menunggu / nota kredit diajukan bertanggal ≤ akhir bulan.
 *  • PERINGATAN (diakui + catatan): program ≥ batas materialitas (K-7, `ACCRUAL_MATERIALITY`) terlaksana di bulan itu; templat beban akrual belum
 *    dicatat; pernyataan "tidak ada program terlaksana ≥ batas yang belum diinvoice"; tagihan pemasok ≥ batas lewat jatuh tempo (`isPastDue`, C-10)
 *    belum dibayar.
 */
export const ACCRUAL_CHECK_PREFIX = "accrual-";

export interface AccrualPeriodSnapshot {
  version: 1; asOf: string; startDate: string; openingHash: string;
  trialBalance: { code: string; net: number }[]; totalDebit: number; totalCredit: number;
  balanceSheet: { assets: number; liabilities: number; equity: number };
  month: { revenue: number; profitBeforeTax: number };
}

const R = (n: number) => formatRupiah(n, "PLAIN");
const monthStartIso = (iso: string) => `${iso.slice(0, 7)}-01`;

export async function activeOpening(db: Client): Promise<{ id: string; snapshotHash: string } | null> {
  return db.accrualOpening.findFirst({ where: { reopenedAt: null }, select: { id: true, snapshotHash: true } });
}

/** Foto buku akrual per akhir bulan dari buku akrual yang sudah dimuat (≥ akhir bulan). */
export function buildAccrualSnapshot(gl: AccrualGl, year: number, month: number, openingHash: string): { snapshot: AccrualPeriodSnapshot; hash: string } {
  const end = periodEnd(year, month);
  const from = periodStart(year, month) < gl.startDate ? gl.startDate : periodStart(year, month);
  const tb = trialBalance(gl.lines, gl.coa, end);
  const bs = balanceSheet(gl.lines, gl.coa, end);
  const pl = glIncome(gl.lines, gl.coa, from, end);
  const rows = tb.rows.map((r) => ({ code: r.code, net: r.net }));
  const snapshot: AccrualPeriodSnapshot = {
    version: 1, asOf: end, startDate: gl.startDate, openingHash, trialBalance: rows, totalDebit: tb.totalDebit, totalCredit: tb.totalCredit,
    balanceSheet: { assets: bs.totalAssets, liabilities: bs.totalLiabilities, equity: bs.totalEquity }, month: { revenue: pl.totalRevenue, profitBeforeTax: pl.profitBeforeTax },
  };
  return { snapshot, hash: hashTb(end, rows) };
}

/** Hash neraca saldo akrual per akhir bulan dihitung ulang dari buku yang sudah dimuat. */
export const recomputeAccrualHash = (gl: AccrualGl, year: number, month: number) => {
  const end = periodEnd(year, month);
  return hashTb(end, trialBalance(gl.lines, gl.coa, end).rows.map((r) => ({ code: r.code, net: r.net })));
};

export type AccrualPeriodStatus =
  /** S kosong atau bulan sebelum bulan S: daftar periksa akrual tidak berlaku. */
  | { kind: "NA" }
  /** Saldo awal belum dikunci: kas boleh ditutup tanpa foto (keputusan 1). */
  | { kind: "OPENING_UNLOCKED"; S: string }
  /** Saldo awal terkunci tetapi bulan sebelumnya belum dibekukan: aktivasi berurutan dulu. */
  | { kind: "PREVIOUS_NOT_FROZEN"; S: string; previous: { year: number; month: number } }
  | { kind: "APPLIES"; S: string; opening: { id: string; snapshotHash: string } };

/** Apakah foto akrual berlaku untuk bulan ini (dan bila tidak, mengapa). */
export async function accrualPeriodStatus(db: Client, year: number, month: number): Promise<AccrualPeriodStatus> {
  const S = await getAccrualStartDate(db);
  if (!S || periodStart(year, month) < monthStartIso(S)) return { kind: "NA" };
  const opening = await activeOpening(db);
  if (!opening) return { kind: "OPENING_UNLOCKED", S };
  if (periodStart(year, month) > monthStartIso(S)) {
    const prev = prevPeriod(year, month);
    const frozen = await db.accountingPeriodAccrualSnapshot.findFirst({ where: { year: prev.year, month: prev.month, supersededAt: null }, select: { id: true } });
    if (!frozen) return { kind: "PREVIOUS_NOT_FROZEN", S, previous: prev };
  }
  return { kind: "APPLIES", S, opening };
}

/**
 * Daftar periksa akrual untuk bulan `year-month` + foto yang akan disimpan (bila berlaku). Dipanggil dari `computeChecks` (tutup buku) dan aksi Bekukan,
 * di dalam transaksi yang memegang 'books_lock' EKSKLUSIF (pencatat menunggu) — buku akrual dimuat setelah kunci didapat.
 */
export async function computeAccrualChecks(db: Tx | Client, year: number, month: number, cash?: LoadedCashGl): Promise<{ checks: CheckItem[]; snapshot: { snapshot: AccrualPeriodSnapshot; hash: string; openingId: string } | null }> {
  const status = await accrualPeriodStatus(db, year, month);
  const checks: CheckItem[] = [];
  const add = (id: string, label: string, severity: "HARD" | "SOFT", ok: boolean, detail: string) => checks.push({ id: `${ACCRUAL_CHECK_PREFIX}${id}`, label, severity, ok, detail });
  if (status.kind === "NA") return { checks, snapshot: null };
  if (status.kind === "OPENING_UNLOCKED") {
    add("opening", "Saldo awal akrual sudah dikunci", "SOFT", false,
      `Belum dikunci — buku kas ${periodLabel(year, month)} tetap dapat ditutup; buku akrualnya dibekukan menyusul lewat "Bekukan buku akrual bulan …" setelah saldo awal akrual dikunci (halaman Saldo Awal Akrual).`);
    return { checks, snapshot: null };
  }
  add("opening", "Saldo awal akrual sudah dikunci", "HARD", true, "Terkunci");
  if (status.kind === "PREVIOUS_NOT_FROZEN") {
    add("previous", "Buku akrual bulan sebelumnya sudah dibekukan", "HARD", false,
      `Buku akrual ${periodLabel(status.previous.year, status.previous.month)} belum dibekukan — jalankan "Bekukan buku akrual bulan …" berurutan mulai bulan tertua.`);
    return { checks, snapshot: null };
  }
  const isFirst = periodStart(year, month) === monthStartIso(status.S);
  add("previous", "Buku akrual bulan sebelumnya sudah dibekukan", "HARD", true, isFirst ? "Bulan pertama buku akrual" : `${periodLabel(prevPeriod(year, month).year, prevPeriod(year, month).month)} sudah dibekukan`);

  const start = periodStart(year, month), end = periodEnd(year, month);
  let gl: AccrualGl;
  try { gl = await loadAccrualGlTx(db as Tx, end, cash); } // B-09: buku kas dari tutup buku dipakai ulang (tanggal & transaksi sama)
  catch (e) {
    // Buku akrual tidak dapat disusun (bagan akun belum siap, data sumber rusak): menghalangi penutupan, bukan galat 500.
    if (!(e instanceof AppError)) throw e;
    add("ledger", "Buku akrual dapat disusun", "HARD", false, e.message);
    return { checks, snapshot: null };
  }

  // I-1, I-2, I-3, I-6 per akhir bulan
  const violations = crossViolations(checkCrossInvariants(gl.input, gl.result, [end])); // B-06: pemeriksa yang sama dengan neraca & kunci saldo awal
  add("invariants", "Pemeriksaan silang buku akrual cocok (kas I-1, seimbang I-2, piutang I-3, utang usaha & prabayar I-6)", "HARD", violations.length === 0,
    violations.length === 0 ? `Cocok per ${formatDateLong(end)}` : violations.slice(0, 3).map((v) => `${v.code}: ${v.message}`).join("; ") + (violations.length > 3 ? ` (+${violations.length - 3} lainnya)` : ""));

  // B-07 (keputusan #88): I-4, I-5, I-7 sebagai PERINGATAN (diakui + catatan, tersimpan di foto akrual). I-7 untuk bulan ini (≥ S); bulan sebelumnya
  // sudah dijaga foto beku.
  const detail = (vs: InvariantViolation[], hint: string) => `${vs.slice(0, 3).map((v) => `${v.code}: ${v.message}`).join("; ")}${vs.length > 3 ? ` (+${vs.length - 3} lainnya)` : ""} — ${hint}`;
  const i4 = checkSubledgers(gl.input, gl.result, [end]).filter((v) => v.code === "I-4");
  add("i4-advances", "Uang muka pelanggan cocok dengan sub-buku pembayaran (I-4)", "SOFT", i4.length === 0,
    i4.length === 0 ? `Cocok per ${formatDateLong(end)}` : detail(i4, "periksa pembayaran yang diterima sebelum tanggal invoice; hubungi Administrator bila tidak jelas"));
  const i5 = checkConservation(gl.input, gl.result, [end]);
  add("i5-deferred", "Kekekalan pendapatan per baris invoice (I-5): diakui + ditangguhkan + nota kredit + batal = DPP", "SOFT", i5.length === 0,
    i5.length === 0 ? `Cocok per ${formatDateLong(end)}` : detail(i5, "hubungi Administrator"));
  const bridgeFrom = start < gl.startDate ? gl.startDate : start;
  const br = profitBridge({ coa: gl.coa, cashLines: gl.result.cashLines, accrualLines: gl.result.lines, from: bridgeFrom, to: end, payments: gl.input.payments, ...(gl.input.preStartReversalIds ? { preStartReversalIds: gl.input.preStartReversalIds } : {}) });
  const i7 = checkProfitBridge(gl.input, gl.result, bridgeFrom, end, br);
  const equityRow = br.rows.find((r) => r.key === "r3c")?.amount ?? 0;
  add("i7-bridge", "Rekonsiliasi laba kas ↔ akrual bulan ini terjelaskan (I-7)", "SOFT", i7.length === 0,
    i7.length === 0 ? `Selisih laba ${R(br.difference)} terjelaskan seluruhnya; koreksi saldo awal 3-2100 ${R(equityRow)}` : detail(i7, "lihat laporan Rekonsiliasi Laba Kas ↔ Akrual"));
  // R6-A5 (audit PR #6 A-09): selisih PPN setelah nota kredit > Rp1 pada invoice yang lunas bulan ini bukan pembulatan (#91) — PERINGATAN.
  const residuals = vatRoundingResiduals(gl.input, end, bridgeFrom).filter((r) => !isVatRounding(r));
  const legacyPaid = new Set(gl.input.payments.filter((p) => p.date < gl.startDate).map((p) => p.invoiceId));
  add("vat-residual", `Selisih PPN setelah nota kredit pada invoice yang lunas bulan ini tidak melebihi pembulatan ${R(VAT_ROUNDING_LIMIT)}`, "SOFT", residuals.length === 0,
    residuals.length === 0 ? "Tidak ada" : `${residuals.slice(0, 3).map((r) => `${r.label}: ${R(r.residual)}${legacyPaid.has(r.invoiceId) ? " (ada pembayaran sebelum buku akrual — kemungkinan selisih PPN pembayaran lama)" : ""}`).join("; ")}${residuals.length > 3 ? ` (+${residuals.length - 3} lainnya)` : ""} — hubungi Administrator`);
  // R6-A1 (audit PR #6 A-01): I-8 sub-buku PPN keluaran 2-1210 per sumber untuk bulan ini — PERINGATAN (pola #88).
  const i8 = checkVatSubledger(gl.input, gl.result, bridgeFrom, end);
  add("vat-subledger", "PPN keluaran 2-1210 cocok dengan sub-buku per sumber (I-8)", "SOFT", i8.length === 0,
    i8.length === 0 ? `Cocok per ${formatDateLong(end)}` : detail(i8, "hubungi Administrator"));

  // P0-2: data sumber yang tidak dapat dibukukan apa adanya (diagnostik ERROR bertanggal ≤ akhir bulan) — buku memakai perlakuan aman sementara.
  const errs = errorDiagnostics(gl.result.diagnostics, end);
  add("diagnostics", "Data sumber buku akrual sah (tidak ada diagnostik galat mesin)", "HARD", errs.length === 0,
    errs.length === 0 ? "Tidak ada masalah data" : errs.slice(0, 3).map(describeDiagnostic).join("; ") + (errs.length > 3 ? ` (+${errs.length - 3} lainnya)` : "") + " — perbaiki datanya (hubungi Administrator)");

  // Foto akrual bulan-bulan sebelumnya masih cocok
  const frozen = (await db.accountingPeriodAccrualSnapshot.findMany({ where: { supersededAt: null }, select: { year: true, month: true, snapshotHash: true } }))
    .filter((p) => periodIndex(p.year, p.month) < periodIndex(year, month));
  const changed = frozen.filter((p) => recomputeAccrualHash(gl, p.year, p.month) !== p.snapshotHash).map((p) => periodLabel(p.year, p.month));
  add("snapshots", "Foto buku akrual bulan yang sudah dibekukan masih cocok", "HARD", changed.length === 0,
    changed.length === 0 ? (frozen.length ? `${frozen.length} bulan terverifikasi` : "Belum ada bulan akrual yang dibekukan") : `Angka akrual ${changed.join(", ")} berubah sejak dibekukan — periksa audit log sebelum melanjutkan`);

  // B-08: saldo awal akrual dihitung ulang (bukan hanya "kunci ada"); foto bulan ini mencantumkan hash yang terbukti masih berlaku.
  // Jalur cepat: dari buku yang sudah dimuat (≥ S). Bila berbeda, hitung ulang dari buku yang dimuat TEPAT sampai S (sama dengan kunci & db:reconcile)
  // agar data bertanggal sesudah S tidak pernah menghasilkan blokir palsu.
  const stored = status.opening.snapshotHash;
  let opening: { ok: boolean; hash: string | null; error?: string } = { ok: recomputeOpeningHash(gl) === stored, hash: null };
  if (!opening.ok) {
    try { const h = recomputeOpeningHash(end === status.S ? gl : await loadAccrualGlTx(db as Tx, status.S)); opening = { ok: h === stored, hash: h }; }
    catch (e) { if (!(e instanceof AppError)) throw e; opening = { ok: false, hash: null, error: e.message }; }
  }
  add("opening-hash", "Saldo awal akrual masih sama dengan saat dikunci", "HARD", opening.ok,
    opening.ok ? `Dihitung ulang: cocok (${stored.slice(0, 12)}…)`
      : opening.error ? `Saldo awal akrual tidak dapat dihitung ulang: ${opening.error}`
        : `Saldo awal akrual per ${formatDateLong(status.S)} berubah sejak dikunci (hash ${opening.hash?.slice(0, 12)}… ≠ ${stored.slice(0, 12)}…) — periksa audit log sebelum melanjutkan`);

  // Tidak ada keputusan yang menunggu
  const pendingBills = await db.vendorBill.count({ where: { status: "PENDING", billDate: { lte: new Date(`${end}T00:00:00Z`) } } });
  const submittedNotes = await db.creditNote.count({ where: { status: "SUBMITTED", creditNoteDate: { lte: new Date(`${end}T00:00:00Z`) } } });
  add("pending", "Tidak ada tagihan pemasok menunggu / nota kredit diajukan bertanggal ≤ akhir bulan", "HARD", pendingBills + submittedNotes === 0,
    pendingBills + submittedNotes === 0 ? "Semua sudah diputuskan" : [pendingBills ? `${pendingBills} tagihan pemasok menunggu persetujuan` : "", submittedNotes ? `${submittedNotes} nota kredit menunggu persetujuan` : ""].filter(Boolean).join("; ") + ` (bertanggal ≤ ${formatDateLong(end)}; setujui atau tolak)`);

  // PERINGATAN — program ≥ batas materialitas (K-7, ACCRUAL_MATERIALITY) yang terlaksana di bulan itu (rencana terkini)
  const running: string[] = [];
  for (const inv of gl.input.invoices) {
    if (inv.cancelDate && inv.cancelDate < start) continue;
    const dpp = dppPerLine(inv);
    inv.items.forEach((it, i) => {
      const plan = [...it.plans].sort((a, b) => b.seq - a.seq)[0];
      if (!plan || plan.recognition !== "PROGRAM" || !plan.programStart || !plan.programEnd) return;
      if (plan.programStart > end || plan.programEnd < start || (dpp[i] ?? 0) < ACCRUAL_MATERIALITY) return;
      running.push(`${inv.label} baris ${it.lineNo}`);
    });
  }
  add("programs", "Program terlaksana di bulan ini sesuai jadwal", "SOFT", running.length === 0,
    running.length === 0 ? `Tidak ada program ≥ ${R(ACCRUAL_MATERIALITY)} berjadwal di bulan ini` : `${running.length} baris program ≥ ${R(ACCRUAL_MATERIALITY)} berjadwal di bulan ini (${running.slice(0, 5).join(", ")}${running.length > 5 ? ", …" : ""}): terlaksana sesuai jadwal? Bila tertunda, ubah jadwal sebelum menutup.`);

  const templates = await accrualTemplatesNotRecorded(db as Tx, periodKey(year, month));
  add("templates", "Templat beban akrual bulan ini sudah dicatat", "SOFT", templates.length === 0,
    templates.length === 0 ? "Semua templat aktif sudah dicatat" : `Belum dicatat: ${templates.map((t) => t.name).join(", ")}`);

  add("uninvoiced", `Tidak ada program terlaksana ≥ ${R(ACCRUAL_MATERIALITY)} yang belum diinvoice`, "SOFT", false,
    `Pernyataan Finance Manager: tidak ada program terlaksana ≥ ${R(ACCRUAL_MATERIALITY)} di bulan ini yang belum diinvoice (atau sudah dicatat sebagai pendapatan masih harus diterima lewat jurnal penyesuaian akrual).`);

  const entryDate = new Map(gl.input.entries.map((e) => [e.id, e.date]));
  const linksOf = new Map<string, (typeof gl.input.billPayments)[number][]>(); // B-09: tautan per tagihan sekali (urutan masukan), bukan disaring ulang per tagihan
  for (const p of gl.input.billPayments) { const g = linksOf.get(p.billId); if (g) g.push(p); else linksOf.set(p.billId, [p]); }
  const remaining = (b: (typeof gl.input.vendorBills)[number]) => billRemainingAt(b, linksOf.get(b.id) ?? [], entryDate, end);
  // P2 C-10: satu aturan jatuh tempo (`isPastDue`: dueDate < tanggal acuan; acuan = akhir bulan). C-09: hanya tagihan ≥ batas materialitas (K-7).
  const due = gl.input.vendorBills.filter((b) => { const d = gl.bills.get(b.id)?.dueDate; return d != null && isPastDue(d, end) && !(b.cancelDate && b.cancelDate <= end) && remaining(b) > 0; });
  const overdue = due.filter((b) => b.total >= ACCRUAL_MATERIALITY);
  const small = due.length - overdue.length;
  const overdueTotal = overdue.reduce((s, b) => s + remaining(b), 0);
  const smallNote = small > 0 ? ` (${small} tagihan di bawah ${R(ACCRUAL_MATERIALITY)} tidak ditandai)` : "";
  add("bills-due", `Tidak ada tagihan pemasok ≥ ${R(ACCRUAL_MATERIALITY)} lewat jatuh tempo yang belum dibayar`, "SOFT", overdue.length === 0,
    overdue.length === 0 ? `Bersih${smallNote}` : `${overdue.length} tagihan jatuh tempo sebelum ${formatDateLong(end)} masih bersisa ${R(overdueTotal)}${smallNote}`);

  return { checks, snapshot: { ...buildAccrualSnapshot(gl, year, month, status.opening.snapshotHash), openingId: status.opening.id } };
}

/** Simpan foto akrual (di dalam transaksi tutup buku / aksi Bekukan). Peringatan akrual yang diakui disimpan di foto, bukan di `accounting_periods`. */
export async function insertAccrualSnapshot(tx: Tx, actor: Actor, args: {
  year: number; month: number; source: "CLOSE" | "FREEZE"; note: string; checks: CheckItem[];
  built: { snapshot: AccrualPeriodSnapshot; hash: string; openingId: string };
}): Promise<{ id: string; hash: string }> {
  const ack = args.checks.filter((c) => c.severity === "SOFT" && !c.ok).map((c) => ({ id: c.id, label: c.label, detail: c.detail }));
  const row = await tx.accountingPeriodAccrualSnapshot.create({
    data: {
      year: args.year, month: args.month, source: args.source, openingId: args.built.openingId,
      snapshot: args.built.snapshot as unknown as Prisma.InputJsonValue, snapshotHash: args.built.hash,
      acknowledged: ack as unknown as Prisma.InputJsonValue, note: args.note, createdById: actor.userId,
    },
  });
  return { id: row.id, hash: args.built.hash };
}

// ───────────────────────────── aksi "Bekukan buku akrual bulan …" (aktivasi) ─────────────────────────────

export const freezeMonthSchema = z.object({ year: z.coerce.number().int().min(2000).max(2200), month: z.coerce.number().int().min(1).max(12) });
export const freezeAccrualSchema = freezeMonthSchema.extend({
  acknowledge: z.array(z.string().max(40)).max(20).default([]),
  reason: requiredText(5, 300, "Alasan"),
});

export interface AccrualFreezeChecklist { year: number; month: number; label: string; checks: CheckItem[]; freezable: boolean; blockedReason: string | null }

async function freezeBlock(db: Client, year: number, month: number): Promise<string | null> {
  const period = await db.accountingPeriod.findUnique({ where: { year_month: { year, month } }, select: { status: true } });
  if (period?.status !== "CLOSED") return `Buku kas ${periodLabel(year, month)} belum ditutup: tutup buku dulu (foto akrual ikut dibuat).`;
  const active = await db.accountingPeriodAccrualSnapshot.findFirst({ where: { year, month, supersededAt: null }, select: { id: true } });
  if (active) return `Buku akrual ${periodLabel(year, month)} sudah dibekukan.`;
  // Alasan yang jelas untuk keadaan di luar daftar periksa (panggilan API langsung): bukan 409 tanpa keterangan.
  const st = await accrualPeriodStatus(db, year, month);
  if (st.kind === "NA") return `Buku akrual belum aktif untuk ${periodLabel(year, month)} (belum diaktifkan, atau bulan sebelum bulan mulai buku akrual): tidak ada yang dibekukan.`;
  if (st.kind === "OPENING_UNLOCKED") return "Saldo awal akrual belum dikunci: buku akrual belum dapat dibekukan. Kunci dulu di halaman Saldo Awal Akrual.";
  if (st.kind === "PREVIOUS_NOT_FROZEN") return `Buku akrual ${periodLabel(st.previous.year, st.previous.month)} belum dibekukan: bekukan berurutan dari bulan mulai buku akrual.`;
  return null;
}

/** Daftar periksa aksi Bekukan (hanya-baca; Staf boleh melihat). */
export async function getAccrualFreezeChecklist(actor: Actor, raw: unknown): Promise<AccrualFreezeChecklist> {
  assertCan(actor, "finance:view");
  const { year, month } = parseInput(freezeMonthSchema, raw);
  const blockedReason = await freezeBlock(prisma, year, month);
  const { checks } = await prisma.$transaction((tx) => computeAccrualChecks(tx, year, month), { isolationLevel: "RepeatableRead", maxWait: 10_000, timeout: 60_000 });
  const ready = checks.some((c) => c.id === `${ACCRUAL_CHECK_PREFIX}invariants`) && checks.filter((c) => c.severity === "HARD").every((c) => c.ok);
  return { year, month, label: periodLabel(year, month), checks, freezable: !blockedReason && ready, blockedReason };
}

/**
 * Bekukan buku akrual bulan yang buku kasnya SUDAH ditutup (sebelum WP-10 live atau sebelum saldo awal akrual dikunci). Berurutan dari bulan S,
 * alasan wajib, daftar periksa akrual berlaku (WAJIB menghalangi, PERINGATAN diakui). Izin `books:lock`. Audit `period.accrual_freeze`.
 */
export async function freezeAccrualPeriod(actor: Actor, raw: unknown): Promise<{ year: number; month: number; snapshotHash: string }> {
  assertCan(actor, "books:lock");
  const input = parseInput(freezeAccrualSchema, raw);
  let hash = "";
  await prisma.$transaction(async (tx) => {
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext('books_lock'))`; // pencatat (pagar beku) menunggu; sama dengan tutup buku
    const blocked = await freezeBlock(tx, input.year, input.month);
    if (blocked) throw Errors.conflict(blocked);
    const { checks, snapshot } = await computeAccrualChecks(tx, input.year, input.month);
    const hard = checks.filter((c) => c.severity === "HARD" && !c.ok);
    if (hard.length || !snapshot) {
      const failed = hard.length ? hard : checks.filter((c) => !c.ok);
      throw Errors.conflict(`Buku akrual ${periodLabel(input.year, input.month)} belum dapat dibekukan: ${failed.map((c) => `${c.label} (${c.detail})`).join("; ")}.`);
    }
    const unack = checks.filter((c) => c.severity === "SOFT" && !c.ok && !input.acknowledge.includes(c.id));
    if (unack.length) throw Errors.validation(`Akui peringatan berikut sebelum membekukan: ${unack.map((c) => c.label).join("; ")}.`, { acknowledge: "Ada peringatan yang belum diakui" });
    const r = await insertAccrualSnapshot(tx, actor, { year: input.year, month: input.month, source: "FREEZE", note: input.reason, checks, built: snapshot });
    hash = r.hash;
    await writeAudit(tx, actor, {
      action: "period.accrual_freeze", entityType: "AccountingPeriod", entityId: periodKey(input.year, input.month), reason: input.reason,
      summary: `Buku akrual ${periodLabel(input.year, input.month)} dibekukan`,
      after: { hash, assets: snapshot.snapshot.balanceSheet.assets, acknowledged: checks.filter((c) => c.severity === "SOFT" && !c.ok).map((c) => c.id) },
    });
  }, { maxWait: 10_000, timeout: 90_000 });
  return { year: input.year, month: input.month, snapshotHash: hash };
}

// ───────────────────────────── verifikasi (halaman Tutup Buku, db:reconcile) ─────────────────────────────

export interface AccrualSnapshotVerification { key: string; year: number; month: number; ok: boolean; stored: boolean; recomputed: boolean }

/** Hitung ulang semua foto akrual AKTIF (satu muat buku akrual sampai bulan terakhir). null = belum ada foto. */
export async function verifyAccrualSnapshots(): Promise<AccrualSnapshotVerification[] | null> {
  const rows = await prisma.accountingPeriodAccrualSnapshot.findMany({ where: { supersededAt: null }, orderBy: [{ year: "asc" }, { month: "asc" }] });
  if (!rows.length) return null;
  const last = rows[rows.length - 1]!;
  const gl = await prisma.$transaction((tx) => loadAccrualGlTx(tx, periodEnd(last.year, last.month)), { isolationLevel: "RepeatableRead", maxWait: 10_000, timeout: 90_000 });
  return rows.map((r) => {
    const snap = r.snapshot as unknown as AccrualPeriodSnapshot;
    const stored = Array.isArray(snap?.trialBalance) && hashTb(periodEnd(r.year, r.month), snap.trialBalance) === r.snapshotHash; // isi foto ↔ hash-nya
    const recomputed = recomputeAccrualHash(gl, r.year, r.month) === r.snapshotHash; // buku akrual sekarang ↔ hash
    return { key: periodKey(r.year, r.month), year: r.year, month: r.month, ok: stored && recomputed, stored, recomputed };
  });
}
