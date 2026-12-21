import { describe, expect, it } from "vitest";
import type { GlEntry, GlLine } from "@/lib/accounting/ledger";
import { adjustmentPostings, invalidAccrualJournal } from "@/lib/accounting/accrual/adjustments";
import { profitBridge } from "@/lib/accounting/accrual/bridge";
import { buildAccrualOpening, type OpeningArgs } from "@/lib/accounting/accrual/opening";
import { invalidPrepaidSchedule, planPrepaid } from "@/lib/accounting/accrual/prepaid";
import { programPeriodErrors } from "@/lib/accounting/accrual/program-period";
import { planTimeline, type RecognitionPlan } from "@/lib/accounting/accrual/recognition";
import {
  describeDiagnostic, type AccrualDiagnostic, type AccrualJournal, type AccrualLine, type AccrualPrepaidSchedule, type DataIssue,
} from "@/lib/accounting/accrual/types";
import { COA, id, S } from "../helpers/accrual";

/**
 * B-18 (P1): cabang tersisa pada fungsi murni buku akrual (adjustments, bridge, opening, prepaid, program-period, recognition, types).
 * Setiap test memeriksa nilai/pesan yang dihasilkan kode, bukan sekadar memanggilnya.
 */

const jr = (o: Partial<AccrualJournal> = {}): AccrualJournal => ({
  id: "ja1", label: "JA-1", kind: "ACCRUED_EXPENSE", date: "2027-01-31", createdAt: "2027-01-31T01:00:00Z", autoReverse: true,
  description: "Honor Januari",
  lines: [{ accountId: id("5-1100"), debit: 500_000, credit: 0 }, { accountId: id("2-1400"), debit: 0, credit: 500_000 }],
  ...o,
});
const isPl = (accountId: string) => COA.some((a) => a.id === accountId && (a.type === "PENDAPATAN" || a.type === "BEBAN"));

describe("adjustments.ts — jurnal penyesuaian akrual", () => {
  it("tanpa sink (`issue` bawaan): jurnal tidak seimbang → throw pesan diagnostik (perilaku lama)", () => {
    const bad = jr({ lines: [{ accountId: id("5-1100"), debit: 500_000, credit: 0 }, { accountId: id("2-1400"), debit: 0, credit: 400_000 }] });
    expect(() => adjustmentPostings([bad], S, id("3-2100"), isPl)).toThrow(/Jurnal akrual JA-1 tidak seimbang/);
  });

  it("tanpa konteks bagan akun: jurnal sah lolos invalidAccrualJournal dan dibukukan + pembalik otomatis tanggal 1 bulan berikutnya", () => {
    const j = jr();
    expect(invalidAccrualJournal(j, S)).toBeNull();
    const out = adjustmentPostings([j], S, id("3-2100"), isPl);
    expect(out.map((p) => [p.date, p.source, p.sourceId])).toEqual([
      ["2027-01-31", "ACCRUAL_JOURNAL", "ja1"],
      ["2027-02-01", "ACCRUAL_JOURNAL", "ja1:balik"],
    ]);
    expect(out[0]!.legs).toEqual([{ accountId: id("5-1100"), amount: 500_000 }, { accountId: id("2-1400"), amount: -500_000 }]);
    expect(out[1]!.legs).toEqual([{ accountId: id("5-1100"), amount: -500_000 }, { accountId: id("2-1400"), amount: 500_000 }]);
  });

  it("dengan konteks: akun yang tidak ada di bagan akun → pesan 'tidak ada di bagan akun' bertanggal jurnal", () => {
    const j = jr({ lines: [{ accountId: "a-9-9999", debit: 500_000, credit: 0 }, { accountId: id("2-1400"), debit: 0, credit: 500_000 }] });
    expect(invalidAccrualJournal(j, S, { coa: COA, cashCoaIds: new Set() })).toEqual({
      date: "2027-01-31", message: "Jurnal akrual JA-1: akun a-9-9999 tidak ada di bagan akun",
    });
  });

  it("OPENING bertanggal S dengan pembalikan manual ≠ S → ditolak (tanggal = tanggal pembalikan); dengan sink jurnal dilewati", () => {
    const j = jr({
      kind: "OPENING", date: S,
      reversal: { id: "ja1r", label: "JA-1R", date: "2027-01-05", createdAt: "2027-01-05T01:00:00Z", reason: "salah nominal" },
    });
    expect(invalidAccrualJournal(j, S)).toEqual({ date: "2027-01-05", message: `Pembalikan jurnal akrual pembuka JA-1 harus bertanggal ${S}` });
    const issues: DataIssue[] = [];
    const out = adjustmentPostings([j], S, id("3-2100"), isPl, (i) => { issues.push(i); }, { coa: COA, cashCoaIds: new Set() });
    expect(out).toEqual([]);
    expect(issues).toEqual([{
      code: "ACCRUAL_JOURNAL_INVALID", source: "ACCRUAL_JOURNAL", sourceId: "ja1", label: "JA-1", date: "2027-01-05",
      message: `Pembalikan jurnal akrual pembuka JA-1 harus bertanggal ${S}`,
    }]);
  });
});

