import { describe, expect, it } from "vitest";
import { PKP_THRESHOLD, PKP_WARN_AT, omzetIndicator, pkpChangeAt, salesSourceOf } from "@/lib/finance/pkp";

/** LMS-F7 (#129): fungsi murni saklar PKP dan indikator omzet — angka hitung tangan. */
describe("indikator omzet vs Rp4,8 M (hitung tangan)", () => {
  it("batas dan titik peringatan 80% = Rp3.840.000.000", () => {
    expect(PKP_THRESHOLD).toBe(4_800_000_000);
    expect(PKP_WARN_AT).toBe(3_840_000_000);
  });
  it.each([
    [0, 0, "normal", 4_800_000_000],
    [-5, 0, "normal", 4_800_000_005],
    [480_000, 1, "normal", 4_799_520_000],
    [479_999, 0, "normal", 4_799_520_001],
    [3_839_999_999, 7_999, "normal", 960_000_001],
    [3_840_000_000, 8_000, "warning", 960_000_000],
    [4_799_999_999, 9_999, "warning", 1],
    [4_800_000_000, 10_000, "over", 0],
    [6_000_000_000, 12_500, "over", 0],
  ] as const)("omzet %d → %d bps, %s, sisa %d", (amount, bps, level, remaining) => {
    const r = omzetIndicator(amount);
    expect(r).toMatchObject({ bps, level, threshold: PKP_THRESHOLD, warnAt: PKP_WARN_AT });
    expect(r.remaining).toBe(Math.max(PKP_THRESHOLD - Math.trunc(amount), 0));
    expect(remaining).toBe(r.remaining);
  });
});

describe("status PKP pada tanggal (saklar manual, tanggal berlaku)", () => {
  const ch = [
    { seq: 1, isPkp: true, effectiveDate: "2027-07-01" },
    { seq: 2, isPkp: false, effectiveDate: "2027-03-01" },
    { seq: 3, isPkp: false, effectiveDate: "2027-07-01" }, // koreksi di tanggal yang sama: seq terbesar menang
    { seq: 4, isPkp: true, effectiveDate: "2027-09-15" },
  ];
  it.each([
    ["2027-02-28", null],
    ["2027-03-01", 2],
    ["2027-06-30", 2],
    ["2027-07-01", 3],
    ["2027-09-14", 3],
    ["2027-09-15", 4],
    ["2030-01-01", 4],
  ] as const)("%s → perubahan #%s", (date, seq) => {
    expect(pkpChangeAt(ch, date)?.seq ?? null).toBe(seq);
  });
  it("urutan masukan tidak berpengaruh", () => {
    expect(pkpChangeAt([...ch].reverse(), "2027-07-01")?.seq).toBe(3);
    expect(pkpChangeAt([], "2027-07-01")).toBeNull();
  });
});

describe("asal penjualan", () => {
  it("web-utama → web, lms-checkout → lms, lainnya/null → manual", () => {
    expect(salesSourceOf("web-utama")).toBe("web");
    expect(salesSourceOf("lms-checkout")).toBe("lms");
    expect(salesSourceOf(null)).toBe("manual");
    expect(salesSourceOf("portal")).toBe("manual");
  });
});
