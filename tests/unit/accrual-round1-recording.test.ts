import { describe, expect, it } from "vitest";
import { deriveAccrual, deriveAccrualLines, cancelDateOf, effectiveCancelDate } from "@/lib/accounting/accrual/derive";
import { allocateExact, creditNoteSplit, dppPerLine } from "@/lib/accounting/accrual/allocation";
import { daysInclusive, LineRecognizer, monthEnd, planTimeline, segmentAmount } from "@/lib/accounting/accrual/recognition";
import { checkAccrualInvariants } from "@/lib/accounting/accrual/invariants";
import { asGlLines, type AccrualInput } from "@/lib/accounting/accrual/types";
import { allocateProRata } from "@/lib/finance/calculate";
import { vatForPayment } from "@/lib/accounting/tax";
import { deriveLines, glIncome, groupJournals } from "@/lib/accounting/ledger";
import { atIssue, bal, base, checkDates, COA, creditNote, id, invoice, journal, payment, program, S } from "../helpers/accrual";

/**
 * PUTARAN 1 (WP-02, unit) — mesin akrual murni R0–R5 + R10. Setiap angka DIHITUNG TANGAN di komentar; setiap skenario juga lulus I-1…I-5.
 * S = 1 Jan 2027. Bank: saldo awal Rp10.000.000 per 1 Jan 2026.
 */
const ok = (input: AccrualInput, extra: string[] = []) => {
  const r = deriveAccrual(input);
  expect(checkAccrualInvariants(input, r, checkDates(extra, input.startDate, 14))).toEqual([]);
  return r;
};

describe("alat bantu murni", () => {
  it("allocateExact: sama dengan allocateProRata bila total ≤ Σ bobot; tetap persis bila total > Σ bobot (transport/administrasi); semua bobot 0 → baris pertama", () => {
    expect(allocateExact(2n, [1n, 1n, 1n])).toEqual(allocateProRata(2n, [1n, 1n, 1n])); // [1,1,0]
    expect(allocateExact(70n, [30n, 20n, 50n])).toEqual(allocateProRata(70n, [30n, 20n, 50n]));
    expect(allocateExact(100n, [1n, 1n, 1n])).toEqual([34n, 33n, 33n]); // allocateProRata: 33/33/33 (hilang 1)
    expect(allocateExact(101n, [1n, 1n])).toEqual([51n, 50n]); // allocateProRata membatasi bagian ≤ bobot → hanya 100 yang terbagi
    expect(allocateProRata(101n, [1n, 1n]).reduce((a, b) => a + b, 0n)).toBe(100n);
    expect(allocateExact(7n, [0n, 0n])).toEqual([7n, 0n]);
    expect(() => allocateExact(1n, [])).toThrow();
    expect(() => allocateExact(-1n, [1n])).toThrow();
  });

  it("porsi DPP per baris: diskon tambahan dialokasikan seperti calculate.ts; transport & administrasi ikut dibagi; Σ = total − pajak persis", () => {
    // net 6.000.000 / 3.000.000 / 1.000.000; diskon tambahan 1.000.000 → 600.000/300.000/100.000 → bobot 5.400.000/2.700.000/900.000 (Σ 9.000.000)
    // D = 9.000.000 + transport 500.001 + adm 100.000 = 9.600.001 → 5.760.000,6 / 2.880.000,3 / 960.000,1 → sisa 1 ke baris 1 → 5.760.001
    const inv = invoice({ id: "x", date: "2027-01-05", extra: 1_000_000, transport: 500_001, admin: 100_000, tax: 990_000, lines: [{ net: 6_000_000 }, { net: 3_000_000 }, { net: 1_000_000 }] });
    expect(inv.total).toBe(10_590_001);
    expect(dppPerLine(inv)).toEqual([5_760_001, 2_880_000, 960_000]);
    expect(dppPerLine({ total: 500, tax: 0, extraDiscount: 0, items: [{ netAmount: 0 }, { netAmount: 0 }] })).toEqual([500, 0]);
    expect(() => dppPerLine({ total: 10, tax: 11, extraDiscount: 0, items: [{ netAmount: 10 }] })).toThrow(/negatif/);
    expect(() => dppPerLine({ total: 10, tax: 0, extraDiscount: 11, items: [{ netAmount: 10 }] })).toThrow(/Diskon/);
  });

  it("pembagian nota kredit: dibatasi sisa ditangguhkan, pro-rata sisa per baris, kelebihannya ke 4-1900", () => {
    expect(creditNoteSplit(1_000_000, [2_000_000, 1_000_000])).toEqual({ toDeferred: [666_667, 333_333], toContra: 0 });
    expect(creditNoteSplit(2_500_000, [2_000_000, 0])).toEqual({ toDeferred: [2_000_000, 0], toContra: 500_000 });
    expect(creditNoteSplit(700, [0, 0])).toEqual({ toDeferred: [0, 0], toContra: 700 });
    expect(() => creditNoteSplit(-1, [1])).toThrow();
  });

  it("tanggal & segmen", () => {
    expect(monthEnd("2028-02-10")).toBe("2028-02-29");
    expect(daysInclusive("2027-01-20", "2027-02-19")).toBe(31);
    expect(segmentAmount(3_100_000, 12, 31, false)).toBe(1_200_000);
    expect(segmentAmount(77, 1, 9, true)).toBe(77);
    expect(() => segmentAmount(10, 5, 3, false)).toThrow();
    const r = new LineRecognizer(100, null);
    expect(() => r.recognize("2027-01-31")).toThrow(/Urutan/);
    expect(cancelDateOf(new Date("2027-01-31T18:30:00Z"))).toBe("2027-02-01"); // 01:30 WIB
    expect(effectiveCancelDate({ invoiceDate: "2027-03-01", cancelDate: "2027-02-01" })).toBe("2027-03-01");
    expect(effectiveCancelDate({ invoiceDate: "2027-03-01", cancelDate: null })).toBeNull();
  });

  it("garis waktu rencana: rencana pertama sejak tanggal invoice; rencana berikut sejak max(effectiveFrom, tanggal invoice); seq terbesar menang", () => {
    const p1 = program("2027-02-01", "2027-02-28", 1, "2027-09-09"), p2 = program("2027-03-01", "2027-03-31", 2, "2027-02-15");
    expect(planTimeline([p2, p1], "2027-01-05")).toEqual([{ from: "2027-01-05", plan: p1 }, { from: "2027-02-15", plan: p2 }]);
    const early = program("2027-04-01", "2027-04-30", 2, "2027-01-01"); // efektif sebelum tanggal invoice → menggantikan sejak awal
    expect(planTimeline([p1, early], "2027-01-05")).toEqual([{ from: "2027-01-05", plan: early }]);
    const p3 = program("2027-05-01", "2027-05-31", 3, "2027-02-01"); // seq 3 berlaku lebih awal dari seq 2 → seq 2 tidak pernah dipakai
    expect(planTimeline([p1, p2, p3], "2027-01-05")).toEqual([{ from: "2027-01-05", plan: p1 }, { from: "2027-02-01", plan: p3 }]);
    expect(planTimeline([], "2027-01-05")).toEqual([]);
  });
});