describe("bridge.ts — rincian ember per sumber", () => {
  it("R10a tanpa kaki 3-2100 di dalam rentang: ember 'prior-period-residual' dibuat dari nol dan Σ rincian = baris r3c", () => {
    const cashLines: GlLine[] = [
      { date: "2027-01-20", order: "1", source: "MANUAL", sourceId: "j-balik", sourceLabel: "JU-2", description: "Balik koreksi honor", accountId: id("1-1200"), debit: 700_000, credit: 0 },
      { date: "2027-01-20", order: "2", source: "MANUAL", sourceId: "j-balik", sourceLabel: "JU-2", description: "Balik koreksi honor", accountId: id("5-1100"), debit: 0, credit: 700_000 },
    ];
    const accrualLines: AccrualLine[] = [
      { date: "2027-01-20", order: "1", source: "MANUAL", sourceId: "j-balik", sourceLabel: "JU-2", description: "Balik koreksi honor", accountId: id("1-1200"), debit: 700_000, credit: 0 },
    ];
    const b = profitBridge({ coa: COA, cashLines, accrualLines, from: S, to: "2027-01-31", preStartReversalIds: ["j-balik"] });
    const row = (k: string) => b.rows.find((r) => r.key === k)!.amount;
    expect(row("prior-period")).toBe(-700_000);
    expect(row("r3c")).toBe(700_000);
    expect(b.equityBySource).toEqual([
      { key: "prior-period-residual", label: "Sisa pembalik jurnal sebelum tanggal mulai setelah baris koreksi periode lalu (harus 0)", amount: 700_000, lines: 0 },
    ]);
    expect(b.equityBySource.reduce((s, x) => s + x.amount, 0)).toBe(row("r3c"));
  });

  it("sumber pajak tanpa label dikenal: label rincian memakai nama sumber mentah", () => {
    // Defensif: semua AccrualSource bertipe punya label; baris dari sumber tak dikenal (data lama) jatuh ke nama sumbernya.
    const legacy = {
      date: "2027-01-15", order: "1", source: "LEGACY", sourceId: "x1", sourceLabel: "X-1", description: "baris lama",
      accountId: id("2-1210"), debit: 0, credit: 100_000,
    } as unknown as AccrualLine;
    const b = profitBridge({ coa: COA, cashLines: [], accrualLines: [legacy], from: S, to: "2027-01-31" });
    expect(b.taxBySource).toEqual([{ key: "LEGACY:2-1210", label: "2-1210 — LEGACY", amount: -100_000, lines: 1 }]);
    expect(b.rows.find((r) => r.key === "tax")!.amount).toBe(-100_000);
  });
});

describe("opening.ts — saldo awal akrual R0", () => {
  const args = (o: Partial<OpeningArgs> = {}): OpeningArgs => ({
    coa: COA, cashLines: [], startDate: S, invoices: [], payments: [], effectiveCancel: new Map(), deferredAtStart: [], ...o,
  });

  it("tagihan pemasok pembuka ber-PPN tanpa akun PPN masukan → throw", () => {
    expect(() => buildAccrualOpening(args({ payableBills: { rows: [], total: 1_100_000, vat: 100_000 } })))
      .toThrow("Akun PPN masukan tidak tersedia untuk saldo awal utang usaha");
  });

  it("sisa prabayar pembuka tanpa akun 1-1500 → throw", () => {
    expect(() => buildAccrualOpening(args({ prepaid: { rows: [], total: 500_000 } })))
      .toThrow("Akun beban dibayar di muka tidak tersedia untuk saldo awal");
  });

  it("tanpa `accrualJournals`: ringkasan beban masih harus dibayar pembuka kosong; buku kas kosong → tidak ada baris saldo awal", () => {
    const r = buildAccrualOpening(args());
    expect(r.opening.accruedExpenses).toEqual({ rows: [], total: 0 });
    // cashBookBalance utang = −0 (negasi saldo nol), maka hanya target & penyesuaian yang diperiksa.
    expect(r.opening.payables.target).toBe(0);
    expect(r.opening.payables.adjustment).toBe(0);
    expect(r.lines).toEqual([]);
  });
});

