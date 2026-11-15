import { describe, expect, it } from "vitest";
import { DIFF_LINK_TEXT, paymentCashLines } from "@/lib/dashboard-payment-lines";

const R = (v: number) => `Rp ${v.toLocaleString("id-ID")}`;
const tile = (over: Partial<Parameters<typeof paymentCashLines>[0]> = {}) => ({ countedAmount: 19_500_000, difference: 8_999_000, notCounted: { beforeOpening: 28_499_000, noAccount: 0, skippedReversal: -19_500_000 }, ...over });

describe("tile Pembayaran Invoice: baris tambahan (tampilan dirapikan, hitungan sama)", () => {
  it("tanpa selisih → hanya satu baris 'dihitung sebagai kas', tanpa tautan", () => {
    const lines = paymentCashLines(tile({ difference: 0, notCounted: { beforeOpening: 0, noAccount: 0, skippedReversal: 0 } }), 19_500_000, R);
    expect(lines).toHaveLength(1);
    expect(lines[0]).toEqual({ text: "Dihitung sebagai kas di buku: Rp 19.500.000 (pembayaran invoice saja)" });
  });

  it("ada selisih → satu tautan 'Lihat selisih' (kuning); angka & sebab TIDAK lagi dicetak panjang di kartu, tetapi tersedia utuh sebagai penjelasan (tooltip/pembaca layar)", () => {
    const lines = paymentCashLines(tile(), 28_499_000, R);
    expect(lines).toHaveLength(2);
    expect(lines[0]!.text).toBe("Dihitung sebagai kas di buku: Rp 19.500.000 (pembayaran invoice saja)"); // angka buku tidak berubah
    const link = lines[1]!;
    expect(link).toMatchObject({ text: DIFF_LINK_TEXT, warn: true, link: true });
    expect(link.text).toBe("Lihat selisih");
    expect(link.text).not.toMatch(/Rp|\d/);
    // penjelasan lengkap SAMA dengan teks lama (hitungan tidak berubah)
    expect(link.detail).toBe("Beda Rp 8.999.000 dari riwayat Rp 28.499.000: sebelum saldo awal akun Rp 28.499.000; pembalikan salah catat dilewati Rp -19.500.000. Rincian di Rekap Pembayaran.");
  });

  it("sebab yang nol tidak disebut; semua sebab disebut bila ada", () => {
    const only = paymentCashLines(tile({ difference: 1_250_000, notCounted: { beforeOpening: 0, noAccount: 1_250_000, skippedReversal: 0 } }), 2_000_000, R)[1]!.detail!;
    expect(only).toBe("Beda Rp 1.250.000 dari riwayat Rp 2.000.000: belum berakun Rp 1.250.000. Rincian di Rekap Pembayaran.");
    const all = paymentCashLines(tile({ notCounted: { beforeOpening: 1, noAccount: 2, skippedReversal: 3 } }), 10, R)[1]!.detail!;
    expect(all).toContain("sebelum saldo awal akun Rp 1; belum berakun Rp 2; pembalikan salah catat dilewati Rp 3");
  });

  it("selisih negatif tetap memunculkan tautan (≠ 0)", () => {
    expect(paymentCashLines(tile({ difference: -500_000 }), 1, R).some((l) => l.link)).toBe(true);
  });
});
