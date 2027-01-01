import { describe, expect, it } from "vitest";
import { testYear } from "../helpers/dates";

/** Helper tanggal uji (bom waktu 1 Jan 2027): murni, jadi dapat dicoba pada tanggal apa pun tanpa menyentuh jam. */
describe("testYear: tahun dasar tes integrasi yang tidak bergantung kapan tes dijalankan", () => {
  it("awal tahun → tahun lalu; tanggal batas sendiri harus SUDAH lewat (ketat), jadi tahun berjalan baru mulai 1 Feb", () => {
    expect(testYear("2027-01-01")).toBe(2026); // kasus yang merahkan CI pada 1 Jan 2027
    expect(testYear("2027-01-15")).toBe(2026);
    expect(testYear("2027-01-30")).toBe(2026);
    expect(testYear("2027-01-31")).toBe(2026); // hari batas: periode yang berakhir 31 Jan belum "lampau" (tidak mencakup hari ini bila ia sudah lewat)
    expect(testYear("2027-02-01")).toBe(2027);
    expect(testYear("2027-12-31")).toBe(2027);
    expect(testYear("2028-02-29")).toBe(2028); // tahun kabisat
  });

  it("batas kustom: tes yang memakai Februari/Mei menunggu tanggal itu lewat", () => {
    expect(testYear("2027-02-28", "02-28")).toBe(2026);
    expect(testYear("2027-03-01", "02-28")).toBe(2027);
    expect(testYear("2027-05-01", "05-01")).toBe(2026);
    expect(testYear("2027-05-02", "05-01")).toBe(2027);
    expect(testYear("2027-12-31", "12-31")).toBe(2026);
    expect(testYear("2028-01-01", "12-31")).toBe(2027);
  });

  it("tahun kabisat: 29 Feb 2028 ada dan diterima; batas 02-28 sudah lewat pada 29 Feb", () => {
    expect(testYear("2028-02-29", "02-28")).toBe(2028);
    expect(testYear("2028-02-28", "02-28")).toBe(2027);
    expect(testYear("2028-03-01", "02-29")).toBe(2028);
  });

  it("tanggal dasar tidak pernah di masa depan/sama dengan hari ini, dan selisih tahun paling banyak satu", () => {
    for (const today of ["2026-12-24", "2027-01-01", "2027-01-31", "2027-02-01", "2027-03-01", "2027-06-15", "2027-12-31", "2028-01-01", "2028-02-29"]) {
      for (const md of ["01-31", "02-28", "03-31", "05-01", "12-31"]) {
        const y = testYear(today, md);
        expect(`${y}-${md}` < today, `${today} / ${md}`).toBe(true);
        expect(Number(today.slice(0, 4)) - y).toBeLessThanOrEqual(1);
        // minimal: tahun berjalan dipakai segera setelah tanggal batasnya lewat (tidak menunda lebih dari yang perlu)
        if (y === Number(today.slice(0, 4)) - 1) expect(`${today.slice(0, 4)}-${md}` < today, `${today} / ${md} (tunda tanpa alasan)`).toBe(false);
      }
    }
  });

  it("masukan salah ditolak (bukan diam-diam menghasilkan tahun keliru)", () => {
    expect(() => testYear("2027-1-1")).toThrow(/tidak valid/);
    expect(() => testYear("2027-13-45")).toThrow(/tidak valid/);
    expect(() => testYear("2027-02-30")).toThrow(/tidak valid/);
    expect(() => testYear("2027-01-01", "1-31")).toThrow(/MM-DD/);
    expect(() => testYear("2027-01-01", "13-99")).toThrow(/kalender/);
    expect(() => testYear("2027-01-01", "02-30")).toThrow(/kalender/);
    expect(() => testYear("2027-01-01", "04-31")).toThrow(/kalender/);
  });
});
