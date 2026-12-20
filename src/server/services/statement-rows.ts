import "server-only";
import type { BalanceSheet, GlIncome, GeneralLedger, TrialBalance } from "@/lib/accounting/ledger";
import { mergeComparative, type BaseRow } from "@/lib/accounting/compare";
import { formatDateLong } from "@/lib/format";
import type { ReportColumn, ReportTable } from "../export";

/**
 * Baris laporan keuangan berstruktur (judul / baris / jumlah / catatan) yang dipakai bersama laporan basis kas (finance-statements.ts) dan basis akrual
 * (accrual-ledger.ts): susunan baris SAMA sehingga kedua basis tampil, diekspor, dan dibandingkan dengan cara yang sama.
 */
export type Row = Record<string, string | number | null>;
export const head = (label: string): Row => ({ item: label, amount: null, kind: "head" });
export const line = (label: string, amount: number): Row => ({ item: label, amount, kind: label.startsWith("   ") ? "line" : "total" });
export const note = (label: string, amount: number): Row => ({ item: label, amount, kind: "note" });
export const lines = (ls: { code: string | null; name: string; amount: number }[], neg = false): Row[] =>
  ls.map((l) => line(`   ${l.code ? `${l.code} ` : ""}${l.name}`, neg ? -l.amount : l.amount));

export const statementColumns: ReportColumn[] = [{ key: "item", label: "Uraian", type: "text", width: 58 }, { key: "amount", label: "Jumlah (Rp)", type: "money", width: 22 }];

export function incomeRows(r: GlIncome): Row[] {
  const rows: Row[] = [
    head("Pendapatan usaha"), ...lines(r.revenue), line("Jumlah pendapatan usaha", r.totalRevenue),
    head("Beban langsung program"), ...lines(r.directCosts), line("Jumlah beban langsung program", r.totalDirectCosts),
    line("Laba kotor program", r.grossProfit),
    head("Beban operasional"), ...lines(r.operatingCosts), line("Jumlah beban operasional", r.totalOperatingCosts),
    line("Laba (rugi) usaha", r.operatingProfit),
    head("Pendapatan lain-lain"), ...lines(r.otherIncome), line("Jumlah pendapatan lain-lain", r.totalOtherIncome),
    line("Laba (rugi) bersih sebelum pajak penghasilan", r.profitBeforeTax),
  ];
  if (r.incomeTax.length) rows.push(head("Beban pajak penghasilan"), ...lines(r.incomeTax), line("Laba (rugi) bersih setelah pajak penghasilan", r.netProfit));
  return rows;
}

export function balanceRows(r: BalanceSheet): Row[] {
  return [
    head("ASET"), head("Aset lancar"), ...lines(r.currentAssets), head("Aset tetap"), ...lines(r.fixedAssets), ...(r.otherAssets.length ? [head("Aset lainnya"), ...lines(r.otherAssets)] : []),
    line("Jumlah aset", r.totalAssets),
    head("LIABILITAS"), head("Liabilitas jangka pendek"), ...lines(r.shortTermLiabilities), head("Liabilitas jangka panjang"), ...lines(r.longTermLiabilities), ...(r.otherLiabilities.length ? lines(r.otherLiabilities) : []),
    line("Jumlah liabilitas", r.totalLiabilities),
    head("EKUITAS"), ...lines(r.equity), line("   Saldo laba tahun-tahun sebelumnya (hasil usaha)", r.retainedEarningsPrior), line("   Laba (rugi) tahun berjalan", r.currentYearProfit),
    line("Jumlah ekuitas", r.totalEquity), line("Jumlah liabilitas dan ekuitas", r.totalLiabilities + r.totalEquity),
    line("Selisih (aset − liabilitas − ekuitas); harus 0", r.difference),
  ];
}