describe("R1/R2 — invoice terbit & pengakuan per segmen", () => {
  it("program lintas bulan: 20 Jan–19 Feb (31 hari): 31 Jan ⌊3.100.000×12/31⌋ = 1.200.000; 19 Feb sisa 1.900.000", () => {
    const inv = invoice({ id: "A", date: "2027-01-10", lines: [{ net: 3_100_000, plans: [program("2027-01-20", "2027-02-19")] }] });
    const r = ok(base({ invoices: [inv] }));
    expect(journal(r, "INVOICE_ISSUE", "A")).toEqual({ "1-1300": 3_100_000, "2-1300": -3_100_000 });
    expect(journal(r, "REVENUE_RECOGNITION", "A@2027-01-31")).toEqual({ "2-1300": 1_200_000, "4-1100": -1_200_000 });
    expect(journal(r, "REVENUE_RECOGNITION", "A@2027-02-19")).toEqual({ "2-1300": 1_900_000, "4-1100": -1_900_000 });
    expect(bal(r.lines, "2-1300", "2027-02-18")).toBe(1_900_000);
    expect(bal(r.lines, "4-1100", "2027-02-19")).toBe(3_100_000);
    expect(bal(r.lines, "2-1300", "2027-02-19")).toBe(0);
    expect(r.diagnostics).toEqual([]);
  });

  it("program 1 hari (5 Feb): diakui penuh pada 5 Feb, tidak sebelumnya", () => {
    const r = ok(base({ invoices: [invoice({ id: "B", date: "2027-02-01", lines: [{ net: 1_000_000, plans: [program("2027-02-05", "2027-02-05")] }] })] }));
    expect(bal(r.lines, "4-1100", "2027-02-04")).toBe(0);
    expect(bal(r.lines, "4-1100", "2027-02-05")).toBe(1_000_000);
  });

  it("catch-up: invoice setelah program selesai → seluruhnya 4-1100 saat terbit; invoice di tengah program → hari ≤ tanggal invoice diakui saat terbit", () => {
    const done = invoice({ id: "C1", date: "2027-03-10", lines: [{ net: 2_000_000, plans: [program("2027-02-01", "2027-02-28")] }] });
    // 1–31 Mar (31 hari), invoice 10 Mar: catch-up ⌊3.100.000×10/31⌋ = 1.000.000; 11–31 Mar (segmen terakhir) = 2.100.000
    const mid = invoice({ id: "C2", date: "2027-03-10", lines: [{ net: 3_100_000, plans: [program("2027-03-01", "2027-03-31")] }] });
    const r = ok(base({ invoices: [done, mid] }));
    expect(journal(r, "INVOICE_ISSUE", "C1")).toEqual({ "1-1300": 2_000_000, "4-1100": -2_000_000 });
    expect(journal(r, "INVOICE_ISSUE", "C2")).toEqual({ "1-1300": 3_100_000, "4-1100": -1_000_000, "2-1300": -2_100_000 });
    expect(journal(r, "REVENUE_RECOGNITION", "C2@2027-03-31")).toEqual({ "2-1300": 2_100_000, "4-1100": -2_100_000 });
  });

  it("program lintas tahun dari invoice < S: Des diakui sebelum S (dilipat ke saldo awal), porsi hari ≥ S menjadi saldo awal 2-1300 lalu diakui Jan 2027", () => {
    // 17 Des 2026–16 Jan 2027 (31 hari): 17–31 Des = 15 hari → ⌊4.650.000×15/31⌋ = 2.250.000 (sebelum S); sisa 2.400.000 = saldo awal 2-1300
    const inv = invoice({ id: "D", date: "2026-12-01", lines: [{ net: 4_650_000, plans: [program("2026-12-17", "2027-01-16")] }] });
    const r = ok(base({ invoices: [inv] }));
    expect(r.opening.deferred).toEqual({ rows: [{ invoiceId: "D", itemId: "D-1", amount: 2_400_000 }], total: 2_400_000 });
    expect(r.opening.receivable.rows[0]).toMatchObject({ receivable: 4_650_000, vatUnpaid: 0 });
    expect(journal(r, "ACCRUAL_OPENING", "opening:receivable")).toEqual({ "1-1300": 4_650_000, "3-2100": -4_650_000 });
    expect(journal(r, "ACCRUAL_OPENING", "opening:deferred")).toEqual({ "2-1300": -2_400_000, "3-2100": 2_400_000 });
    expect(r.lines.some((l) => l.source === "INVOICE_ISSUE")).toBe(false); // R1 tidak dijurnal untuk invoice < S
    expect(journal(r, "REVENUE_RECOGNITION", "D@2027-01-16")).toEqual({ "2-1300": 2_400_000, "4-1100": -2_400_000 });
    expect(bal(r.lines, "3-2100", S)).toBe(10_000_000 + 4_650_000 - 2_400_000);
    expect(glIncome(asGlLines(r.lines), COA, "2027-01-01", "2027-01-31").totalRevenue).toBe(2_400_000);
    expect(r.diagnostics).toEqual([]); // invoice < S tanpa rencana dianggap selesai sebelum S
  });

  it("baris AT_ISSUE & baris tanpa rencana (invoice ≥ S): diakui penuh saat terbit; tanpa rencana / rencana rusak → diagnosa", () => {
    const inv = invoice({ id: "E", date: "2027-02-01", lines: [{ net: 500_000, plans: [atIssue()] }, { net: 700_000 }, { net: 300_000, plans: [{ seq: 1, recognition: "PROGRAM", programStart: "2027-03-01", programEnd: null, effectiveFrom: "2027-02-01" }] }] });
    const r = ok(base({ invoices: [inv] }));
    expect(journal(r, "INVOICE_ISSUE", "E")).toEqual({ "1-1300": 1_500_000, "4-1100": -1_500_000 });
    expect(r.diagnostics.map((d) => [d.code, d.lineNo])).toEqual([["PLAN_MISSING", 2], ["PLAN_INVALID", 3]]);
  });
});

