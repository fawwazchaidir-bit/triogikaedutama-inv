/** Perlengkapan test mesin akrual murni (WP-02): bagan akun, pembangun masukan, dan pembaca saldo. */
import type { CoaType, GlAccount } from "@/lib/accounting/ledger";
import { naturalBalance } from "@/lib/accounting/ledger";
import type { AccrualCreditNote, AccrualInput, AccrualInvoice, AccrualLine, AccrualPayment } from "@/lib/accounting/accrual/types";
import type { RecognitionPlan } from "@/lib/accounting/accrual/recognition";
import type { AccrualResult } from "@/lib/accounting/accrual/derive";

const mk = (code: string, name: string, type: CoaType): GlAccount => ({ id: `a-${code}`, code, name, type });
export const COA: GlAccount[] = [
  mk("1-1100", "Kas", "ASET"), mk("1-1200", "Bank", "ASET"), mk("1-1120", "Bank BNI", "ASET"), mk("1-1300", "Piutang usaha", "ASET"), mk("1-1310", "Pendapatan masih harus diterima", "ASET"),
  mk("1-1400", "PPh dipotong", "ASET"), mk("1-1410", "PPN masukan", "ASET"), mk("1-1450", "Penampung", "ASET"), mk("1-1500", "Beban dibayar di muka", "ASET"),
  mk("1-2100", "Peralatan", "ASET"),
  mk("2-1100", "Utang usaha", "KEWAJIBAN"), mk("2-1210", "Utang PPN", "KEWAJIBAN"), mk("2-1300", "Pendapatan diterima di muka", "KEWAJIBAN"),
  mk("2-1310", "Uang muka pelanggan", "KEWAJIBAN"), mk("2-1400", "Beban masih harus dibayar", "KEWAJIBAN"), mk("2-2100", "Utang bank", "KEWAJIBAN"),
  mk("3-1100", "Modal", "EKUITAS"), mk("3-2100", "Saldo laba", "EKUITAS"), mk("3-2200", "Laba tahun berjalan", "EKUITAS"),
  mk("4-1100", "Pendapatan jasa", "PENDAPATAN"), mk("4-1900", "Pengurang pendapatan", "PENDAPATAN"), mk("4-2100", "Pendapatan lain", "PENDAPATAN"),
  mk("5-1100", "Honor", "BEBAN"), mk("6-1300", "BPJS", "BEBAN"), mk("6-1600", "ATK", "BEBAN"),
];
export const id = (code: string) => `a-${code}`;
export const S = "2027-01-01";

export const program = (start: string, end: string, seq = 1, effectiveFrom = "2000-01-01"): RecognitionPlan =>
  ({ seq, recognition: "PROGRAM", programStart: start, programEnd: end, effectiveFrom });
export const atIssue = (seq = 1, effectiveFrom = "2000-01-01"): RecognitionPlan => ({ seq, recognition: "AT_ISSUE", programStart: null, programEnd: null, effectiveFrom });

export interface InvSpec {
  id: string; date: string; tax?: number; extra?: number; transport?: number; admin?: number; cancel?: string | null;
  lines: { net: number; plans?: RecognitionPlan[] }[];
}
export function invoice(s: InvSpec): AccrualInvoice {
  const nets = s.lines.reduce((a, l) => a + l.net, 0);
  const total = nets - (s.extra ?? 0) + (s.tax ?? 0) + (s.transport ?? 0) + (s.admin ?? 0);
  return {
    id: s.id, label: `INV-${s.id}`, invoiceDate: s.date, cancelDate: s.cancel ?? null, total, tax: s.tax ?? 0, extraDiscount: s.extra ?? 0,
    items: s.lines.map((l, i) => ({ id: `${s.id}-${i + 1}`, lineNo: i + 1, netAmount: l.net, plans: l.plans ?? [] })),
  };
}

let clock = 0;
const stamp = () => `2026-01-01T00:00:${String(clock++).padStart(6, "0")}Z`;
export function payment(invoiceId: string, date: string, amount: number, o: Partial<AccrualPayment> = {}): AccrualPayment {
  return { id: o.id ?? `p${clock}`, invoiceId, date, createdAt: stamp(), amount, withholding: 0, vat: 0, accountId: "bank", label: `invoice INV-${invoiceId}`, kind: amount < 0 ? "REVERSAL" : "PAYMENT", ...o };
}
export function creditNote(invoiceId: string, date: string, amount: number, vat = 0, idv?: string): AccrualCreditNote {
  const n = idv ?? `cn${clock}`;
  return { id: n, invoiceId, label: `NK-${n}`, date, createdAt: stamp(), amount, vat };
}

export function base(o: Partial<AccrualInput> = {}): AccrualInput {
  return {
    coa: COA,
    accounts: [{ id: "bank", name: "Bank", kind: "BANK", openingBalance: 10_000_000, openingDate: "2026-01-01", coaAccountId: id("1-1200") }],
    payments: [], entries: [], transfers: [], manual: [],
    startDate: S, invoices: [], creditNotes: [],
    accrualJournals: [], vendorBills: [], billPayments: [], prepaidSchedules: [],
    ...o,
  };
}

/** Saldo normal akun (aset/beban: debit − kredit; lainnya kredit − debit) sampai `d`. */
export function bal(lines: readonly AccrualLine[], code: string, d: string): number {
  const a = COA.find((x) => x.code === code)!;
  let dr = 0, cr = 0;
  for (const l of lines) if (l.accountId === a.id && l.date <= d) { dr += l.debit; cr += l.credit; }
  return naturalBalance(a.type, dr, cr);
}
/** Mutasi per akun (kode → debit − kredit) dari satu jurnal. */
export function journal(r: AccrualResult, source: string, sourceId: string): Record<string, number> {
  const out: Record<string, number> = {};
  for (const l of r.lines) {
    if (l.source !== source || l.sourceId !== sourceId) continue;
    const code = COA.find((a) => a.id === l.accountId)!.code;
    out[code] = (out[code] ?? 0) + l.debit - l.credit;
  }
  return out;
}
/** Akhir bulan dari Jan 2027 s.d. bulan `to` + tanggal tambahan (untuk pemeriksaan invarian). */
export function checkDates(extra: string[] = [], from = S, months = 8): string[] {
  const out = new Set(extra);
  const y0 = Number(from.slice(0, 4)), m0 = Number(from.slice(5, 7));
  for (let k = 0; k < months; k++) {
    const y = y0 + Math.floor((m0 - 1 + k) / 12), m = ((m0 - 1 + k) % 12) + 1;
    out.add(new Date(Date.UTC(y, m, 0)).toISOString().slice(0, 10));
  }
  out.add(from);
  return [...out].filter((d) => d >= from).sort();
}
