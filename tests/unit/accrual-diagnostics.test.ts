import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { deriveAccrual } from "@/lib/accounting/accrual/derive";
import { checkBalanced, checkCashAccounts, checkPrepaid } from "@/lib/accounting/accrual/invariants";
import { prepaidRemainingAt } from "@/lib/accounting/accrual/prepaid";
import type { AccrualBillPayment, AccrualDiagnosticCode, AccrualInput, AccrualJournal, AccrualPrepaidSchedule, AccrualVendorBill } from "@/lib/accounting/accrual/types";
import type { GlEntry } from "@/lib/accounting/ledger";
import { atIssue, bal, base, checkDates, creditNote, id, invoice, payment, S } from "../helpers/accrual";

/**
 * P0-2 (audit B-04): mesin TIDAK melempar atas data bisnis dalam mode `diagnose` (dipakai semua pemanggil produksi).
 * Setiap kode diagnostik terpicu dari masukan yang melanggar; buku tetap tersusun dan I-1 (kas) & I-2 (seimbang) tetap lulus.
 * Mode bawaan (ketat) tetap melempar dengan pesan lama — dibuktikan oleh test lama yang tidak diubah (accrual-round1-recording, accrual-prepaid, …).
 */
let n = 0;
const at = () => `2026-06-01T00:00:${String(n++).padStart(6, "0")}Z`;
const out = (eid: string, date: string, amount: number, counter: string, type: GlEntry["entryType"] = "ENTRY"): GlEntry =>
  ({ id: eid, date, createdAt: at(), direction: type === "ENTRY" ? "OUT" : "IN", amount, accountId: "bank", counterAccountId: id(counter), description: eid, entryType: type });
const bill = (o: Partial<AccrualVendorBill> & { id: string; billDate: string; lines: { accountId: string; amount: number }[] }): AccrualVendorBill =>
  ({ label: `TP-${o.id}`, createdAt: at(), isOpening: o.billDate < S, total: o.lines.reduce((s, l) => s + l.amount, 0) + (o.vat ?? 0), vat: 0, cancelDate: null, ...o });
const link = (billId: string, cashEntryId: string, amount: number, reversal: AccrualBillPayment["reversal"] = null): AccrualBillPayment =>
  ({ id: `l-${billId}-${cashEntryId}`, billId, cashEntryId, amount, reversal });
const sched = (e: GlEntry, versions: AccrualPrepaidSchedule["versions"]): AccrualPrepaidSchedule => ({ cashEntryId: e.id, label: `PB-${e.id}`, versions, reversal: null });
const aj = (o: Partial<AccrualJournal> & { id: string; date: string }): AccrualJournal => ({
  label: `JA-${o.id}`, kind: "OTHER", createdAt: at(), autoReverse: false, description: "uji",
  lines: [{ accountId: id("5-1100"), debit: 100, credit: 0 }, { accountId: id("2-1400"), debit: 0, credit: 100 }], reversal: null, ...o,
});

/** Susun dalam mode diagnostik: tidak melempar, I-1 & I-2 lulus, kode yang diharapkan muncul (ERROR). */
function diagnosed(input: AccrualInput, code: AccrualDiagnosticCode, extra: string[] = []) {
  let r!: ReturnType<typeof deriveAccrual>;
  expect(() => { r = deriveAccrual(input, { diagnose: true }); }).not.toThrow();
  const dates = checkDates(extra, S, 6);
  expect([...checkCashAccounts(input, r, dates), ...checkBalanced(input, r, dates)]).toEqual([]);
  const d = r.diagnostics.filter((x) => x.code === code);
  expect(d.length, JSON.stringify(r.diagnostics)).toBeGreaterThan(0);
  expect(d.every((x) => x.severity === "ERROR" && x.message.length > 0 && x.label.length > 0 && /^\d{4}-\d{2}-\d{2}$/.test(x.date))).toBe(true);
  // mode ketat (bawaan) tetap melempar dengan pesan diagnostik pertama
  expect(() => deriveAccrual(input)).toThrow(r.diagnostics.find((x) => x.severity === "ERROR")!.message);
  return { r, d };
}