export function trialBalanceTable(r: TrialBalance): Pick<ReportTable, "columns" | "rows" | "totals"> {
  return {
    columns: [{ key: "code", label: "Kode", type: "text" as const, width: 10 }, { key: "name", label: "Nama akun", type: "text" as const, width: 52 }, { key: "debit", label: "Debit (Rp)", type: "money" as const, width: 20 }, { key: "credit", label: "Kredit (Rp)", type: "money" as const, width: 20 }],
    rows: r.rows.map((x) => ({ code: x.code, name: x.name, debit: x.debit, credit: x.credit })),
    totals: { code: "TOTAL", name: null, debit: r.totalDebit, credit: r.totalCredit },
  };
}

export function generalLedgerTable(g: GeneralLedger): Pick<ReportTable, "columns" | "rows" | "totals"> {
  return {
    columns: [{ key: "date", label: "Tanggal", type: "date" as const, width: 13 }, { key: "ref", label: "Sumber", type: "text" as const, width: 26 }, { key: "desc", label: "Uraian", type: "text" as const, width: 48 }, { key: "debit", label: "Debit (Rp)", type: "money" as const, width: 18 }, { key: "credit", label: "Kredit (Rp)", type: "money" as const, width: 18 }, { key: "balance", label: "Saldo (Rp)", type: "money" as const, width: 18 }],
    rows: [{ date: g.from, ref: "", desc: "Saldo awal periode", debit: null, credit: null, balance: g.opening }, ...g.rows.map((r) => ({ date: r.date, ref: r.sourceLabel, desc: r.description, debit: r.debit || null, credit: r.credit || null, balance: r.balance }))],
    totals: { date: "TOTAL", ref: null, desc: null, debit: g.totalDebit, credit: g.totalCredit, balance: g.closing },
  };
}

/** Teks kolom pembanding untuk periode yang datanya tidak ada (sebelum buku akrual dimulai). */
export const NOT_AVAILABLE = "tidak tersedia";

/**
 * Gabungkan laporan periode berjalan dengan pembanding menjadi tabel lima kolom (periode ini, pembanding, selisih, persen).
 * `prev = null` → pembanding tidak tersedia: setiap sel angka pembanding berisi "tidak tersedia", selisih & persen kosong.
 */
export function comparativeTable(cur: ReportTable, prev: ReportTable | null, prevLabel: string): ReportTable {
  // Rincian per akun (uraian memuat angka) tidak dapat dibandingkan baris demi baris.
  const strip = (rows: Row[]) => { const k = rows.findIndex((r) => r.item === "Rincian per akun"); return k < 0 ? rows : rows.slice(0, k); };
  const asBase = (rows: Row[]): BaseRow[] => rows.map((r) => ({ item: String(r.item), amount: (r.amount as number | null) ?? null, kind: r.kind as BaseRow["kind"] }));
  const merged = prev
    ? mergeComparative(asBase(strip(cur.rows)), asBase(strip(prev.rows)))
    : asBase(strip(cur.rows)).map((r) => ({ ...r, prev: null, change: null, changeBps: null }));
  return {
    ...cur,
    description: `${cur.description} Dibandingkan dengan ${prevLabel}.`,
    columns: [
      { key: "item", label: "Uraian", type: "text", width: 50 },
      { key: "amount", label: `Periode ini (Rp)`, type: "money", width: 18 },
      { key: "prev", label: `Pembanding (Rp)`, type: "money", width: 18 },
      { key: "change", label: "Selisih (Rp)", type: "money", width: 18 },
      { key: "pct", label: "Perubahan (%)", type: "number", width: 12 },
    ],
    rows: merged.map((r) => ({
      item: r.item, kind: r.kind, amount: r.amount,
      prev: prev ? r.prev : r.amount === null ? null : NOT_AVAILABLE,
      change: r.change, pct: r.changeBps === null ? null : r.changeBps / 100,
    })),
    compareLabel: prevLabel,
  };
}

export const periodText = (from: string, to: string) => `${formatDateLong(from)} – ${formatDateLong(to)}`;
