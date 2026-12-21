/**
 * Keputusan #94 (WP-11) — angka dashboard dari buku akrual, fungsi MURNI.
 *  • Pendapatan diakui = `glIncome(...).totalRevenue` (pendapatan usaha 4-1xxx neto setelah 4-1900) — SAMA dengan Laba Rugi basis akrual.
 *  • Pendapatan diterima di muka = saldo 2-1300 per `asOf` (sisi kredit positif) — sama dengan Neraca / laporan pendapatan diterima di muka.
 *  • Tren per bulan: bulan seluruhnya sebelum S atau sesudah `asOf` = null (tidak tersedia); nilai boleh NEGATIF (pembatalan/nota kredit
 *    atas pendapatan bulan sebelumnya).
 */
import { glIncome, type GlAccount, type GlLine } from "../ledger";
import { CODE_DEFERRED_REVENUE, CODE_REVENUE_CONTRA } from "./accounts";

export interface AccrualDashboardFigures {
  from: string; to: string; clamped: boolean;
  recognized: number;
  /** Pengurang 4-1900 neto pada rentang (positif = mengurangi pendapatan); informasi. */
  contra: number;
  deferred: number;
  trend: { month: string; recognized: number | null }[];
}

const monthEnd = (m: string) => new Date(Date.UTC(Number(m.slice(0, 4)), Number(m.slice(5, 7)), 0)).toISOString().slice(0, 10);
const maxD = (a: string, b: string) => (a > b ? a : b);
const minD = (a: string, b: string) => (a < b ? a : b);

/** `months` = bulan grafik dashboard (`YYYY-MM`, dari getDashboard().trend) agar sumbu sama persis dengan dua seri lama. */
export function accrualDashboardFigures(lines: GlLine[], coa: GlAccount[], startDate: string, from: string, asOf: string, months: readonly string[]): AccrualDashboardFigures {
  const fromEff = maxD(from, startDate);
  const recognized = glIncome(lines, coa, fromEff, asOf).totalRevenue;
  const contraId = coa.find((a) => a.code === CODE_REVENUE_CONTRA)?.id;
  const deferredId = coa.find((a) => a.code === CODE_DEFERRED_REVENUE)?.id;
  let contra = 0, deferred = 0;
  for (const l of lines) {
    if (contraId && l.accountId === contraId && l.date >= fromEff && l.date <= asOf) contra += l.debit - l.credit;
    if (deferredId && l.accountId === deferredId && l.date <= asOf) deferred += l.credit - l.debit;
  }
  const trend = months.map((m) => {
    const ms = `${m}-01`, me = monthEnd(ms);
    if (me < startDate || ms > asOf) return { month: m, recognized: null };
    return { month: m, recognized: glIncome(lines, coa, maxD(ms, fromEff), minD(me, asOf)).totalRevenue };
  });
  return { from: fromEff, to: asOf, clamped: from < startDate, recognized, contra, deferred, trend };
}

/**
 * R6-B6 (audit PR #6 A-13): keterangan tile "Pendapatan Diakui" atas mutasi 4-1900 (pengurang pendapatan) dalam rentang. Mutasi debit (> 0) =
 * pendapatan sudah dikurangi nota kredit/pembatalan; mutasi kredit (< 0) = pemulihan (nota kredit/pembatalan yang dibatalkan) ikut menambah
 * pendapatan. `fmt` = pemformat rupiah tampilan.
 */
export function contraNote(contra: number, fmt: (n: number) => string): string {
  if (contra > 0) return `sudah dikurangi nota kredit/pembatalan ${fmt(contra)}`;
  if (contra < 0) return `termasuk pemulihan nota kredit/pembatalan ${fmt(-contra)}`;
  return "";
}