describe("R1b/R3 — pembayaran, DP sebelum tanggal invoice, PPh, PPN eksklusif", () => {
  it("DP sebelum invoice (≥ S) dengan PPh: Cr 2-1310; R1b memindahkan ke piutang; PPN diakui penuh saat terbit (tanpa kaki PPN di pembayaran)", () => {
    // net 10.000.000, PPN 1.100.000 → total 11.100.000; program 20 Feb–21 Mar (30 hari: 9 + 21)
    const inv = invoice({ id: "F", date: "2027-02-15", tax: 1_100_000, lines: [{ net: 10_000_000, plans: [program("2027-02-20", "2027-03-21")] }] });
    const vat = vatForPayment({ total: 11_100_000, vat: 1_100_000, settledBefore: 0, vatBefore: 0, settled: 5_000_000 }); // ⌊5.000.000×1.100.000/11.100.000⌋
    expect(vat).toBe(495_495);
    const dp = payment("F", "2027-02-10", 4_800_000, { id: "dp", withholding: 200_000, vat });
    const lunas = payment("F", "2027-03-25", 6_100_000, { id: "lunas", vat: 1_100_000 - vat });
    const input = base({ invoices: [inv], payments: [dp, lunas] });
    const r = ok(input, ["2027-02-10", "2027-02-14", "2027-02-15", "2027-03-25"]);
    expect(journal(r, "INVOICE_PAYMENT", "dp")).toEqual({ "1-1200": 4_800_000, "1-1400": 200_000, "2-1310": -5_000_000 });
    expect(bal(r.lines, "2-1310", "2027-02-14")).toBe(5_000_000);
    expect(journal(r, "INVOICE_ISSUE", "F")).toEqual({ "1-1300": 11_100_000, "2-1210": -1_100_000, "2-1300": -10_000_000 });
    expect(journal(r, "INVOICE_ISSUE", "F:uang-muka")).toEqual({ "2-1310": 5_000_000, "1-1300": -5_000_000 });
    expect(journal(r, "REVENUE_RECOGNITION", "F@2027-02-28")).toEqual({ "2-1300": 3_000_000, "4-1100": -3_000_000 }); // ⌊10.000.000×9/30⌋
    expect(journal(r, "REVENUE_RECOGNITION", "F@2027-03-21")).toEqual({ "2-1300": 7_000_000, "4-1100": -7_000_000 });
    expect(journal(r, "INVOICE_PAYMENT", "lunas")).toEqual({ "1-1200": 6_100_000, "1-1300": -6_100_000 });
    expect(bal(r.lines, "1-1300", "2027-03-25")).toBe(0);
    expect(bal(r.lines, "2-1210", "2027-02-14")).toBe(0); // buku kas: 495.495 sudah tercatat 10 Feb — buku akrual belum
    expect(bal(r.lines, "2-1210", "2027-12-31")).toBe(1_100_000);
    expect(bal(r.lines, "1-1200", "2027-03-25")).toBe(bal(r.cashLines as never, "1-1200", "2027-03-25")); // I-1
  });

  it("PPN inklusif: taxAmount invoice 0 (pajak sudah di dalam harga) → DPP = total, tanpa 2-1210 — sama dengan perlakuan buku kas", () => {
    const inv = invoice({ id: "G", date: "2027-02-01", lines: [{ net: 11_100_000, plans: [atIssue()] }] });
    const r = ok(base({ invoices: [inv] }));
    expect(journal(r, "INVOICE_ISSUE", "G")).toEqual({ "1-1300": 11_100_000, "4-1100": -11_100_000 });
  });

  it("diskon tambahan + transport + administrasi: Cr 2-1300 per baris = porsi DPP persis", () => {
    const inv = invoice({ id: "H", date: "2027-01-05", extra: 1_000_000, transport: 500_001, admin: 100_000, tax: 990_000,
      lines: [{ net: 6_000_000, plans: [program("2027-02-01", "2027-02-28")] }, { net: 3_000_000, plans: [program("2027-02-01", "2027-02-28")] }, { net: 1_000_000, plans: [program("2027-02-01", "2027-02-28")] }] });
    const r = ok(base({ invoices: [inv] }));
    const deferredByItem = (item: string) => r.lines.filter((l) => l.source === "INVOICE_ISSUE" && l.invoiceItemId === item).reduce((s, l) => s + l.credit, 0);
    expect([deferredByItem("H-1"), deferredByItem("H-2"), deferredByItem("H-3")]).toEqual([5_760_001, 2_880_000, 960_000]);
    expect(journal(r, "INVOICE_ISSUE", "H")).toEqual({ "1-1300": 10_590_001, "2-1210": -990_000, "2-1300": -9_600_001 });
  });

  it("pembayaran tanpa akun (1-1450) dan pembayaran sebelum saldo awal akun yang dibuka setelah S (koreksi saldo awal 3-2100)", () => {
    const inv = invoice({ id: "J", date: "2027-02-01", lines: [{ net: 3_000_000, plans: [atIssue()] }] });
    const kasBaru = { id: "kas2", name: "Kas Baru", kind: "KAS" as const, openingBalance: 2_000_000, openingDate: "2027-03-01", coaAccountId: id("1-1100") };
    const pre = payment("J", "2027-02-20", 1_000_000, { id: "pre", accountId: "kas2" });
    const none = payment("J", "2027-02-21", 500_000, { id: "none", accountId: null, withholding: 50_000 });
    const r = ok(base({ accounts: [...base().accounts, kasBaru], invoices: [inv], payments: [pre, none] }), ["2027-02-20", "2027-03-01"]);
    expect(journal(r, "INVOICE_PAYMENT", "pre")).toEqual({ "3-2100": 1_000_000, "1-1300": -1_000_000 });
    expect(journal(r, "INVOICE_PAYMENT", "none")).toEqual({ "1-1450": 500_000, "1-1400": 50_000, "1-1300": -550_000 });
    expect(bal(r.lines, "1-1100", "2027-03-01")).toBe(2_000_000); // saldo awal Kas Baru (R10), pembayaran 20 Feb tidak menambah kas
    expect(bal(r.lines, "1-1300", "2027-03-01")).toBe(1_450_000);
  });

  it("refund sebagian & pembalikannya (REFUND / REFUND_REVERSAL): cermin R3 menurut tanda", () => {
    const inv = invoice({ id: "K", date: "2027-02-01", lines: [{ net: 5_000_000, plans: [atIssue()] }] });
    const p = payment("K", "2027-02-02", 4_900_000, { id: "kp", withholding: 100_000 });
    const rf = payment("K", "2027-02-10", -1_000_000, { id: "krf", kind: "REFUND" });
    const rr = payment("K", "2027-02-11", 1_000_000, { id: "krr", kind: "REFUND_REVERSAL" });
    const r = ok(base({ invoices: [inv], payments: [p, rf, rr] }), ["2027-02-10", "2027-02-11"]);
    expect(journal(r, "INVOICE_PAYMENT", "krf")).toEqual({ "1-1200": -1_000_000, "1-1300": 1_000_000 });
    expect(journal(r, "INVOICE_PAYMENT", "krr")).toEqual({ "1-1200": 1_000_000, "1-1300": -1_000_000 });
    expect(bal(r.lines, "1-1300", "2027-02-10")).toBe(1_000_000);
    expect(bal(r.lines, "1-1300", "2027-02-11")).toBe(0);
    expect(r.lines.find((l) => l.sourceId === "krf")!.description).toMatch(/^Refund pembayaran/);
  });
});

