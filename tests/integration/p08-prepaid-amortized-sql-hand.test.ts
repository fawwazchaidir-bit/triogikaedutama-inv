import { afterAll, describe, expect, it } from "vitest";
import { prisma } from "@/server/db";

/**
 * P-08 (audit P0): fungsi SQL `prepaid_amortized_calc` (migrasi 20261215000000) diuji terhadap kasus HITUNG TANGAN berangka literal — oracle
 * independen dari mesin TypeScript (fuzz lama membandingkan SQL dengan mesin). Rumus segmen §5.1: ⌊sisa × hariSegmen / sisaHari⌋, segmen terakhir
 * mengambil sisa, segmen dipotong akhir bulan dan S−1. Hasil = bagian yang SUDAH dibebankan sebelum `at`.
 *
 * Sifat konservatif (didokumentasikan): fungsi SQL mengabaikan pembalikan entri kas, sehingga "sudah dibebankan" menurut SQL ≥ menurut mesin.
 * Pagar nominal yang memakainya (nominal baru ≥ sudah dibebankan) karenanya lebih ketat daripada mesin — tidak pernah lebih longgar.
 * Fungsi IMMUTABLE tanpa tabel: tidak perlu mengosongkan database.
 */
type V = { seq: number; coverageStart: string; coverageEnd: string; amount: number; effectiveFrom: string };
const v = (seq: number, cs: string, ce: string, amount: number, eff: string): V => ({ seq, coverageStart: cs, coverageEnd: ce, amount, effectiveFrom: eff });
const calc = async (entry: string, start: string | null, versions: V[], at: string) =>
  Number((await prisma.$queryRawUnsafe<{ r: bigint }[]>(`SELECT prepaid_amortized_calc($1::date, $2::date, $3::jsonb, $4::date) AS r`, entry, start, JSON.stringify(versions), at))[0]!.r);

afterAll(async () => { await prisma.$disconnect(); });

const H1 = [v(1, "2026-10-01", "2026-12-29", 9_000_000, "2026-10-01")]; // 90 hari manfaat

