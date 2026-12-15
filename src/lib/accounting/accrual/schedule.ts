/**
 * BUKU AKRUAL WP-03 — jadwal pengakuan pendapatan SATU invoice untuk panel "Jadwal pengakuan pendapatan" di detail invoice (fungsi MURNI).
 * Angkanya diambil dari mesin yang SAMA dengan buku akrual (`deriveAccrual`, WP-02) atas invoice itu saja, sehingga layar tidak pernah berbeda
 * dengan jurnal R1/R2/R5: pembayaran tidak memengaruhi pengakuan pendapatan, jadi tidak perlu dimuat.
 */
import type { CoaType, GlAccount } from "../ledger";
import { CODE_OPENING_EQUITY, CODE_REVENUE, CODE_UNALLOCATED } from "../ledger";
import { CODE_PPH_CREDIT, CODE_VAT_OUT } from "../tax";
import { CODE_CUSTOMER_ADVANCE, CODE_DEFERRED_REVENUE, CODE_REVENUE_CONTRA } from "./accounts";
import { deriveAccrual } from "./derive";
import { CODE_PAYABLE, CODE_RECEIVABLE } from "./opening";
import type { AccrualCreditNote, AccrualDiagnostic, AccrualInvoice, ItemMovementKind } from "./types";

const ACCOUNTS: [string, CoaType][] = [
  [CODE_RECEIVABLE, "ASET"], [CODE_PPH_CREDIT, "ASET"], [CODE_UNALLOCATED, "ASET"],
  [CODE_PAYABLE, "KEWAJIBAN"], [CODE_VAT_OUT, "KEWAJIBAN"], [CODE_DEFERRED_REVENUE, "KEWAJIBAN"], [CODE_CUSTOMER_ADVANCE, "KEWAJIBAN"],
  [CODE_OPENING_EQUITY, "EKUITAS"], [CODE_REVENUE, "PENDAPATAN"], [CODE_REVENUE_CONTRA, "PENDAPATAN"],
];
const COA: GlAccount[] = ACCOUNTS.map(([code, type]) => ({ id: code, code, name: code, type }));

export interface ScheduleEntry {
  date: string;
  kind: ItemMovementKind;
  amount: number;
  /** Bertanggal ≤ `asOf` (sudah terjadi). */
  done: boolean;
}

export interface LineSchedule {
  itemId: string;
  lineNo: number;
  /** Porsi DPP baris (termasuk bagian transport/administrasi, setelah diskon tambahan). */
  dpp: number;
  /** Pendapatan yang sudah diakui s.d. `asOf` (catch-up saat terbit + segmen yang sudah lewat). */
  recognized: number;
  /** Sisa pendapatan diterima di muka per `asOf`. */
  deferred: number;
  /** Nilai yang keluar dari jadwal karena nota kredit/pembatalan s.d. `asOf`. */
  reduced: number;
  /** Pengakuan (catch-up saat terbit + segmen) beserta pengurang, urut tanggal. */
  entries: ScheduleEntry[];
}

export interface InvoiceSchedule {
  lines: LineSchedule[];
  diagnostics: AccrualDiagnostic[];
  totals: { dpp: number; recognized: number; deferred: number; reduced: number };
}

export function invoiceSchedule(inv: AccrualInvoice, startDate: string, asOf: string, creditNotes: AccrualCreditNote[] = []): InvoiceSchedule {
  const r = deriveAccrual({
    coa: COA, accounts: [], payments: [], entries: [], transfers: [], manual: [],
    startDate, invoices: [inv], creditNotes: creditNotes.filter((n) => n.invoiceId === inv.id), accrualJournals: [], vendorBills: [], billPayments: [], prepaidSchedules: [],
  }, { diagnose: true });
  const lines = r.items.map((t): LineSchedule => {
    const entries = t.movements.filter((m) => m.kind !== "ISSUE_DEFERRED").map((m) => ({ ...m, done: m.date <= asOf }));
    const sum = (kinds: ItemMovementKind[]) => entries.filter((e) => e.done && kinds.includes(e.kind)).reduce((s, e) => s + e.amount, 0);
    const recognized = sum(["ISSUE_RECOGNIZED", "RECOGNIZE"]);
    const reduced = sum(["CREDIT_NOTE", "CANCEL"]) - sum(["CREDIT_NOTE_CANCEL"]);
    return { itemId: t.itemId, lineNo: t.lineNo, dpp: t.dpp, recognized, reduced, deferred: t.dpp - recognized - reduced, entries };
  });
  const total = (k: "dpp" | "recognized" | "deferred" | "reduced") => lines.reduce((s, l) => s + l[k], 0);
  return { lines, diagnostics: r.diagnostics, totals: { dpp: total("dpp"), recognized: total("recognized"), deferred: total("deferred"), reduced: total("reduced") } };
}
