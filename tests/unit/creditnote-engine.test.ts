import { describe, expect, it } from "vitest";
import { deriveAccrual } from "@/lib/accounting/accrual/derive";
import { checkAccrualInvariants } from "@/lib/accounting/accrual/invariants";
import { invoiceSchedule } from "@/lib/accounting/accrual/schedule";
import { asGlLines, type AccrualCreditNote, type AccrualInput } from "@/lib/accounting/accrual/types";
import { glIncome } from "@/lib/accounting/ledger";
import { bal, base, checkDates, COA, creditNote, invoice, journal, payment, program } from "../helpers/accrual";
import { balanceAfterCredit, creditNoteRoom, creditNoteVat, refundCreditNote, refundMakesCreditNote } from "@/lib/accounting/credit-note";

/**
 * WP-05 (unit) — PEMBATALAN nota kredit di mesin akrual (keputusan pimpinan 7 Des 2026: jurnal balik bertanggal pembatalan; aslinya tetap di buku;
 * porsi yang kembali ditangguhkan diakui pada sisa hari program, atau langsung bila program sudah selesai) + fungsi murni nota kredit.
 * Setiap angka DIHITUNG TANGAN; setiap skenario lulus I-1…I-5 pada tanggal-tanggal kejadian dan akhir bulan.
 */
const ok = (input: AccrualInput, extra: string[] = []) => {
  const r = deriveAccrual(input);
  expect(checkAccrualInvariants(input, r, checkDates(extra, input.startDate, 14))).toEqual([]);
  return r;
};
const cancelled = (n: AccrualCreditNote, cancelDate: string): AccrualCreditNote => ({ ...n, cancelDate, cancelledAt: `${cancelDate}T03:00:00.000Z` });
const revenue = (r: ReturnType<typeof deriveAccrual>, from: string, to: string) => glIncome(asGlLines(r.lines), COA, from, to).totalRevenue;

describe("fungsi murni nota kredit", () => {
  it("sisa tagihan setelah nota kredit, batas nota kredit baru, PPN kumulatif (pola vatForPayment)", () => {
    // total 11.100.000 (PPN 1.100.000); dibayar 5.550.000 (PPN 550.000); NK lain 1.110.000 (PPN 110.000) → sisa 4.440.000
    const st = { total: 11_100_000, tax: 1_100_000, paid: 5_550_000, paidVat: 550_000, credited: 1_110_000, creditedVat: 110_000 };
    expect(balanceAfterCredit(st)).toBe(4_440_000);
    expect(creditNoteRoom(st)).toBe(4_440_000);
    expect(creditNoteRoom({ ...st, paid: 11_000_000 })).toBe(0); // tidak pernah negatif
    // NK 2.220.000: kumulatif 8.880.000 → ⌊8.880.000 × 1.100.000 / 11.100.000⌋ = 880.000 − 660.000 = 220.000
    expect(creditNoteVat(st, 2_220_000)).toBe(220_000);
    // NK penutup (seluruh sisa): PPN = sisa PPN persis (1.100.000 − 660.000 = 440.000)
    expect(creditNoteVat(st, 4_440_000)).toBe(440_000);
    // pembulatan: total 1.000.003, PPN 99.000, NK 1 → ⌊1×99.000/1.000.003⌋ = 0
    expect(creditNoteVat({ total: 1_000_003, tax: 99_000, paid: 0, paidVat: 0, credited: 0, creditedVat: 0 }, 1)).toBe(0);
    expect(creditNoteVat({ ...st, tax: 0 }, 1_000)).toBe(0);
  });

  it("nota kredit dari refund = cermin baris REFUND; hanya refund ≥ S dan ≥ tanggal invoice", () => {
    expect(refundCreditNote({ amount: -4_000_000, withholdingAmount: -100_000, vatAmount: -405_000 })).toEqual({ amount: 4_100_000, vat: 405_000 });
    expect(refundCreditNote({ amount: 0, withholdingAmount: -50_000, vatAmount: 0 })).toEqual({ amount: 50_000, vat: 0 });
    expect(refundMakesCreditNote("2027-02-10", "2027-02-01", "2027-01-01")).toBe(true);
    expect(refundMakesCreditNote("2027-01-31", "2027-02-01", "2027-01-01")).toBe(false); // pengembalian uang muka (sebelum tanggal invoice)
    expect(refundMakesCreditNote("2026-12-31", "2026-12-01", "2027-01-01")).toBe(false); // sebelum buku akrual dimulai
    expect(refundMakesCreditNote("2027-02-10", "2027-02-01", null)).toBe(false); // buku akrual belum aktif
  });
});