describe("R4 — nota kredit", () => {
  const mkInv = (program1: [string, string]) => invoice({ id: "N", date: "2027-04-01", tax: 330_000, lines: [{ net: 3_000_000, plans: [program(...program1)] }] });

  it("sebagian, SEBELUM program berjalan: seluruh DPP mengurangi 2-1300", () => {
    const r = ok(base({ invoices: [mkInv(["2027-05-01", "2027-05-31"])], creditNotes: [creditNote("N", "2027-04-20", 1_110_000, 110_000, "nk1")] }), ["2027-04-20"]);
    expect(journal(r, "CREDIT_NOTE", "nk1")).toEqual({ "2-1210": 110_000, "2-1300": 1_000_000, "1-1300": -1_110_000 });
    expect(journal(r, "REVENUE_RECOGNITION", "N@2027-05-31")).toEqual({ "2-1300": 2_000_000, "4-1100": -2_000_000 });
    expect(bal(r.lines, "1-1300", "2027-05-31")).toBe(2_220_000);
    expect(bal(r.lines, "2-1210", "2027-05-31")).toBe(220_000);
  });

  it("SESUDAH program selesai: DPP ke 4-1900 (pengurang pendapatan usaha)", () => {
    const r = ok(base({ invoices: [mkInv(["2027-04-01", "2027-04-10"])], creditNotes: [creditNote("N", "2027-04-20", 1_110_000, 110_000, "nk2")] }));
    expect(journal(r, "CREDIT_NOTE", "nk2")).toEqual({ "2-1210": 110_000, "4-1900": 1_000_000, "1-1300": -1_110_000 });
    expect(glIncome(asGlLines(r.lines), COA, "2027-04-01", "2027-04-30").totalRevenue).toBe(2_000_000); // 3.000.000 − 1.000.000
  });

  it("di TENGAH program, dua baris: pro-rata sisa per baris; segmen berikutnya memakai sisa baru", () => {
    // baris 1: 1–30 Jun (2.000.000), baris 2: 1–31 Mei (1.000.000); invoice 1 Mei. 31 Mei: baris 2 diakui 1.000.000.
    // NK 16 Jun Rp2.500.000: sisa ditangguhkan = 2.000.000 (baris 1) + 0 → 2-1300 2.000.000, 4-1900 500.000. 30 Jun: baris 1 sisa 0.
    const inv = invoice({ id: "M", date: "2027-05-01", lines: [{ net: 2_000_000, plans: [program("2027-06-01", "2027-06-30")] }, { net: 1_000_000, plans: [program("2027-05-01", "2027-05-31")] }] });
    const r = ok(base({ invoices: [inv], creditNotes: [creditNote("M", "2027-06-16", 2_500_000, 0, "nk3")] }), ["2027-06-16"]);
    expect(journal(r, "CREDIT_NOTE", "nk3")).toEqual({ "2-1300": 2_000_000, "4-1900": 500_000, "1-1300": -2_500_000 });
    expect(r.lines.some((l) => l.sourceId === "M@2027-06-30")).toBe(false);

    // dua baris sama-sama ditangguhkan (Jul): NK DPP 1.000.000 → 666.667 / 333.333; lalu 31 Jul: (2.000.000−666.667)=1.333.333 dan 666.667 (segmen terakhir)
    const inv2 = invoice({ id: "M2", date: "2027-06-01", lines: [{ net: 2_000_000, plans: [program("2027-07-01", "2027-07-31")] }, { net: 1_000_000, plans: [program("2027-07-01", "2027-07-31")] }] });
    const r2 = ok(base({ invoices: [inv2], creditNotes: [creditNote("M2", "2027-06-20", 1_000_000, 0, "nk4")] }));
    const byItem = (src: string, sid: string, item: string) => r2.lines.filter((l) => l.source === src && l.sourceId === sid && l.invoiceItemId === item && l.debit > 0).reduce((s, l) => s + l.debit, 0);
    expect([byItem("CREDIT_NOTE", "nk4", "M2-1"), byItem("CREDIT_NOTE", "nk4", "M2-2")]).toEqual([666_667, 333_333]);
    expect([byItem("REVENUE_RECOGNITION", "M2@2027-07-31", "M2-1"), byItem("REVENUE_RECOGNITION", "M2@2027-07-31", "M2-2")]).toEqual([1_333_333, 666_667]);
  });

  it("nota kredit pada hari akhir segmen: nota kredit dulu, baru pengakuan (pengakuan memakai sisa setelah nota kredit)", () => {
    // 1 Jun–31 Jul (61 hari), 3.050.000; NK 30 Jun DPP 1.000.000 (sisa 3.050.000 → 2.050.000); 30 Jun: ⌊2.050.000×30/61⌋ = 1.008.196
    const inv = invoice({ id: "Q", date: "2027-05-20", lines: [{ net: 3_050_000, plans: [program("2027-06-01", "2027-07-31")] }] });
    const r = ok(base({ invoices: [inv], creditNotes: [creditNote("Q", "2027-06-30", 1_000_000, 0, "nk5")] }));
    expect(journal(r, "CREDIT_NOTE", "nk5")).toEqual({ "2-1300": 1_000_000, "1-1300": -1_000_000 });
    expect(journal(r, "REVENUE_RECOGNITION", "Q@2027-06-30")).toEqual({ "2-1300": 1_008_196, "4-1100": -1_008_196 });
    expect(journal(r, "REVENUE_RECOGNITION", "Q@2027-07-31")).toEqual({ "2-1300": 1_041_804, "4-1100": -1_041_804 });
  });
});

