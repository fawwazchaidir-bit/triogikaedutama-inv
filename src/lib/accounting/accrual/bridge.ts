/**
 * BUKU AKRUAL — Rekonsiliasi Laba Kas ↔ Akrual (invarian I-7, fungsi MURNI). Lihat docs/RENCANA-AKRUAL.md §6.
 *
 * Dalam buku yang seimbang, laba periode = Σ (debit − kredit) mutasi akun NERACA pada periode itu. Maka untuk rentang yang sama (≥ S):
 *
 *   laba akrual − laba kas = Σ per akun neraca [ mutasi akrual − mutasi kas ]        (mutasi = debit − kredit, tanpa jurnal saldo awal akrual R0)
 *
 * Akun kas/bank identik di kedua buku (I-1), sehingga selisihnya hanya boleh berasal dari akun yang memang dikelola buku akrual:
 *   Δ1-1300 + Δ1-1310 + Δ1-1500 − Δ2-1300 − Δ2-1310 − Δ2-1100 − Δ2-1400 ± selisih pengakuan PPN/PPh (2-1210, 1-1400, 1-1410) ± koreksi R3c (3-2100)
 *   ± koreksi periode lalu (R10a, K-9: kaki laba rugi pembalik jurnal pra-S yang di buku akrual dialihkan ke 3-2100; dihitung dari buku kas).
 * Laba kedua buku dihitung TERPISAH lewat `glIncome`; "selisih tidak terjelaskan" = (laba akrual − laba kas) − Σ pos yang dijelaskan, dan harus 0.
 * Akun neraca lain yang mutasinya berbeda antara kedua buku dilaporkan satu per satu (seharusnya tidak pernah ada).
 *
 * B-07 (P1): ember 3-2100 dan ember pajak juga dirinci PER SUMBER baris (tanpa aturan baru — hanya `source`/`sourceId`), agar salah posting tidak
 * tersembunyi di dalam satu angka: 3-2100 = R3c pembayaran sebelum saldo awal akun kas + R3c pembalikan salah catat + pembatalan tagihan pemasok
 * pembuka + sisa koreksi periode lalu (harus 0) + sumber lain (harus 0). Pemeriksa invariannya: `checkProfitBridge` (invariants.ts).
 */
import { CODE_OPENING_EQUITY, glIncome, type GlAccount, type GlLine } from "../ledger";
import { CODE_PPH_CREDIT, CODE_VAT_OUT } from "../tax";
import { CODE_ACCRUED_EXPENSE, CODE_ACCRUED_REVENUE, CODE_CUSTOMER_ADVANCE, CODE_DEFERRED_REVENUE, CODE_PAYABLE, CODE_PREPAID_EXPENSE, CODE_RECEIVABLE, CODE_VAT_IN } from "./accounts";
import { asGlLines, type AccrualLine } from "./types";

/** PPN masukan (dipakai tagihan pemasok, WP-07). */
export { CODE_VAT_IN }; // kompatibilitas (P2 C-07: sumbernya accounts.ts)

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
  /** B-07: rincian baris "r3c" (3-2100) per sumber; Σ amount = amount baris r3c. */
  equityBySource: BridgeSourceRow[];
  /** B-07: rincian baris "tax" (2-1210, 1-1400, 1-1410) per sumber (akrual − kas, baris bernilai 0 tidak ditampilkan); Σ amount = amount baris tax. */
  taxBySource: BridgeSourceRow[];
}

/** Satu sumber dalam rincian ember (kontribusi terhadap laba akrual − laba kas). */
export interface BridgeSourceRow { key: string; label: string; amount: number; lines: number }

export const EQUITY_SOURCE_LABEL: Record<string, string> = {
  "r3c-before-opening": "Pembayaran sebelum saldo awal akun kas/bank (R3c)",
  "r3c-recording-error": "Pembalikan salah catat atas pembayaran sebelum pembukuan (R3c)",
  "opening-bill-cancel": "Pembatalan tagihan pemasok pembuka",
  "prior-period-residual": "Sisa pembalik jurnal sebelum tanggal mulai setelah baris koreksi periode lalu (harus 0)",
  other: "Sumber lain (harus 0)",
};
const TAX_SOURCE_LABEL: Record<string, string> = {
  INVOICE_ISSUE: "invoice terbit", CREDIT_NOTE: "nota kredit", INVOICE_CANCEL: "pembatalan invoice", INVOICE_PAYMENT: "pembayaran invoice",
  BILL: "tagihan pemasok", CASH_ENTRY: "entri kas", MANUAL: "jurnal manual", TRANSFER: "transfer", OPENING_CASH: "saldo awal akun kas", ACCRUAL_JOURNAL: "jurnal akrual",
  PREPAID_AMORTIZATION: "amortisasi prabayar", REVENUE_RECOGNITION: "pengakuan pendapatan",
};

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
  /** R10a (K-9): jurnal manual pembalik atas jurnal < S (`AccrualInput.preStartReversalIds`). */
  preStartReversalIds?: readonly string[];
  /** B-07 (opsional): baris pembayaran — hanya untuk memisahkan R3c "sebelum saldo awal akun" dari "pembalikan salah catat" (`excluded`). */
  payments?: readonly { id: string; excluded?: boolean }[];
}

export const PRIOR_PERIOD_LABEL = "Koreksi periode lalu (pembalik jurnal sebelum tanggal mulai buku akrual)";

