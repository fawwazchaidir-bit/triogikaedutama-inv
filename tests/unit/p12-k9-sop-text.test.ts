import { describe, expect, it } from "vitest";
import { k9SopText } from "@/server/services/accrual-opening";

/** P-12 (audit P0): teks SOP K-9 di wizard saldo awal — "pada atau sesudah" S (pembalik bertanggal tepat S juga koreksi saldo awal). */
describe("P-12 teks SOP K-9", () => {
  it("S = 1 Jan 2027: kalimat persis", () => {
    expect(k9SopText("2027-01-01")).toBe("Koreksi atas jurnal ini sebaiknya diselesaikan sebelum tutup buku Desember 2026. Pembalikan pada atau sesudah 1 Januari 2027 dicatat sebagai koreksi saldo awal di buku akrual.");
  });
  it("turunan S lain: bulan tutup buku = bulan sebelum S", () => {
    expect(k9SopText("2026-10-01")).toMatch(/sebelum tutup buku September 2026\. Pembalikan pada atau sesudah 1 Oktober 2026 /);
    expect(k9SopText("2026-10-01")).not.toMatch(/Pembalikan sesudah/);
  });
});