describe("R5 — pembatalan", () => {
  it("batal setelah refund PENUH dengan nota kredit otomatis (K-5): piutang 0, pendapatan bersih 0", () => {
    // 1–28 Feb (28 hari), invoice 1 Feb: catch-up ⌊5.000.000×1/28⌋ = 178.571. Bayar 5 Feb; 10 Feb refund penuh + NK 5.000.000 + batal.
    // NK: sisa ditangguhkan 4.821.429 → 2-1300; 178.571 → 4-1900. Batal: piutang = 5.000.000 − 0 − 5.000.000 = 0 → tanpa baris.
    const inv = invoice({ id: "R", date: "2027-02-01", cancel: "2027-02-10", lines: [{ net: 5_000_000, plans: [program("2027-02-01", "2027-02-28")] }] });
    const input = base({ invoices: [inv], payments: [payment("R", "2027-02-05", 5_000_000, { id: "rp" }), payment("R", "2027-02-10", -5_000_000, { id: "rrf", kind: "REFUND" })], creditNotes: [creditNote("R", "2027-02-10", 5_000_000, 0, "rnk")] });
    const r = ok(input, ["2027-02-05", "2027-02-10"]);
    expect(journal(r, "INVOICE_ISSUE", "R")).toEqual({ "1-1300": 5_000_000, "4-1100": -178_571, "2-1300": -4_821_429 });
    expect(journal(r, "CREDIT_NOTE", "rnk")).toEqual({ "2-1300": 4_821_429, "4-1900": 178_571, "1-1300": -5_000_000 });
    expect(journal(r, "INVOICE_CANCEL", "R")).toEqual({});
    expect(bal(r.lines, "1-1300", "2027-12-31")).toBe(0);
    expect(glIncome(asGlLines(r.lines), COA, "2027-01-01", "2027-12-31").totalRevenue).toBe(0);
    expect(r.lines.some((l) => l.source === "REVENUE_RECOGNITION")).toBe(false);
  });

  it("batal TANPA nota kredit (data sebelum WP-05): Cr 1-1300 piutang, Dr 2-1300 sisa, Dr 4-1900 yang sudah diakui", () => {
    const inv = invoice({ id: "R2", date: "2027-02-01", cancel: "2027-02-10", tax: 550_000, lines: [{ net: 5_000_000, plans: [program("2027-02-01", "2027-02-28")] }] });
    const r = ok(base({ invoices: [inv] }));
    expect(journal(r, "INVOICE_CANCEL", "R2")).toEqual({ "1-1300": -5_550_000, "2-1210": 550_000, "2-1300": 4_821_429, "4-1900": 178_571 });
  });

  it("invoice < S yang dibatalkan setelah S: piutang & sisa ditangguhkan dari saldo awal ikut dibalik; batal < S tidak berpengaruh sama sekali", () => {
    const inv = invoice({ id: "D2", date: "2026-12-01", cancel: "2027-01-05", lines: [{ net: 4_650_000, plans: [program("2026-12-17", "2027-01-16")] }] });
    const gone = invoice({ id: "D3", date: "2026-11-01", cancel: "2026-12-15", lines: [{ net: 9_999_000 }] });
    const r = ok(base({ invoices: [inv, gone] }), ["2027-01-05"]);
    // sisa ditangguhkan 5 Jan = 2.400.000 (belum ada segmen ≥ S yang berakhir); penyeimbang 4.650.000 − 2.400.000 = 2.250.000 (pendapatan 2026 yang dibatalkan)
    expect(journal(r, "INVOICE_CANCEL", "D2")).toEqual({ "1-1300": -4_650_000, "2-1300": 2_400_000, "4-1900": 2_250_000 });
    expect(r.opening.receivable.rows.map((x) => x.invoiceId)).toEqual(["D2"]);
    expect(r.lines.some((l) => l.sourceId === "D2@2027-01-16")).toBe(false);
  });

  it("invoice bertanggal maju yang dibatalkan sebelum tanggalnya: batal efektif pada tanggal invoice (netral)", () => {
    const inv = invoice({ id: "FW", date: "2027-03-15", cancel: "2027-03-01", lines: [{ net: 1_000_000, plans: [program("2027-04-01", "2027-04-30")] }] });
    const r = ok(base({ invoices: [inv] }), ["2027-03-15"]);
    expect(journal(r, "INVOICE_CANCEL", "FW")).toEqual({ "1-1300": -1_000_000, "2-1300": 1_000_000 });
    expect(bal(r.lines, "2-1300", "2027-12-31")).toBe(0);
  });
});

