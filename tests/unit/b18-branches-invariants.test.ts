import { describe, expect, it } from "vitest";
import { deriveAccrual, type AccrualResult } from "@/lib/accounting/accrual/derive";
import { checkPayables, checkPrepaid, checkProfitBridge, preStartReversalLeaks } from "@/lib/accounting/accrual/invariants";
import type { PrepaidTrack } from "@/lib/accounting/accrual/prepaid";
import type { AccrualInput, AccrualLine } from "@/lib/accounting/accrual/types";
import { atIssue, base, COA, id, invoice, payment } from "../helpers/accrual";

/**
 * B-18: cabang pemeriksa invarian yang belum tertutup — bagan tanpa akun 2-1100/1-1500 (pemeriksa dilewati), baris 1-1500 MANUAL (tidak
 * teratribusi ke entri), jejak prabayar negatif / bersisa setelah manfaat berakhir, kaki PPN R3c (#89) yang gugur karena invoice batal < S atau
 * pembayaran tanpa akun, serta R10a tanpa daftar ID pembalik / kaki pada akun di luar bagan.
 */
const line = (o: Partial<AccrualLine> & Pick<AccrualLine, "accountId" | "date">): AccrualLine => ({
  order: "zz", source: "MANUAL", sourceId: "jm-x", sourceLabel: "JU-X", description: "uji", debit: 0, credit: 0, ...o,
});
const withLines = (r: AccrualResult, extra: AccrualLine[]): AccrualResult => ({ ...r, lines: [...r.lines, ...extra] });
const track = (o: Partial<PrepaidTrack> & Pick<PrepaidTrack, "entryId" | "label" | "movements" | "current">): PrepaidTrack => ({
  entryDate: "2027-01-05", counterAccountId: id("6-1600"), entryAmount: 300, reversal: null, ...o,
});

describe("checkPayables / checkPrepaid — bagan tanpa akun sistemnya", () => {
  const input = base();
  const r = deriveAccrual(input);

  it("2-1100 tidak ada di bagan → I-6 utang usaha dilewati (padahal buku yang sama melanggar bila akunnya ada)", () => {
    const bad = withLines(r, [line({ accountId: id("2-1100"), date: "2027-01-15", credit: 100 })]);
    expect(checkPayables(input, bad, ["2027-01-31"])).toEqual([
      { code: "I-6", date: "2027-01-31", message: "utang usaha 2-1100: buku 100 ≠ sub-buku tagihan 0" },
    ]);
    const noPayable: AccrualInput = { ...input, coa: COA.filter((a) => a.code !== "2-1100") };
    expect(checkPayables(noPayable, bad, ["2027-01-31"])).toEqual([]);
  });

  it("1-1500 tidak ada di bagan → I-6 prabayar dilewati", () => {
    const bad = withLines(r, [line({ accountId: id("1-1500"), date: "2027-01-15", debit: 100 })]);
    expect(checkPrepaid(input, bad, ["2027-01-31"]).length).toBeGreaterThan(0);
    const noPrepaid: AccrualInput = { ...input, coa: COA.filter((a) => a.code !== "1-1500") };
    expect(checkPrepaid(noPrepaid, bad, ["2027-01-31"])).toEqual([]);
  });
});

describe("checkPrepaid — atribusi & jejak per entri", () => {
  const input = base();
  const r = deriveAccrual(input);

  it("baris 1-1500 bersumber MANUAL: tidak teratribusi ke entri dan bukan 'baris liar', tetapi saldo buku ≠ sub-buku jadwal", () => {
    const bad = withLines(r, [line({ accountId: id("1-1500"), date: "2027-01-15", debit: 100 })]);
    expect(checkPrepaid(input, bad, ["2027-01-31"])).toEqual([
      { code: "I-6", date: "2027-01-31", message: "beban dibayar di muka 1-1500: buku 100 ≠ sub-buku jadwal 0" },
    ]);
  });

  it("jejak bersisa negatif → pelanggaran 'sisa negatif' (selain selisih buku)", () => {
    const neg = track({
      entryId: "e-neg", label: "NEG", current: { seq: 1, coverageStart: "2027-01-01", coverageEnd: "2027-12-31", amount: 300 },
      movements: [{ date: "2027-01-10", kind: "ADJUST", amount: -50 }],
    });
    const v = checkPrepaid(input, { ...r, prepaid: [neg] }, ["2027-01-31"]);
    expect(v.map((x) => x.message)).toEqual([
      "beban dibayar di muka 1-1500: buku 0 ≠ sub-buku jadwal -50",
      "1-1500 entri NEG: buku 0 ≠ jejak -50",
      "1-1500 entri NEG: sisa negatif -50",
    ]);
    expect(v.every((x) => x.code === "I-6" && x.date === "2027-01-31")).toBe(true);
  });

  it("manfaat sudah berakhir tetapi jejak masih bersisa → pelanggaran 'setelah manfaat berakhir/dibalik'", () => {
    const done = track({
      entryId: "e-done", label: "DONE", current: { seq: 1, coverageStart: "2027-01-01", coverageEnd: "2027-01-31", amount: 300 },
      movements: [{ date: "2027-01-05", kind: "PREPAY", amount: 300 }],
    });
    const v = checkPrepaid(input, { ...r, prepaid: [done] }, ["2027-02-28"]);
    expect(v.map((x) => x.message)).toEqual([
      "beban dibayar di muka 1-1500: buku 0 ≠ sub-buku jadwal 300",
      "1-1500 entri DONE: buku 0 ≠ jejak 300",
      "1-1500 entri DONE: sisa 300 setelah manfaat berakhir/dibalik",
    ]);
    // sebelum manfaat berakhir: belum ada pelanggaran 'setelah manfaat berakhir'
    expect(checkPrepaid(input, { ...r, prepaid: [done] }, ["2027-01-20"]).some((x) => /setelah manfaat berakhir/.test(x.message))).toBe(false);
  });
});

