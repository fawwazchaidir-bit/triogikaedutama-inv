import { describe, expect, it } from "vitest";
import { contraNote } from "@/lib/accounting/accrual/dashboard";
import { formatRupiah } from "@/lib/finance/money";

/** R6-B6 (audit PR #6 A-13): keterangan tile "Pendapatan Diakui" mengikuti arah mutasi 4-1900. */
describe("R6-B6 keterangan pengurang pendapatan di tile dashboard", () => {
  const R = (n: number) => formatRupiah(n, "PLAIN");
  it("4-1900 > 0 → sudah dikurangi; < 0 → termasuk pemulihan (nilai positif); 0 → tanpa keterangan", () => {
    expect(contraNote(1_000_000, R)).toBe("sudah dikurangi nota kredit/pembatalan Rp 1.000.000");
    expect(contraNote(-250_000, R)).toBe("termasuk pemulihan nota kredit/pembatalan Rp 250.000");
    expect(contraNote(0, R)).toBe("");
  });
});