describe("prepaid.ts — jadwal prabayar", () => {
  const entry = (o: Partial<GlEntry> = {}): GlEntry => ({
    id: "e1", date: "2027-01-10", createdAt: "2027-01-10T01:00:00Z", direction: "OUT", amount: 1_200_000, accountId: "bank",
    counterAccountId: id("6-1600"), description: "Sewa", entryType: "ENTRY", ...o,
  });
  const sched = (o: Partial<AccrualPrepaidSchedule> = {}): AccrualPrepaidSchedule => ({
    cashEntryId: "e1", label: "PB-e1",
    versions: [{ seq: 1, coverageStart: "2027-01-10", coverageEnd: "2027-12-31", amount: 1_200_000, effectiveFrom: "2027-01-10" }],
    reversal: null, ...o,
  });

  it("tanpa `issue`: jadwal tidak sah → throw pesan (perilaku lama)", () => {
    expect(() => planPrepaid({
      schedules: [sched({ versions: [] })], entries: [entry()], startDate: S, isExpense: () => true, ids: { prepaid: () => id("1-1500") },
    })).toThrow("Jadwal prabayar PB-e1: tidak ada versi jadwal");
  });

  it("versi berlaku sebelum tanggal entri → ditolak", () => {
    const e = entry();
    const s = sched({ versions: [{ seq: 1, coverageStart: "2027-01-10", coverageEnd: "2027-12-31", amount: 1_000_000, effectiveFrom: "2027-01-09" }] });
    expect(invalidPrepaidSchedule(s, (x) => (x === e.id ? e : undefined), new Set(), () => true)).toBe(": perubahan berlaku sebelum tanggal entri");
  });

  it("entri pembalik konsisten tetapi bertanggal sebelum entri → ditolak", () => {
    const e = entry();
    const rv = entry({ id: "e1r", date: "2027-01-05", direction: "IN", entryType: "REVERSAL" });
    const all = new Map([[e.id, e], [rv.id, rv]]);
    const s = sched({ reversal: { entryId: "e1r", date: "2027-01-05" } });
    expect(invalidPrepaidSchedule(s, (x) => all.get(x), new Set(), () => true)).toBe(": dibalik sebelum tanggal entri");
  });
});

describe("program-period.ts — isian periode program", () => {
  it("tanggal mulai tidak valid (30 Feb) → galat pada programStart", () => {
    expect(programPeriodErrors({ programStart: "2027-02-30", programEnd: "2027-03-31" })).toEqual({ programStart: "Tanggal mulai tidak valid" });
  });
  it("tanggal selesai tidak valid (30 Feb) → galat pada programEnd", () => {
    expect(programPeriodErrors({ programStart: "2027-02-01", programEnd: "2027-02-30" })).toEqual({ programEnd: "Tanggal selesai tidak valid" });
  });
});

describe("recognition.ts — garis waktu rencana", () => {
  it("dua rencana dengan seq sama pada tanggal yang sama: rencana yang lebih dulu (urutan stabil) tetap berlaku", () => {
    const p1: RecognitionPlan = { seq: 1, recognition: "PROGRAM", programStart: "2027-01-10", programEnd: "2027-03-31", effectiveFrom: "2027-01-01" };
    const p2: RecognitionPlan = { seq: 1, recognition: "AT_ISSUE", programStart: null, programEnd: null, effectiveFrom: "2027-01-01" };
    const t = planTimeline([p1, p2], "2027-01-10");
    expect(t).toHaveLength(1);
    expect(t[0]!.from).toBe("2027-01-10");
    expect(t[0]!.plan).toBe(p1);
  });
});

describe("types.ts — describeDiagnostic", () => {
  const d = (o: Partial<AccrualDiagnostic>): AccrualDiagnostic => ({
    code: "BILL_INVALID", severity: "ERROR", source: "BILL", sourceId: "b1", label: "TP-1", date: "2027-01-05", message: "total tidak cocok", ...o,
  });
  it("pesan belum menyebut label → diawali nama sumber & label", () => {
    expect(describeDiagnostic(d({}))).toBe("Tagihan pemasok TP-1: total tidak cocok (2027-01-05)");
  });
  it("sumber tanpa nama tampilan → memakai kode sumber", () => {
    expect(describeDiagnostic(d({ source: "MANUAL", label: "JU-1", message: "baris aneh" }))).toBe("MANUAL JU-1: baris aneh (2027-01-05)");
  });
  it("pesan sudah memuat label → hanya ditambah tanggal", () => {
    expect(describeDiagnostic(d({ message: "Tagihan TP-1 tidak seimbang" }))).toBe("Tagihan TP-1 tidak seimbang (2027-01-05)");
  });
});