describe("setiap kode diagnostik terpicu; buku tetap tersusun", () => {
  const inv = invoice({ id: "i1", date: "2027-01-05", lines: [{ net: 1_000_000, plans: [atIssue()] }] });

  it("INVOICE_INVALID: invoice tanpa baris → R1 dilewati, pembayarannya tetap di kas", () => {
    const bad = { ...inv, id: "i0", label: "INV-i0", items: [] };
    const { r } = diagnosed(base({ invoices: [bad], payments: [payment("i0", "2027-01-20", 300_000)] }), "INVOICE_INVALID", ["2027-01-20"]);
    expect(r.lines.some((l) => l.source === "INVOICE_ISSUE" && l.sourceId === "i0")).toBe(false);
    expect(bal(r.lines, "1-1200", "2027-01-31")).toBe(10_000_000 + 300_000);
  });
  it("INVOICE_INVALID: pajak melebihi total (DPP negatif) dan diskon tambahan di luar rentang", () => {
    diagnosed(base({ invoices: [{ ...inv, tax: inv.total + 1 }] }), "INVOICE_INVALID");
    diagnosed(base({ invoices: [{ ...inv, extraDiscount: inv.total + 1 }] }), "INVOICE_INVALID");
  });
  it("PAYMENT_ORPHAN: pembayaran atas invoice yang tidak terbit → sisi kas tetap, lawan 1-1300", () => {
    const { r } = diagnosed(base({ payments: [payment("??", "2027-02-02", 250_000)] }), "PAYMENT_ORPHAN", ["2027-02-02"]);
    expect(bal(r.lines, "1-1300", "2027-02-28")).toBe(-250_000);
  });
  it("CREDIT_NOTE_INVALID: nota kredit sebelum S / sebelum invoice / nilai tidak sah / setelah batal → dilewati", () => {
    for (const cn of [creditNote("i1", "2026-12-31", 10), creditNote("i1", "2027-01-04", 10), creditNote("i1", "2027-02-02", 10, 11), creditNote("??", "2027-02-02", 10)]) {
      const { r } = diagnosed(base({ invoices: [inv], creditNotes: [cn] }), "CREDIT_NOTE_INVALID");
      expect(r.lines.some((l) => l.source === "CREDIT_NOTE")).toBe(false);
    }
    const cancelled = { ...inv, cancelDate: "2027-03-01" };
    diagnosed(base({ invoices: [cancelled], creditNotes: [creditNote("i1", "2027-03-02", 10)] }), "CREDIT_NOTE_INVALID");
    diagnosed(base({ invoices: [cancelled], creditNotes: [{ ...creditNote("i1", "2027-02-02", 10), cancelDate: "2027-02-01" }] }), "CREDIT_NOTE_INVALID");
  });
  it("ACCRUAL_JOURNAL_INVALID: sebelum S, pembuka bukan pada S, baris tidak sah, pembalikan mendahului → dilewati beserta pembaliknya", () => {
    for (const j of [
      aj({ id: "a1", date: "2026-12-31" }), aj({ id: "a2", kind: "OPENING", date: "2027-01-02" }),
      aj({ id: "a3", date: "2027-01-05", lines: [{ accountId: id("5-1100"), debit: 5, credit: 5 }, { accountId: id("2-1400"), debit: 0, credit: 0 }] }),
      aj({ id: "a4", date: "2027-01-05", reversal: { id: "a4r", label: "JA-a4r", date: "2027-01-04", createdAt: at(), reason: "koreksi" } }),
      aj({ id: "a5", date: "2027-01-05", autoReverse: true, reversal: { id: "a5r", label: "JA-a5r", date: "2027-02-01", createdAt: at(), reason: "koreksi" } }),
    ]) {
      const { r } = diagnosed(base({ accrualJournals: [j] }), "ACCRUAL_JOURNAL_INVALID");
      expect(r.lines.some((l) => l.source === "ACCRUAL_JOURNAL" || l.sourceId.includes(j.id))).toBe(false);
    }
  });
  it("BILL_INVALID & BILL_LINK_INVALID: tagihan Σ baris ≠ total dilewati; tautannya dilewati (entri tetap beban)", () => {
    const b = { ...bill({ id: "b1", billDate: "2027-01-10", lines: [{ accountId: id("5-1100"), amount: 1_000 }] }), total: 999 };
    const e = out("e1", "2027-01-15", 1_000, "5-1100");
    const { r } = diagnosed(base({ vendorBills: [b], entries: [e], billPayments: [link("b1", "e1", 999)] }), "BILL_INVALID");
    expect(r.diagnostics.map((d) => d.code)).toContain("BILL_LINK_INVALID");
    expect(bal(r.lines, "2-1100", "2027-01-31")).toBe(0);
    expect(bal(r.lines, "5-1100", "2027-01-31")).toBe(1_000);
  });
  it("ENTRY_OVERLINKED: Σ tautan entri > nominal entri → dibatasi menurut urutan", () => {
    const b1 = bill({ id: "b1", billDate: "2027-01-10", lines: [{ accountId: id("5-1100"), amount: 800 }] });
    const b2 = bill({ id: "b2", billDate: "2027-01-10", lines: [{ accountId: id("5-1100"), amount: 800 }] });
    const e = out("e1", "2027-01-15", 1_000, "5-1100");
    const { r } = diagnosed(base({ vendorBills: [b1, b2], entries: [e], billPayments: [link("b1", "e1", 800), link("b2", "e1", 800)] }), "ENTRY_OVERLINKED");
    expect(bal(r.lines, "2-1100", "2027-01-31")).toBe(1_600 - 1_000);
    expect(bal(r.lines, "5-1100", "2027-01-31")).toBe(1_600); // beban tagihan; entri seluruhnya mengurangi utang
  });
  it("BILL_OVERPAID_ON_DATE: Σ tautan berlaku > total → 2-1100 tidak < 0, kelebihan tetap beban", () => {
    const b = bill({ id: "b1", billDate: "2027-01-10", lines: [{ accountId: id("5-1100"), amount: 1_000 }] });
    const e1 = out("e1", "2027-01-15", 800, "5-1100"), e2 = out("e2", "2027-02-15", 800, "5-1100");
    const { r, d } = diagnosed(base({ vendorBills: [b], entries: [e1, e2], billPayments: [link("b1", "e1", 800), link("b1", "e2", 800)] }), "BILL_OVERPAID_ON_DATE", ["2027-02-15"]);
    expect(d[0]!.date).toBe("2027-02-15");
    for (const t of ["2027-01-31", "2027-02-15", "2027-02-28", "2027-06-30"]) expect(bal(r.lines, "2-1100", t)).toBeGreaterThanOrEqual(0);
    expect(bal(r.lines, "2-1100", "2027-02-28")).toBe(0);
    expect(bal(r.lines, "5-1100", "2027-02-28")).toBe(1_000 + 600); // kelebihan 600 tetap beban
  });
  it("BILL_CANCELLED_WITH_PAYMENTS: pembatalan diabaikan, tagihan tetap terbuka", () => {
    const b = bill({ id: "b1", billDate: "2027-01-10", cancelDate: "2027-02-01", lines: [{ accountId: id("5-1100"), amount: 1_000 }] });
    const e = out("e1", "2027-01-15", 400, "5-1100");
    const { r } = diagnosed(base({ vendorBills: [b], entries: [e], billPayments: [link("b1", "e1", 400)] }), "BILL_CANCELLED_WITH_PAYMENTS", ["2027-02-01"]);
    expect(bal(r.lines, "2-1100", "2027-02-28")).toBe(600);
    expect(r.lines.some((l) => l.sourceId === "b1:batal")).toBe(false);
  });
  it("PREPAID_INVALID & PREPAID_AND_BILL_LINKED: jadwal dilewati (entri tetap beban / tautan tagihan berlaku)", () => {
    const e = out("e1", "2027-01-10", 1_000_000, "6-1600");
    diagnosed(base({ entries: [e], prepaidSchedules: [{ cashEntryId: "zz", label: "PB-zz", versions: [], reversal: null }] }), "PREPAID_INVALID");
    const { r } = diagnosed(base({ entries: [e], prepaidSchedules: [sched(e, [{ seq: 1, coverageStart: "2027-01-10", coverageEnd: "2027-06-30", amount: 2_000_000, effectiveFrom: "2027-01-10" }])] }), "PREPAID_INVALID");
    expect(bal(r.lines, "1-1500", "2027-01-31")).toBe(0);
    const b = bill({ id: "b1", billDate: "2027-01-05", lines: [{ accountId: id("6-1600"), amount: 1_000_000 }] });
    const r2 = diagnosed(base({ entries: [e], vendorBills: [b], billPayments: [link("b1", "e1", 1_000_000)], prepaidSchedules: [sched(e, [{ seq: 1, coverageStart: "2027-01-10", coverageEnd: "2027-06-30", amount: 1_000_000, effectiveFrom: "2027-01-10" }])] }), "PREPAID_AND_BILL_LINKED").r;
    expect(bal(r2.lines, "1-1500", "2027-03-31")).toBe(0);
    expect(bal(r2.lines, "2-1100", "2027-01-31")).toBe(0);
  });
  it("PREPAID_BELOW_AMORTIZED: sisa dibatasi 0, sisa yang ada dibebankan pada tanggal perubahan; I-6 jadwal tetap konsisten", () => {
    const e = out("e1", "2027-01-10", 1_000_000, "6-1600");
    const versions = [
      { seq: 1, coverageStart: "2027-01-10", coverageEnd: "2027-06-30", amount: 1_000_000, effectiveFrom: "2027-01-10" },
      { seq: 2, coverageStart: "2027-01-10", coverageEnd: "2027-06-30", amount: 10, effectiveFrom: "2027-05-01" },
    ];
    const input = base({ entries: [e], prepaidSchedules: [sched(e, versions)] });
    const { r, d } = diagnosed(input, "PREPAID_BELOW_AMORTIZED", ["2027-05-01"]);
    expect(d[0]).toMatchObject({ date: "2027-05-01", sourceId: "e1", source: "PREPAID_AMORTIZATION" });
    const before = bal(r.lines, "1-1500", "2027-04-30");
    expect(before).toBeGreaterThan(0);
    expect(bal(r.lines, "1-1500", "2027-05-01")).toBe(0);
    expect(bal(r.lines, "6-1600", "2027-05-01") - bal(r.lines, "6-1600", "2027-04-30")).toBe(before);
    for (const t of checkDates([], S, 8)) expect(bal(r.lines, "1-1500", t)).toBeGreaterThanOrEqual(0);
    expect(prepaidRemainingAt(r.prepaid[0]!, "2027-06-30")).toBe(0);
    expect(checkPrepaid(input, r, checkDates(["2027-05-01"], S, 8))).toEqual([]);
  });
  it("PLAN_MISSING tetap WARNING (bukan ERROR) dalam bentuk umum", () => {
    const r = deriveAccrual(base({ invoices: [invoice({ id: "i9", date: "2027-01-05", lines: [{ net: 100 }] })] }), { diagnose: true });
    expect(r.diagnostics).toEqual([expect.objectContaining({ code: "PLAN_MISSING", severity: "WARNING", source: "INVOICE_ISSUE", sourceId: "i9", date: "2027-01-05", invoiceId: "i9", lineNo: 1 })]);
  });
});