describe("perubahan jadwal (rencana seq berikutnya) — hanya mengatur sisa", () => {
  it("di tengah program: 10 Jan–28 Feb lalu sejak 1 Feb menjadi 1 Feb–30 Apr", () => {
    // 31 Jan: ⌊3.000.000×22/50⌋ = 1.320.000. Sisa 1.680.000 atas 1 Feb–30 Apr (89 hari): 28 Feb ⌊1.680.000×28/89⌋ = 528.539;
    // 31 Mar ⌊1.151.461×31/61⌋ = 585.168; 30 Apr 566.293. Σ = 3.000.000
    const inv = invoice({ id: "P", date: "2027-01-05", lines: [{ net: 3_000_000, plans: [program("2027-01-10", "2027-02-28"), program("2027-02-01", "2027-04-30", 2, "2027-02-01")] }] });
    const r = ok(base({ invoices: [inv] }));
    const rec = r.lines.filter((l) => l.source === "REVENUE_RECOGNITION" && l.credit > 0).map((l) => [l.date, l.credit]);
    expect(rec).toEqual([["2027-01-31", 1_320_000], ["2027-02-28", 528_539], ["2027-03-31", 585_168], ["2027-04-30", 566_293]]);
  });

  it("ditunda (belum ada yang diakui): seluruh nilai pindah ke periode baru; program baru sudah lewat → diakui pada tanggal berlaku; ganti ke AT_ISSUE", () => {
    const later = invoice({ id: "P2", date: "2027-01-05", lines: [{ net: 3_000_000, plans: [program("2027-02-01", "2027-02-28"), program("2027-03-01", "2027-03-31", 2, "2027-02-15")] }] });
    const past = invoice({ id: "P3", date: "2027-01-05", lines: [{ net: 2_000_000, plans: [program("2027-03-01", "2027-03-31"), program("2027-01-10", "2027-01-20", 2, "2027-02-01")] }] });
    const now = invoice({ id: "P4", date: "2027-01-05", lines: [{ net: 900_000, plans: [program("2027-03-01", "2027-03-31"), atIssue(2, "2027-02-10")] }] });
    const r = ok(base({ invoices: [later, past, now] }));
    expect(r.lines.filter((l) => l.source === "REVENUE_RECOGNITION" && l.credit > 0).map((l) => [l.sourceId, l.credit])).toEqual([
      ["P3@2027-02-01", 2_000_000], ["P4@2027-02-10", 900_000], ["P2@2027-03-31", 3_000_000],
    ]);
  });
});

describe("R0 — saldo awal akrual", () => {
  it("pindahan buku kas + reset piutang (jurnal manual kas lama) + PPN belum dibayar + reset utang usaha; daftar jurnal manual sub-buku", () => {
    // Invoice I1 (1 Nov 2026) total 2.220.000 (PPN 220.000), dibayar 1.110.000 (PPN 110.000) 10 Nov → piutang 1.110.000, PPN belum dibayar 110.000
    const i1 = invoice({ id: "I1", date: "2026-11-01", tax: 220_000, lines: [{ net: 2_000_000 }] });
    const manual = [
      { id: "m1", label: "JU-000001", date: "2026-06-30", createdAt: "2026-06-30T00:00:00Z", description: "Piutang lain", lines: [{ accountId: id("1-1300"), debit: 1_000_000, credit: 0, memo: null }, { accountId: id("4-2100"), debit: 0, credit: 1_000_000, memo: null }] },
      { id: "m2", label: "JU-000002", date: "2026-12-20", createdAt: "2026-12-20T00:00:00Z", description: "Utang honor", lines: [{ accountId: id("5-1100"), debit: 700_000, credit: 0, memo: null }, { accountId: id("2-1100"), debit: 0, credit: 700_000, memo: null }] },
    ];
    const input = base({ invoices: [i1], payments: [payment("I1", "2026-11-10", 1_110_000, { id: "i1p", vat: 110_000 })], manual });
    const r = ok(input);
    // Buku kas 31 Des: Bank 11.110.000; 1-1300 1.000.000; 2-1100 700.000 Cr; 2-1210 110.000 Cr; laba = 1.000.000 (4-1100) + 1.000.000 (4-2100) − 700.000 = 1.300.000
    expect(r.opening.transfer.profitToEquity).toBe(1_300_000);
    expect(journal(r, "ACCRUAL_OPENING", "opening:transfer")).toEqual({ "1-1200": 11_110_000, "1-1300": 1_000_000, "2-1100": -700_000, "2-1210": -110_000, "3-2100": -11_300_000 });
    expect(r.opening.receivable).toMatchObject({ total: 1_110_000, cashBookBalance: 1_000_000, adjustment: 110_000, vatUnpaid: 110_000 });
    expect(journal(r, "ACCRUAL_OPENING", "opening:receivable")).toEqual({ "1-1300": 110_000, "2-1210": -110_000 });
    expect(r.opening.payables).toEqual({ target: 0, cashBookBalance: 700_000, adjustment: -700_000 });
    expect(journal(r, "ACCRUAL_OPENING", "opening:payable")).toEqual({ "2-1100": 700_000, "3-2100": -700_000 });
    expect(r.opening.subledgerJournals.map((j) => [j.label, j.code])).toEqual([["JU-000001", "1-1300"], ["JU-000002", "2-1100"]]);
    expect(bal(r.lines, "1-1300", S)).toBe(1_110_000);
    expect(bal(r.lines, "2-1210", S)).toBe(220_000);
    expect(bal(r.lines, "2-1100", S)).toBe(0);
  });

  it("uang muka pelanggan: DP Des 2026 atas invoice Jan 2027 → Cr 2-1310; PPN yang SUDAH dibukukan buku kas dikeluarkan dari 2-1210", () => {
    const inv = invoice({ id: "U", date: "2027-01-15", tax: 220_000, lines: [{ net: 2_000_000, plans: [program("2027-01-20", "2027-01-29")] }] });
    const dp = payment("U", "2026-12-20", 2_220_000, { id: "udp", vat: 220_000 });
    const pre = payment("U", "2026-12-21", 0, { id: "upre" }); // baris nol tidak berpengaruh
    const r = ok(base({ invoices: [inv], payments: [dp, pre] }), ["2027-01-15", "2027-01-29"]);
    expect(journal(r, "ACCRUAL_OPENING", "opening:advance")).toEqual({ "2-1310": -2_220_000, "2-1210": 220_000, "3-2100": 2_000_000 });
    expect(bal(r.lines, "2-1210", S)).toBe(0);
    expect(journal(r, "INVOICE_ISSUE", "U:uang-muka")).toEqual({ "2-1310": 2_220_000, "1-1300": -2_220_000 });
    expect(bal(r.lines, "2-1310", "2027-01-15")).toBe(0);
    expect(bal(r.lines, "2-1210", "2027-01-15")).toBe(220_000);
    expect(glIncome(asGlLines(r.lines), COA, "2027-01-01", "2027-01-31").totalRevenue).toBe(2_000_000);
  });

  it("uang muka yang TIDAK dibukukan buku kas (sebelum saldo awal akun): PPN tidak dikeluarkan dari 2-1210", () => {
    const bni = { id: "bni", name: "BNI", kind: "BANK" as const, openingBalance: 5_000_000, openingDate: "2026-12-15", coaAccountId: id("1-1120") };
    const inv = invoice({ id: "U2", date: "2027-02-01", tax: 110_000, lines: [{ net: 1_000_000, plans: [atIssue()] }] });
    const r = ok(base({ accounts: [...base().accounts, bni], invoices: [inv], payments: [payment("U2", "2026-12-10", 1_110_000, { id: "u2", accountId: "bni", vat: 110_000 })] }));
    expect(r.opening.advances).toEqual({ rows: [{ invoiceId: "U2", label: "INV-U2", settled: 1_110_000, vatBooked: 0 }], total: 1_110_000, vatBooked: 0 });
    expect(journal(r, "ACCRUAL_OPENING", "opening:advance")).toEqual({ "2-1310": -1_110_000, "3-2100": 1_110_000 });
  });
});