describe("pembatalan nota kredit (jurnal balik bertanggal pembatalan)", () => {
  const inv = (id: string, date: string, p: [string, string], tax = 330_000, net = 3_000_000) =>
    invoice({ id, date, tax, lines: [{ net, plans: [program(...p)] }] });

  it("dibatalkan SEBELUM program berjalan: cermin persis jurnal NK; aslinya tetap; pengakuan akhir bulan memakai DPP penuh", () => {
    // NK 20 Apr 1.110.000 (PPN 110.000): Dr 2-1210 110.000, Dr 2-1300 1.000.000 / Cr 1-1300 1.110.000.
    // Batal 25 Apr: Dr 1-1300 1.110.000 / Cr 2-1210 110.000, Cr 2-1300 1.000.000. 31 Mei: diakui 3.000.000 (bukan 2.000.000).
    const nk = cancelled(creditNote("A", "2027-04-20", 1_110_000, 110_000, "nka"), "2027-04-25");
    const r = ok(base({ invoices: [inv("A", "2027-04-01", ["2027-05-01", "2027-05-31"])], creditNotes: [nk] }), ["2027-04-20", "2027-04-25"]);
    expect(journal(r, "CREDIT_NOTE", "nka")).toEqual({ "2-1210": 110_000, "2-1300": 1_000_000, "1-1300": -1_110_000 });
    expect(journal(r, "CREDIT_NOTE", "nka:batal")).toEqual({ "1-1300": 1_110_000, "2-1210": -110_000, "2-1300": -1_000_000 });
    expect(r.lines.filter((l) => l.sourceId === "nka:batal").every((l) => l.date === "2027-04-25")).toBe(true);
    expect(journal(r, "REVENUE_RECOGNITION", "A@2027-05-31")).toEqual({ "2-1300": 3_000_000, "4-1100": -3_000_000 });
    expect(bal(r.lines, "1-1300", "2027-04-22")).toBe(2_220_000); // di antara terbit & batal: NK berlaku
    expect(bal(r.lines, "1-1300", "2027-05-31")).toBe(3_330_000);
    expect(bal(r.lines, "2-1210", "2027-05-31")).toBe(330_000);
    expect(bal(r.lines, "2-1300", "2027-05-31")).toBe(0);
  });

  it("dibatalkan SESUDAH program selesai (NK masuk 4-1900): jurnal balik mengkredit 4-1900 → pendapatan bulan batal naik", () => {
    // Program 1–10 Apr (diakui 3.000.000 pada 10 Apr — akhir program). NK 20 Apr → 4-1900 1.000.000. Batal 3 Mei → Cr 4-1900 1.000.000.
    const nk = cancelled(creditNote("B", "2027-04-20", 1_110_000, 110_000, "nkb"), "2027-05-03");
    const r = ok(base({ invoices: [inv("B", "2027-04-01", ["2027-04-01", "2027-04-10"])], creditNotes: [nk] }), ["2027-04-20", "2027-05-03"]);
    expect(journal(r, "CREDIT_NOTE", "nkb")).toEqual({ "2-1210": 110_000, "4-1900": 1_000_000, "1-1300": -1_110_000 });
    expect(journal(r, "CREDIT_NOTE", "nkb:batal")).toEqual({ "1-1300": 1_110_000, "2-1210": -110_000, "4-1900": -1_000_000 });
    expect(revenue(r, "2027-04-01", "2027-04-30")).toBe(2_000_000);
    expect(revenue(r, "2027-05-01", "2027-05-31")).toBe(1_000_000);
    expect(revenue(r, "2027-01-01", "2027-12-31")).toBe(3_000_000);
    expect(bal(r.lines, "2-1300", "2027-12-31")).toBe(0);
  });

  it("dibatalkan DI TENGAH program: porsi yang kembali ditangguhkan diakui pada sisa hari program (segmen berikutnya)", () => {
    // Program 1 Jun–31 Jul (61 hari), DPP 3.050.000, tanpa PPN. NK 10 Jun DPP 1.000.000 → 2-1300 (sisa 2.050.000).
    // Batal 20 Jun → sisa kembali 3.050.000. 30 Jun: ⌊3.050.000 × 30/61⌋ = 1.500.000; 31 Jul: 1.550.000 (segmen terakhir = sisa).
    const nk = cancelled(creditNote("C", "2027-06-10", 1_000_000, 0, "nkc"), "2027-06-20");
    const r = ok(base({ invoices: [inv("C", "2027-05-20", ["2027-06-01", "2027-07-31"], 0, 3_050_000)], creditNotes: [nk] }), ["2027-06-10", "2027-06-20"]);
    expect(journal(r, "CREDIT_NOTE", "nkc:batal")).toEqual({ "1-1300": 1_000_000, "2-1300": -1_000_000 });
    expect(journal(r, "REVENUE_RECOGNITION", "C@2027-06-30")).toEqual({ "2-1300": 1_500_000, "4-1100": -1_500_000 });
    expect(journal(r, "REVENUE_RECOGNITION", "C@2027-07-31")).toEqual({ "2-1300": 1_550_000, "4-1100": -1_550_000 });
    expect(revenue(r, "2027-01-01", "2027-12-31")).toBe(3_050_000);
  });

  it("NK masuk 2-1300 lalu dibatalkan SETELAH program selesai: porsi yang kembali langsung diakui pada tanggal batal", () => {
    // Program 1–30 Jun, DPP 3.000.000. NK 10 Jun DPP 1.000.000 → 2-1300. 30 Jun: diakui sisa 2.000.000. Batal 5 Jul: Cr 2-1300 1.000.000 lalu
    // tidak ada jadwal tertunda → diakui 1.000.000 pada 5 Jul (Dr 2-1300 / Cr 4-1100). Pendapatan Juli 1.000.000; total 3.000.000.
    const nk = cancelled(creditNote("D", "2027-06-10", 1_000_000, 0, "nkd"), "2027-07-05");
    const r = ok(base({ invoices: [inv("D", "2027-05-20", ["2027-06-01", "2027-06-30"], 0)], creditNotes: [nk] }), ["2027-06-10", "2027-07-05"]);
    expect(journal(r, "REVENUE_RECOGNITION", "D@2027-06-30")).toEqual({ "2-1300": 2_000_000, "4-1100": -2_000_000 });
    expect(journal(r, "CREDIT_NOTE", "nkd:batal")).toEqual({ "1-1300": 1_000_000, "2-1300": -1_000_000 });
    const july = r.lines.filter((l) => l.source === "REVENUE_RECOGNITION" && l.date === "2027-07-05");
    expect(july.reduce((a, l) => a + l.credit, 0)).toBe(1_000_000);
    expect(revenue(r, "2027-07-01", "2027-07-31")).toBe(1_000_000);
    expect(revenue(r, "2027-01-01", "2027-12-31")).toBe(3_000_000);
    expect(bal(r.lines, "2-1300", "2027-07-05")).toBe(0);
    // jadwal pendapatan: "dikurangi" bersih 0 setelah pembatalan
    const sched = invoiceSchedule(invoice({ id: "D", date: "2027-05-20", lines: [{ net: 3_000_000, plans: [program("2027-06-01", "2027-06-30")] }] }), "2027-01-01", "2027-12-31", [nk]);
    expect(sched.lines[0]!.entries.some((e) => e.kind === "CREDIT_NOTE_CANCEL" && e.amount === 1_000_000)).toBe(true);
  });

  it("refund penuh + NK otomatis lalu refund dibalik (NK batal bertanggal pembalikan) = seolah tidak pernah ada refund", () => {
    // Program 1–28 Feb, DPP 5.000.000. Bayar 5 Feb. 10 Feb refund penuh + NK 5.000.000 (2-1300 4.821.429 / 4-1900 178.571).
    // 15 Feb refund dibalik + NK batal: cermin. 28 Feb: sisa ditangguhkan 4.821.429 diakui. Pendapatan 5.000.000; piutang 0.
    const i = invoice({ id: "R", date: "2027-02-01", lines: [{ net: 5_000_000, plans: [program("2027-02-01", "2027-02-28")] }] });
    const nk = cancelled(creditNote("R", "2027-02-10", 5_000_000, 0, "rnk"), "2027-02-15");
    const r = ok(base({
      invoices: [i], creditNotes: [nk],
      payments: [payment("R", "2027-02-05", 5_000_000, { id: "rp" }), payment("R", "2027-02-10", -5_000_000, { id: "rrf", kind: "REFUND" }), payment("R", "2027-02-15", 5_000_000, { id: "rrv", kind: "REFUND_REVERSAL" })],
    }), ["2027-02-05", "2027-02-10", "2027-02-15"]);
    expect(journal(r, "CREDIT_NOTE", "rnk:batal")).toEqual({ "1-1300": 5_000_000, "2-1300": -4_821_429, "4-1900": -178_571 });
    expect(bal(r.lines, "1-1300", "2027-02-28")).toBe(0);
    expect(revenue(r, "2027-02-01", "2027-02-28")).toBe(5_000_000);
  });

  it("batal invoice setelah NK (R5 hanya membalik sisa) dan setelah NK yang sudah dibatalkan (R5 membalik penuh)", () => {
    // NK 1.110.000 berlaku → batal invoice 25 Apr: piutang tersisa 2.220.000, PPN 220.000, ditangguhkan 2.000.000.
    const i1 = invoice({ id: "X", date: "2027-04-01", cancel: "2027-04-25", tax: 330_000, lines: [{ net: 3_000_000, plans: [program("2027-05-01", "2027-05-31")] }] });
    const r1 = ok(base({ invoices: [i1], creditNotes: [creditNote("X", "2027-04-20", 1_110_000, 110_000, "nkx")] }), ["2027-04-20"]);
    expect(journal(r1, "INVOICE_CANCEL", "X")).toEqual({ "1-1300": -2_220_000, "2-1210": 220_000, "2-1300": 2_000_000 });
    // NK dibatalkan 22 Apr lalu invoice batal 25 Apr: R5 membalik penuh 3.330.000.
    const i2 = { ...i1, id: "Y", label: "INV-Y", items: i1.items.map((it) => ({ ...it, id: "Y-1" })) };
    const r2 = ok(base({ invoices: [i2], creditNotes: [cancelled(creditNote("Y", "2027-04-20", 1_110_000, 110_000, "nky"), "2027-04-22")] }), ["2027-04-20", "2027-04-22"]);
    expect(journal(r2, "INVOICE_CANCEL", "Y")).toEqual({ "1-1300": -3_330_000, "2-1210": 330_000, "2-1300": 3_000_000 });
  });

  it("hari yang sama: batal lalu terbit ulang (koreksi) diproses menurut waktu sebenarnya — NK baru memakai 2-1300 yang dipulihkan pembatalan", () => {
    // Program 1 Jun–31 Jul, DPP 3.050.000 tanpa PPN. NK1 10 Jun penuh → seluruhnya dari 2-1300. 15 Jun 02:00Z NK1 dibatalkan (2-1300 pulih 3.050.000),
    // 15 Jun 03:00Z NK2 penuh terbit → seluruhnya dari 2-1300 lagi (bukan 4-1900). Pendapatan Juni & Juli = 0.
    const i = invoice({ id: "C", date: "2027-05-20", lines: [{ net: 3_050_000, plans: [program("2027-06-01", "2027-07-31")] }] });
    const nk1 = { ...creditNote("C", "2027-06-10", 3_050_000, 0, "c1"), cancelDate: "2027-06-15", cancelledAt: "2027-06-15T02:00:00.000Z" };
    const nk2 = { ...creditNote("C", "2027-06-15", 3_050_000, 0, "c2"), createdAt: "2027-06-15T03:00:00.000Z" };
    const r = ok(base({ invoices: [i], creditNotes: [nk1, nk2] }), ["2027-06-10", "2027-06-15"]);
    expect(journal(r, "CREDIT_NOTE", "c2")).toEqual({ "2-1300": 3_050_000, "1-1300": -3_050_000 });
    expect(revenue(r, "2027-06-01", "2027-06-30")).toBe(0);
    expect(revenue(r, "2027-07-01", "2027-07-31")).toBe(0);
    const order = r.lines.filter((l) => l.date === "2027-06-15" && l.source === "CREDIT_NOTE").map((l) => l.sourceId);
    expect(order.indexOf("c1:batal")).toBeLessThan(order.indexOf("c2")); // buku jurnal: pembatalan tampil sebelum NK pengganti

    // Urutan sebaliknya (NK2 terbit 01:00Z, baru NK1 dibatalkan 02:00Z): NK2 → 4-1900 (2-1300 masih habis); pembatalan memulihkan 2-1300 yang diakui
    // pada akhir bulan sisa program. Total pendapatan Jun–Jul tetap 0 (−3.050.000 kontra + 3.050.000 diakui).
    const r2 = ok(base({ invoices: [i], creditNotes: [nk1, { ...nk2, createdAt: "2027-06-15T01:00:00.000Z" }] }), ["2027-06-10", "2027-06-15"]);
    expect(journal(r2, "CREDIT_NOTE", "c2")).toEqual({ "4-1900": 3_050_000, "1-1300": -3_050_000 });
    expect(revenue(r2, "2027-06-01", "2027-07-31")).toBe(0);
  });

  it("hari yang sama setelah program selesai: batal lalu terbit ulang → tidak ada pengakuan bruto (flush di akhir hari = 0)", () => {
    const i = invoice({ id: "E", date: "2027-03-01", lines: [{ net: 1_000_000, plans: [program("2027-03-01", "2027-03-31")] }] });
    const nk1 = { ...creditNote("E", "2027-04-05", 400_000, 0, "e1"), cancelDate: "2027-04-10", cancelledAt: "2027-04-10T02:00:00.000Z" };
    const nk2 = { ...creditNote("E", "2027-04-10", 400_000, 0, "e2"), createdAt: "2027-04-10T03:00:00.000Z" };
    const r = ok(base({ invoices: [i], creditNotes: [nk1, nk2] }), ["2027-04-05", "2027-04-10"]);
    // program selesai → NK1 & NK2 seluruhnya 4-1900; pembatalan NK1 mengembalikan 4-1900; tidak ada 2-1300 yang tersisa untuk diakui
    expect(journal(r, "CREDIT_NOTE", "e2")).toEqual({ "4-1900": 400_000, "1-1300": -400_000 });
    expect(revenue(r, "2027-04-01", "2027-04-30")).toBe(-400_000); // −400.000 (NK1) + 400.000 (batal) − 400.000 (NK2)
    expect(r.lines.some((l) => l.source === "REVENUE_RECOGNITION" && l.date.startsWith("2027-04"))).toBe(false);
  });

  it("menolak urutan yang tidak mungkin: batal sebelum terbit, batal setelah invoicenya batal", () => {
    const i = inv("Z", "2027-04-01", ["2027-05-01", "2027-05-31"]);
    expect(() => deriveAccrual(base({ invoices: [i], creditNotes: [cancelled(creditNote("Z", "2027-04-20", 100, 0, "z1"), "2027-04-19")] }))).toThrow(/dibatalkan sebelum tanggal terbitnya/);
    const ic = { ...i, cancelDate: "2027-04-21" };
    expect(() => deriveAccrual(base({ invoices: [ic], creditNotes: [cancelled(creditNote("Z", "2027-04-20", 100, 0, "z2"), "2027-04-22")] }))).toThrow(/setelah invoicenya dibatalkan/);
  });
});
