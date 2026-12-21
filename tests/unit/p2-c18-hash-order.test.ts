import { createHash } from "node:crypto";
import { describe, expect, it } from "vitest";
import { byCode, hashTb } from "@/server/services/period-hash";

/**
 * P2 C-18: hashTb mengurutkan kode akun menurut code unit (tanpa locale). Untuk kode berformat d-dddd hasilnya IDENTIK dengan rumus lama
 * (`localeCompare`), sehingga hash foto penutupan kas, foto akrual, dan foto saldo awal yang sudah tersimpan tetap cocok.
 */
const legacy = (asOf: string, rows: { code: string; net: number }[]) =>
  createHash("sha256").update(JSON.stringify({ asOf, rows: [...rows].sort((a, b) => a.code.localeCompare(b.code)).map((r) => [r.code, r.net]) })).digest("hex");

const codes: string[] = [];
for (let g = 1; g <= 9; g++) for (let n = 0; n <= 9999; n += 37) codes.push(`${g}-${String(n).padStart(4, "0")}`);

describe("C-18 urutan hash tanpa locale", () => {
  it("byCode = urutan localeCompare untuk semua kode d-dddd (sampel ±2.400 kode, diacak)", () => {
    const shuffled = [...codes].sort((a, b) => (a.charCodeAt(5) * 7 + a.charCodeAt(2)) % 11 - (b.charCodeAt(5) * 7 + b.charCodeAt(2)) % 11);
    expect([...shuffled].sort(byCode)).toEqual([...shuffled].sort((a, b) => a.localeCompare(b)));
  });
  it("hashTb identik dengan rumus lama untuk bagan akun berformat d-dddd", () => {
    const rows = ["6-1200", "1-1100", "4-1100", "1-1300", "2-1210", "3-2100", "1-1200", "5-1100", "2-1100", "1-1410"].map((code, i) => ({ code, net: (i - 4) * 1_234_567 }));
    expect(hashTb("2026-12-31", rows)).toBe(legacy("2026-12-31", rows));
  });
  it("tidak bergantung locale: huruf besar/kecil & tanda baca diurutkan menurut code unit", () => {
    expect(["b", "B", "a", "A", "1-1000", "1_1000"].sort(byCode)).toEqual(["1-1000", "1_1000", "A", "B", "a", "b"]);
    expect(byCode("x", "x")).toBe(0);
  });
});