describe("checkProfitBridge — kaki PPN R3c (#89) gugur", () => {
  // Skenario B-11 H2: lunas sebelum saldo awal akun BNI, dibalik salah catat ≥ S → mutasi 3-2100 R3c = s − PPN = −2.000.000.
  const S = "2026-11-10", TO = "2026-11-30";
  const inv = invoice({ id: "X", date: "2026-11-02", tax: 220_000, cancel: "2026-11-20", lines: [{ net: 2_000_000, plans: [atIssue()] }] });
  const x8 = payment("X", "2026-11-08", 2_220_000, { id: "x8", vat: 220_000, accountId: "bni" });
  const x11 = payment("X", "2026-11-11", -2_220_000, { id: "x11", vat: -220_000, accountId: "bni", excluded: true });
  const bni = { id: "bni", name: "BNI", kind: "BANK" as const, openingBalance: 0, openingDate: "2026-11-09", coaAccountId: id("1-1120") };
  const input = base({ startDate: S, accounts: [...base().accounts, bni], invoices: [inv], payments: [x8, x11] });
  const r = deriveAccrual(input, { diagnose: true });
  const r3c = (v: { message: string }[]) => v.map((x) => x.message).filter((m) => /koreksi saldo awal R3c/.test(m));

  it("masukan asli: jembatan bersih (ekspektasi R3c = −2.220.000 − (−220.000))", () => {
    expect(checkProfitBridge(input, r, S, TO)).toEqual([]);
  });

  it("invoice dianggap batal SEBELUM S → kaki PPN tidak dikurangkan; ekspektasi = −2.220.000 ≠ buku −2.000.000", () => {
    const cancelledBefore: AccrualInput = { ...input, invoices: [{ ...inv, cancelDate: "2026-11-05" }] };
    expect(r3c(checkProfitBridge(cancelledBefore, r, S, TO))).toEqual([
      `koreksi saldo awal R3c 3-2100 ${S}…${TO}: buku akrual -2000000 ≠ Σ pembayaran yang tidak dibukukan buku kas -2220000 (− PPN kaki R3c, #89)`,
    ]);
  });

  it("pembayaran pembalik tanpa akun → kaki PPN tidak dikurangkan; ekspektasi = −2.220.000", () => {
    const noAccount: AccrualInput = { ...input, payments: [x8, { ...x11, accountId: null }] };
    const v = checkProfitBridge(noAccount, r, S, TO);
    expect(v.every((x) => x.code === "I-7" && x.date === TO)).toBe(true);
    expect(r3c(v)).toEqual([
      `koreksi saldo awal R3c 3-2100 ${S}…${TO}: buku akrual -2000000 ≠ Σ pembayaran yang tidak dibukukan buku kas -2220000 (− PPN kaki R3c, #89)`,
    ]);
  });
});

describe("preStartReversalLeaks — cabang tepi", () => {
  const input = base();
  const r = deriveAccrual(input);
  const leak = line({ sourceId: "jm1", sourceLabel: "JU-9", accountId: id("4-1100"), date: "2027-01-10", credit: 500 });

  it("tanpa preStartReversalIds (masukan lama) → tidak ada pemeriksaan", () => {
    expect(input.preStartReversalIds).toBeUndefined();
    expect(preStartReversalLeaks(input, withLines(r, [leak]))).toEqual([]);
  });

  it("kaki pada akun di luar bagan dilewati; kaki laba rugi tetap dilaporkan", () => {
    const unknown = line({ sourceId: "jm1", sourceLabel: "JU-9", accountId: "a-tidak-ada", date: "2027-01-10", debit: 500 });
    const withIds: AccrualInput = { ...input, preStartReversalIds: ["jm1"] };
    expect(preStartReversalLeaks(withIds, withLines(r, [unknown]))).toEqual([]);
    expect(preStartReversalLeaks(withIds, withLines(r, [unknown, leak]))).toEqual([
      "jurnal JU-9 (2027-01-10): kaki 4-1100 tidak dialihkan ke 3-2100 (R10a)",
    ]);
  });
});