export function profitBridge({ coa, cashLines, accrualLines, from, to, preStartReversalIds = [], payments }: BridgeArgs): ProfitBridge {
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
  // R10a (K-9): kaki laba rugi pembalik jurnal pra-S ada di laba KAS tetapi di buku akrual dialihkan ke 3-2100. Kontribusinya terhadap
  // (laba akrual − laba kas) dihitung dari kaki laba rugi jurnal itu di BUKU KAS (bukan dari ember 3-2100), lalu dikeluarkan dari baris R3c.
  const reversals = new Set(preStartReversalIds);
  const plIds = new Set(coa.filter((a) => a.type === "PENDAPATAN" || a.type === "BEBAN").map((a) => a.id));
  // Kaki 1-1300/2-1100 yang dialihkan juga dikembalikan dari baris piutang/utang ke ember yang sama, agar baris itu hanya memuat mutasi sub-buku.
  let priorPeriod = 0, movedOut = 0;
  if (reversals.size) {
    const row = (key: string) => rows.find((r) => r.key === key)!;
    const recId = byCode.get(CODE_RECEIVABLE), payId = byCode.get(CODE_PAYABLE);
    let moved = 0;
    for (const l of cashLines) {
      if (!inRange(l.date) || l.source !== "MANUAL" || !reversals.has(l.sourceId)) continue;
      const v = l.debit - l.credit;
      if (plIds.has(l.accountId)) priorPeriod += v;
      else if (l.accountId === recId) { row("receivable").amount += v; moved += v; }
      else if (l.accountId === payId) { row("payable").amount += v; moved += v; }
    }
    const r3c = row("r3c");
    r3c.amount -= priorPeriod + moved;
    movedOut = priorPeriod + moved;
    rows.splice(rows.indexOf(r3c), 0, { key: "prior-period", label: PRIOR_PERIOD_LABEL, codes: [CODE_OPENING_EQUITY], amount: priorPeriod });
  }
  const otherAccounts = [...delta.entries()]
    .filter(([id, v]) => v !== 0 && !used.has(id))
    .map(([id, amount]) => ({ code: bsType.get(id)!.code, name: bsType.get(id)!.name, amount }))
    .sort((a, b) => a.code.localeCompare(b.code));
  // B-07: rincian ember 3-2100 & pajak per sumber (akrual − kas; baris yang identik di kedua buku saling meniadakan).
  const equityId = byCode.get(CODE_OPENING_EQUITY);
  const taxIds = new Map([CODE_VAT_OUT, CODE_PPH_CREDIT, CODE_VAT_IN].map((c) => [byCode.get(c), c] as const).filter(([id]) => id) as [string, string][]);
  const excluded = new Set((payments ?? []).filter((p) => p.excluded).map((p) => p.id));
  const eq = new Map<string, { amount: number; lines: number }>(), tax = new Map<string, { amount: number; lines: number; label: string }>();
  const bump = <T extends { amount: number; lines: number }>(m: Map<string, T>, k: string, v: number, init: () => T) => { const x = m.get(k) ?? m.set(k, init()).get(k)!; x.amount += v; x.lines++; };
  const equityKey = (source: string, sourceId: string, side: "accrual" | "cash") =>
    side === "accrual" && source === "INVOICE_PAYMENT" ? (excluded.has(sourceId) ? "r3c-recording-error" : "r3c-before-opening")
      : side === "accrual" && source === "BILL" && sourceId.endsWith(":batal") ? "opening-bill-cancel"
        : reversals.has(sourceId) && source === "MANUAL" ? "prior-period-residual" : "other";
  for (const [side, ls] of [["accrual", accrualLines], ["cash", cashLines]] as const) {
    const sign = side === "accrual" ? 1 : -1;
    for (const l of ls as readonly { date: string; accountId: string; debit: number; credit: number; source: string; sourceId: string }[]) {
      if (!inRange(l.date) || l.source === "ACCRUAL_OPENING") continue;
      const v = sign * (l.debit - l.credit);
      if (l.accountId === equityId) bump(eq, equityKey(l.source, l.sourceId, side), v, () => ({ amount: 0, lines: 0 }));
      const code = taxIds.get(l.accountId);
      if (code) bump(tax, `${l.source}:${code}`, v, () => ({ amount: 0, lines: 0, label: `${code} — ${TAX_SOURCE_LABEL[l.source] ?? l.source}` }));
    }
  }
  // Kaki pembalik pra-S yang sudah dipindah ke baris "koreksi periode lalu" (dan piutang/utang) dikeluarkan dari ember 3-2100 → sisanya harus 0.
  if (movedOut) { const x = eq.get("prior-period-residual") ?? eq.set("prior-period-residual", { amount: 0, lines: 0 }).get("prior-period-residual")!; x.amount -= movedOut; }
  const equityBySource: BridgeSourceRow[] = Object.keys(EQUITY_SOURCE_LABEL).filter((k) => eq.has(k)).map((k) => ({ key: k, label: EQUITY_SOURCE_LABEL[k]!, amount: eq.get(k)!.amount, lines: eq.get(k)!.lines }));
  // Per sumber, akrual − kas digabung: baris yang identik di kedua buku (mis. setoran PPN lewat entri kas) saling meniadakan; hanya selisih yang tampil.
  const taxBySource: BridgeSourceRow[] = [...tax.entries()].filter(([, x]) => x.amount !== 0).sort(([a], [b]) => a.localeCompare(b)).map(([k, x]) => ({ key: k, label: x.label, amount: x.amount, lines: x.lines }));

  const accrualProfit = glIncome(asGlLines(accrualLines), coa, from, to).netProfit;
  const cashProfit = glIncome([...cashLines], coa, from, to).netProfit;
  const explained = rows.reduce((s, r) => s + r.amount, 0);
  const difference = accrualProfit - cashProfit;
  return { from, to, accrualProfit, cashProfit, difference, rows, explained, unexplained: difference - explained, otherAccounts, equityBySource, taxBySource };
}