describe("P-08 prepaid_amortized_calc — kasus hitung tangan", () => {
  it("H1: 9 jt untuk 1 Okt–29 Des — catch-up 100.000; Okt 3.000.000; Nov 3.000.000; Des (terakhir) 2.900.000", async () => {
    // catch-up ⌊9.000.000×1/90⌋ = 100.000; Okt ⌊8.900.000×30/89⌋ = 3.000.000; Nov ⌊5.900.000×30/59⌋ = 3.000.000; Des sisa 2.900.000
    const at = { "2026-10-01": 0, "2026-10-02": 100_000, "2026-11-01": 3_100_000, "2026-12-29": 6_100_000, "2026-12-30": 9_000_000 };
    for (const [d, want] of Object.entries(at)) expect(await calc("2026-10-01", null, H1, d), d).toBe(want);
  });

  it("H2: 1 jt untuk 15 Nov–14 Jan (61 hari): catch-up 16.393; Nov 245.901; Des 508.197; Jan 229.509", async () => {
    const vs = [v(1, "2026-11-15", "2027-01-14", 1_000_000, "2026-11-15")];
    // ⌊1.000.000×1/61⌋ = 16.393; ⌊983.607×15/60⌋ = 245.901; ⌊737.706×31/45⌋ = 508.197; sisa 229.509
    expect(await calc("2026-11-15", null, vs, "2026-12-01")).toBe(16_393 + 245_901);
    expect(await calc("2026-11-15", null, vs, "2027-01-01")).toBe(16_393 + 245_901 + 508_197);
    expect(await calc("2026-11-15", null, vs, "2027-01-15")).toBe(1_000_000);
  });

  it("H3: segmen dipotong pada S−1 (S = 16 Okt) dibanding tanpa S", async () => {
    const vs = [v(1, "2026-10-01", "2026-10-31", 1_000_000, "2026-10-01")];
    // catch-up ⌊1.000.000×1/31⌋ = 32.258; segmen 2–15 Okt ⌊967.742×14/30⌋ = 451.612
    expect(await calc("2026-10-01", "2026-10-16", vs, "2026-10-16")).toBe(32_258 + 451_612);
    expect(await calc("2026-10-01", "2026-10-16", vs, "2026-10-31")).toBe(32_258 + 451_612);
    expect(await calc("2026-10-01", "2026-10-16", vs, "2026-11-01")).toBe(1_000_000);
    expect(await calc("2026-10-01", null, vs, "2026-10-16")).toBe(32_258);
  });

  it("H4: nominal dinaikkan ke 12 jt berlaku 1 Nov — selisih disebar atas sisa hari", async () => {
    const vs = [...H1, v(2, "2026-10-01", "2026-12-29", 12_000_000, "2026-11-01")];
    expect(await calc("2026-10-01", null, vs, "2026-11-01")).toBe(3_100_000); // versi 2 belum berlaku sebelum 1 Nov
    // sisa 5.900.000 + 3.000.000 = 8.900.000; Nov ⌊8.900.000×30/59⌋ = 4.525.423 → sisa 4.374.577; sudah dibebankan 12.000.000 − 4.374.577
    expect(await calc("2026-10-01", null, vs, "2026-12-01")).toBe(12_000_000 - (8_900_000 - 4_525_423));
  });

  it("H5: nominal diturunkan di bawah yang sudah dibebankan → sisa dibatasi 0 (perlakuan aman)", async () => {
    const vs = [...H1, v(2, "2026-10-01", "2026-12-29", 2_000_000, "2026-11-01")];
    expect(await calc("2026-10-01", null, vs, "2026-11-02")).toBe(2_000_000);
    expect(await calc("2026-10-01", null, vs, "2026-12-30")).toBe(2_000_000);
  });

  it("H6: manfaat berakhir sebelum/tepat pada tanggal entri → dibebankan seluruhnya", async () => {
    expect(await calc("2026-10-10", null, [v(1, "2026-09-01", "2026-09-30", 500_000, "2026-10-10")], "2026-10-10")).toBe(0);
    expect(await calc("2026-10-10", null, [v(1, "2026-09-01", "2026-09-30", 500_000, "2026-10-10")], "2026-10-11")).toBe(500_000);
    expect(await calc("2026-10-10", null, [v(1, "2026-10-01", "2026-10-10", 500_000, "2026-10-10")], "2026-10-11")).toBe(500_000);
  });

  it("H7: manfaat dimulai sesudah tanggal entri → belum ada beban sampai manfaat dimulai", async () => {
    const vs = [v(1, "2026-11-01", "2026-11-30", 3_000_000, "2026-10-01")];
    // segmen 1–30 Nov diakui pada akhir segmen (30 Nov) → sebelum 30 Nov belum ada yang dibebankan
    expect(await calc("2026-10-01", null, vs, "2026-11-30")).toBe(0);
    expect(await calc("2026-10-01", null, vs, "2026-12-01")).toBe(3_000_000);
  });

  it("H8: dua perubahan berlaku pada hari yang sama → seq TERBESAR yang dipakai", async () => {
    const vs = [...H1, v(2, "2026-10-01", "2026-12-29", 12_000_000, "2026-11-01"), v(3, "2026-10-01", "2026-12-29", 10_000_000, "2026-11-01")];
    // sisa 5.900.000 + 1.000.000 = 6.900.000; Nov ⌊6.900.000×30/59⌋ = 3.508.474 → sisa 3.391.526
    expect(await calc("2026-10-01", null, vs, "2026-12-01")).toBe(10_000_000 - (6_900_000 - 3_508_474));
  });

  it("H9: perubahan setelah manfaat berakhir → selisih dibebankan pada tanggal perubahan", async () => {
    const vs = [v(1, "2026-10-01", "2026-10-31", 3_100_000, "2026-10-01"), v(2, "2026-10-01", "2026-10-31", 4_000_000, "2026-11-15")];
    expect(await calc("2026-10-01", null, vs, "2026-11-15")).toBe(3_100_000);
    expect(await calc("2026-10-01", null, vs, "2026-11-16")).toBe(4_000_000);
  });
});