describe("R3c & kasus 01151 (riwayat lengkap, data murni yang sama dengan test integrasi case-01151-full-history)", () => {
  // BNI dibuka 9 Nov 2026 Rp10.000.000; S = 10 Nov 2026 (agar pembalik pra-pembukuan jatuh ≥ S).
  // 01151: invoice 6 Nov Rp19.500.000 (14.000.000 + transport 5.500.000); DP 4.500.000 bertanggal 7 Nov (SEBELUM saldo awal BNI) → dilewati buku kas;
  //        pelunasan 15.000.000 dicatat 10 Nov, DIBALIK 12 Nov (keduanya dihitung buku kas), dicatat ulang 12 Nov. BPJS Rp8.400 10 Nov.
  // X:     invoice 2 Nov Rp2.000.000; bayar 8 Nov (pra-pembukuan) lalu pembalik SALAH CATAT 11 Nov (excluded) → R3c Dr 1-1300 / Cr 3-2100.
  const start = "2026-11-10";
  const bni = { id: "bni", name: "Bank BNI", kind: "BANK" as const, openingBalance: 10_000_000, openingDate: "2026-11-09", coaAccountId: id("1-1120") };
  const inv01151 = invoice({ id: "01151", date: "2026-11-06", transport: 5_500_000, lines: [{ net: 14_000_000 }] });
  const invX = invoice({ id: "X", date: "2026-11-02", lines: [{ net: 2_000_000 }] });
  const input = base({
    startDate: start, accounts: [bni], invoices: [inv01151, invX],
    payments: [
      payment("01151", "2026-11-07", 4_500_000, { id: "dp", accountId: "bni" }),
      payment("01151", "2026-11-10", 15_000_000, { id: "p10", accountId: "bni" }),
      payment("01151", "2026-11-12", -15_000_000, { id: "r12", accountId: "bni" }),
      payment("01151", "2026-11-12", 15_000_000, { id: "p12", accountId: "bni" }),
      payment("X", "2026-11-08", 2_000_000, { id: "x8", accountId: "bni" }),
      payment("X", "2026-11-11", -2_000_000, { id: "x11", accountId: "bni", excluded: true }),
    ],
    entries: [{ id: "bpjs", date: "2026-11-10", createdAt: "2026-11-10T03:00:00Z", direction: "OUT", amount: 8_400, accountId: "bni", counterAccountId: id("6-1300"), description: "BPJS Kesehatan", entryType: "ENTRY" }],
  });

  it("saldo awal: piutang 01151 = 19.500.000 − DP 4.500.000 (riwayat, walau dilewati buku kas); X = 0 (bayar 8 Nov belum dibalik per S−1)", () => {
    const r = deriveAccrual(input);
    expect(r.opening.receivable.rows.map((x) => [x.invoiceId, x.receivable])).toEqual([["01151", 15_000_000], ["X", 0]]);
    expect(journal(r, "ACCRUAL_OPENING", "opening:transfer")).toEqual({ "1-1120": 10_000_000, "3-2100": -10_000_000 });
  });

  it("R3c: pembalik salah catat 11 Nov — sisi kas tetap dilewati, Dr 1-1300 / Cr 3-2100; piutang X pulih 2.000.000", () => {
    const r = deriveAccrual(input);
    expect(journal(r, "INVOICE_PAYMENT", "x11")).toEqual({ "1-1300": 2_000_000, "3-2100": -2_000_000 });
    expect(bal(r.lines, "1-1300", "2026-11-11")).toBe(2_000_000);
    expect(r.lines.find((l) => l.sourceId === "x11")!.description).toMatch(/salah catat/);
  });

  it("per tanggal 10–12 Nov: BNI akrual = buku kas (I-1, termasuk selisih +15 jt 10–11 Nov yang memang ada di buku kas); piutang 01151 lunas 12 Nov", () => {
    const r = deriveAccrual(input);
    const cash = { "2026-11-10": 25_000_000 - 8_400, "2026-11-11": 25_000_000 - 8_400, "2026-11-12": 25_000_000 - 8_400 } as const;
    for (const [d, v] of Object.entries(cash)) expect(bal(r.lines, "1-1120", d), d).toBe(v);
    expect(bal(r.lines, "1-1300", "2026-11-10")).toBe(0);
    expect(bal(r.lines, "1-1300", "2026-11-12")).toBe(2_000_000); // tinggal X
    expect(checkAccrualInvariants(input, r, ["2026-11-10", "2026-11-11", "2026-11-12", "2026-11-30"])).toEqual([]);
  });
});

