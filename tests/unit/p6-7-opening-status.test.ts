import { describe, expect, it } from "vitest";
import { openingPreviewStatus } from "@/lib/accounting/accrual/opening-status";

/** P6-7 (audit 21 Des): Staf (hanya-baca) tidak melihat ajakan mengunci saldo awal akrual; FM/Admin tetap melihatnya. */
describe("teks status pratinjau saldo awal akrual", () => {
  it("FM/Admin: ajakan mengunci saat semua syarat terpenuhi, jumlah syarat tersisa bila belum", () => {
    expect(openingPreviewStatus(0, true)).toBe("Semua syarat terpenuhi; saldo awal dapat dikunci.");
    expect(openingPreviewStatus(2, true)).toBe("Tombol kunci aktif setelah 2 syarat di bagian 9 terpenuhi.");
  });

  it("hanya-baca: status syarat tanpa ajakan mengunci maupun tombol", () => {
    for (const n of [0, 1, 3]) expect(openingPreviewStatus(n, false)).not.toMatch(/dikunci|Tombol kunci/);
    expect(openingPreviewStatus(0, false)).toBe("Semua syarat di bagian 9 terpenuhi.");
    expect(openingPreviewStatus(3, false)).toBe("3 syarat di bagian 9 belum terpenuhi.");
  });
});
