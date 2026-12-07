/**
 * BUKU AKRUAL — Rekonsiliasi Laba Kas ↔ Akrual (invarian I-7, fungsi MURNI). Lihat docs/RENCANA-AKRUAL.md §6.
 *
 * Dalam buku yang seimbang, laba periode = Σ (debit − kredit) mutasi akun NERACA pada periode itu. Maka untuk rentang yang sama (≥ S):
 *
 *   laba akrual − laba kas = Σ per akun neraca [ mutasi akrual − mutasi kas ]        (mutasi = debit − kredit, tanpa jurnal saldo awal akrual R0)
 *
 * Akun kas/bank identik di kedua buku (I-1), sehingga selisihnya hanya boleh berasal dari akun yang memang dikelola buku akrual:
 *   Δ1-1300 + Δ1-1310 + Δ1-1500 − Δ2-1300 − Δ2-1310 − Δ2-1100 − Δ2-1400 ± selisih pengakuan PPN/PPh (2-1210, 1-1400, 1-1410) ± koreksi R3c (3-2100).
 * Laba kedua buku dihitung TERPISAH lewat `glIncome`; "selisih tidak terjelaskan" = (laba akrual − laba kas) − Σ pos yang dijelaskan, dan harus 0.
 * Akun neraca lain yang mutasinya berbeda antara kedua buku dilaporkan satu per satu (seharusnya tidak pernah ada).
 */
import { glIncome, type GlAccount, type GlLine } from "../ledger";
import { CODE_PPH_CREDIT, CODE_VAT_OUT } from "../tax";
import {
  CODE_ACCRUED_EXPENSE, CODE_ACCRUED_REVENUE, CODE_CUSTOMER_ADVANCE, CODE_DEFERRED_REVENUE, CODE_PREPAID_EXPENSE,
} from "./accounts";
import { CODE_PAYABLE, CODE_RECEIVABLE } from "./opening";
import { asGlLines, type AccrualLine } from "./types";

/** PPN masukan (dipakai tagihan pemasok, WP-07). */
export const CODE_VAT_IN = "1-1410";
const CODE_OPENING_EQUITY = "3-2100";

export interface BridgeRow {
  key: string;
  label: string;
  codes: string[];
  /** Kontribusi terhadap (laba akrual − laba kas). */
  amount: number;
}

export interface ProfitBridge {
  from: string;
  to: string;
  accrualProfit: number;
  cashProfit: number;
  /** laba akrual − laba kas */
  difference: number;
  rows: BridgeRow[];
  explained: number;
  /** Harus 0. */
  unexplained: number;
  /** Akun neraca di luar daftar yang mutasinya berbeda antara kedua buku (harus kosong). */
  otherAccounts: { code: string; name: string; amount: number }[];
}

const GROUPS: { key: string; label: string; codes: string[] }[] = [
  { key: "receivable", label: "Kenaikan (penurunan) piutang usaha", codes: [CODE_RECEIVABLE] },
  { key: "accrued-revenue", label: "Kenaikan (penurunan) pendapatan masih harus diterima", codes: [CODE_ACCRUED_REVENUE] },
  { key: "prepaid", label: "Kenaikan (penurunan) beban dibayar di muka", codes: [CODE_PREPAID_EXPENSE] },
  { key: "deferred", label: "Penurunan (kenaikan) pendapatan diterima di muka", codes: [CODE_DEFERRED_REVENUE] },
  { key: "advance", label: "Penurunan (kenaikan) uang muka pelanggan", codes: [CODE_CUSTOMER_ADVANCE] },
  { key: "payable", label: "Penurunan (kenaikan) utang usaha", codes: [CODE_PAYABLE] },
  { key: "accrued-expense", label: "Penurunan (kenaikan) beban masih harus dibayar", codes: [CODE_ACCRUED_EXPENSE] },
  { key: "tax", label: "Selisih pengakuan PPN/PPh (saat faktur vs saat kas diterima)", codes: [CODE_VAT_OUT, CODE_PPH_CREDIT, CODE_VAT_IN] },
  { key: "r3c", label: "Koreksi saldo awal atas pembayaran pra-saldo-awal / pembalikan salah catat (R3c)", codes: [CODE_OPENING_EQUITY] },
];

export interface BridgeArgs {
  coa: GlAccount[];
  cashLines: readonly GlLine[];
  accrualLines: readonly AccrualLine[];
  from: string;
  to: string;
}

export function profitBridge({ coa, cashLines, accrualLines, from, to }: BridgeArgs): ProfitBridge {
  const inRange = (d: string) => d >= from && d <= to;
  const bsType = new Map(coa.filter((a) => a.type !== "PENDAPATAN" && a.type !== "BEBAN").map((a) => [a.id, a]));
  const delta = new Map<string, number>(); // akun neraca: mutasi akrual − mutasi kas (debit − kredit)
  for (const l of accrualLines) {
    if (!inRange(l.date) || l.source === "ACCRUAL_OPENING" || !bsType.has(l.accountId)) continue;
    delta.set(l.accountId, (delta.get(l.accountId) ?? 0) + l.debit - l.credit);
  }
  for (const l of cashLines) {
    if (!inRange(l.date) || !bsType.has(l.accountId)) continue;
    delta.set(l.accountId, (delta.get(l.accountId) ?? 0) - (l.debit - l.credit));
  }
  const byCode = new Map(coa.map((a) => [a.code, a.id]));
  const used = new Set<string>();
  const rows: BridgeRow[] = GROUPS.map((g) => {
    let amount = 0;
    for (const c of g.codes) { const id = byCode.get(c); if (id) { used.add(id); amount += delta.get(id) ?? 0; } }
    return { key: g.key, label: g.label, codes: g.codes, amount };
  });
  const otherAccounts = [...delta.entries()]
    .filter(([id, v]) => v !== 0 && !used.has(id))
    .map(([id, amount]) => ({ code: bsType.get(id)!.code, name: bsType.get(id)!.name, amount }))
    .sort((a, b) => a.code.localeCompare(b.code));
  const accrualProfit = glIncome(asGlLines(accrualLines), coa, from, to).netProfit;
  const cashProfit = glIncome([...cashLines], coa, from, to).netProfit;
  const explained = rows.reduce((s, r) => s + r.amount, 0);
  const difference = accrualProfit - cashProfit;
  return { from, to, accrualProfit, cashProfit, difference, rows, explained, unexplained: difference - explained, otherAccounts };
}