describe("R10 & bentuk keluaran", () => {
  it("baris buku kas lain ≥ S identik (entri, transfer, saldo awal akun baru, jurnal manual); < S hanya lewat pindahan; tanpa invoice: laba sama persis", () => {
    const input = base({
      accounts: [...base().accounts, { id: "kas", name: "Kas", kind: "KAS", openingBalance: 300_000, openingDate: "2027-02-01", coaAccountId: id("1-1100") }],
      entries: [
        { id: "e0", date: "2026-12-01", createdAt: "2026-12-01T00:00:00Z", direction: "OUT", amount: 100_000, accountId: "bank", counterAccountId: id("6-1600"), description: "ATK Des", entryType: "ENTRY" },
        { id: "e1", date: "2027-01-10", createdAt: "2027-01-10T00:00:00Z", direction: "OUT", amount: 250_000, accountId: "bank", counterAccountId: id("6-1600"), description: "ATK", entryType: "ENTRY" },
        { id: "e2", date: "2027-01-12", createdAt: "2027-01-12T00:00:00Z", direction: "IN", amount: 5_000_000, accountId: "bank", counterAccountId: id("3-1100"), description: "Modal", entryType: "ENTRY" },
      ],
      transfers: [{ id: "t1", date: "2027-02-02", createdAt: "2027-02-02T00:00:00Z", fromId: "bank", toId: "kas", amount: 100_000, description: "Isi kas" }],
      manual: [{ id: "m1", label: "JU-000009", date: "2027-01-31", createdAt: "2027-01-31T00:00:00Z", description: "Peralatan", lines: [{ accountId: id("1-2100"), debit: 900_000, credit: 0, memo: "laptop" }, { accountId: id("3-1100"), debit: 0, credit: 900_000, memo: null }] }],
    });
    const r = ok(input);
    const cash = deriveLines(input).filter((l) => l.date >= S);
    expect(r.lines.filter((l) => l.source !== "ACCRUAL_OPENING")).toEqual(cash);
    expect(glIncome(asGlLines(r.lines), COA, S, "2027-12-31")).toEqual(glIncome(cash, COA, S, "2027-12-31"));
    expect(deriveAccrualLines(input)).toEqual(r.lines);
  });

  it("setiap jurnal seimbang; jurnal dikelompokkan per sumber (R1 dan R1b terpisah)", () => {
    const inv = invoice({ id: "Z", date: "2027-02-15", lines: [{ net: 1_000_000, plans: [atIssue()] }] });
    const r = ok(base({ invoices: [inv], payments: [payment("Z", "2027-02-01", 400_000, { id: "z1" })] }));
    const js = groupJournals(asGlLines(r.lines)).filter((j) => j.key.includes("Z"));
    expect(js.map((j) => j.key)).toEqual(["INVOICE_ISSUE:Z", "INVOICE_ISSUE:Z:uang-muka"]);
  });

  it("menolak masukan yang tidak mungkin: jadwal prabayar tanpa entri berlaku, nota kredit < S / < tanggal invoice / setelah batal / PPN tidak valid, pembayaran tanpa invoice terbit, akun sistem hilang", () => {
    const inv = invoice({ id: "V", date: "2027-02-01", cancel: "2027-03-01", lines: [{ net: 1_000 }] });
    expect(() => deriveAccrual({ ...base(), prepaidSchedules: [{ cashEntryId: "??", label: "X", versions: [], reversal: null }] })).toThrow(/tidak berlaku/); // R9 didukung sejak WP-08
    expect(() => deriveAccrual(base({ invoices: [inv], creditNotes: [creditNote("V", "2026-12-31", 10)] }))).toThrow(/sebelum buku akrual/);
    expect(() => deriveAccrual(base({ invoices: [inv], creditNotes: [creditNote("V", "2027-01-31", 10)] }))).toThrow(/sebelum invoicenya/);
    expect(() => deriveAccrual(base({ invoices: [inv], creditNotes: [creditNote("V", "2027-03-02", 10)] }))).toThrow(/setelah invoicenya dibatalkan/);
    expect(() => deriveAccrual(base({ invoices: [inv], creditNotes: [creditNote("V", "2027-02-02", 10, 11)] }))).toThrow(/tidak valid/);
    expect(() => deriveAccrual(base({ invoices: [inv], creditNotes: [creditNote("??", "2027-02-02", 10)] }))).toThrow(/tidak terbit/);
    expect(() => deriveAccrual(base({ payments: [payment("??", "2027-02-02", 10)] }))).toThrow(/tidak terbit/);
    expect(() => deriveAccrual(base({ invoices: [{ ...inv, items: [] }] }))).toThrow(/tidak memiliki baris/);
    expect(() => deriveAccrual(base({ coa: COA.filter((a) => a.code !== "2-1310") }))).toThrow(/2-1310/);
    expect(() => deriveAccrual(base({ coa: COA.filter((a) => a.code !== "2-1100") }))).toThrow(/2-1100/);
  });
});
