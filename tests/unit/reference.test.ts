import { describe, expect, it } from "vitest";
import { refKey } from "@/lib/finance/reference";

describe("refKey — kunci pembanding referensi/NTPN", () => {
  it("huruf besar-kecil, spasi (di tengah juga), tanda hubung, titik, garis miring diabaikan", () => {
    for (const v of ["ABC123", "abc123", "ABC 123", " A B C 1 2 3 ", "abc-123", "A.B.C/123", "ABC\t123", "ABC　123", "ＡＢＣ１２３"]) expect(refKey(v), v).toBe("abc123");
  });
  it("kosong / hanya tanda baca = kosong; angka & huruf berbeda tetap berbeda", () => {
    expect(refKey(null)).toBe(""); expect(refKey(undefined)).toBe(""); expect(refKey("  ---  ")).toBe("");
    expect(refKey("ABC123")).not.toBe(refKey("ABC124"));
    expect(refKey("NTPN-2026-09-000123")).toBe("ntpn202609000123");
  });
  it("huruf non-ASCII dipertahankan (tidak terhapus semua)", () => { expect(refKey("Café 12")).toBe("café12"); });
});