describe("struktural: pemanggil produksi memakai mode diagnostik", () => {
  const files = (dir: string): string[] => readdirSync(dir).flatMap((f) => {
    const p = join(dir, f);
    return statSync(p).isDirectory() ? files(p) : /\.tsx?$/.test(f) ? [p] : [];
  });
  it("setiap deriveAccrual(…) dan planPrepaid(…) di src/ (di luar mesin) mengirim diagnose/issue", () => {
    const offenders: string[] = [];
    for (const f of files("src")) {
      if (f.includes(join("lib", "accounting", "accrual"))) {
        // di dalam mesin: hanya schedule.ts yang memanggil deriveAccrual sebagai konsumen
        if (!f.endsWith("schedule.ts")) continue;
      }
      const src = readFileSync(f, "utf8");
      for (const m of src.matchAll(/deriveAccrual\(([^;]*?)\);/gs)) if (!/diagnose: true/.test(m[1]!)) offenders.push(`${f}: deriveAccrual`);
      for (const m of src.matchAll(/planPrepaid\(\{([^;]*?)\}\)/gs)) if (!/issue:/.test(m[1]!)) offenders.push(`${f}: planPrepaid`);
    }
    expect(offenders).toEqual([]);
  });
});

describe("mode ketat mempertahankan urutan pesan lama (review P0)", () => {
  it("jadwal tertaut tagihan + jadwal lain tidak sah → pesan jadwal tidak sah lebih dulu (seperti sebelum P0-2)", () => {
    const e1 = out("e1", "2027-01-10", 1_000_000, "6-1600"), e2 = out("e2", "2027-01-11", 1_000, "6-1600");
    const b = bill({ id: "b1", billDate: "2027-01-05", lines: [{ accountId: id("6-1600"), amount: 1_000_000 }] });
    const v1 = { seq: 1, coverageStart: "2027-01-10", coverageEnd: "2027-06-30", amount: 1_000_000, effectiveFrom: "2027-01-10" };
    const input = base({ entries: [e1, e2], vendorBills: [b], billPayments: [link("b1", "e1", 1_000_000)],
      prepaidSchedules: [sched(e1, [v1]), sched(e2, [{ ...v1, amount: 2_000, effectiveFrom: "2027-01-11" }])] });
    expect(() => deriveAccrual(input)).toThrow("Jadwal prabayar PB-e2: nominal jadwal tidak valid");
    const r = deriveAccrual(input, { diagnose: true });
    expect(r.diagnostics.map((d) => d.code).sort()).toEqual(["PREPAID_AND_BILL_LINKED", "PREPAID_INVALID"]);
  });
});
