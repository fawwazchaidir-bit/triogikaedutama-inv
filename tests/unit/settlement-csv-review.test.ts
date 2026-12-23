import { describe, expect, it } from "vitest";
import { SETTLEMENT_MAX_CHARS, clipText, echo, parseSettlementCsv } from "@/lib/integration/settlement-csv";

/**
 * Tahap R (review adversarial independen PR #7): berkas settlement berbahaya/aneh tidak boleh menahan server atau membuat impor gagal 500.
 */
const LONE = /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/;

describe("R-1: pemotongan teks tidak membelah pasangan surrogate", () => {
  it("clipText: batas jatuh di tengah emoji → separuh depan dibuang; selain itu persis slice biasa", () => {
    expect(clipText("abc😀def", 4)).toBe("abc"); // karakter ke-4 = separuh depan emoji
    expect(clipText("abc😀def", 5)).toBe("abc😀");
    expect(clipText("abcdef", 4)).toBe("abcd");
    expect(clipText("abc", 10)).toBe("abc");
    expect(clipText("", 3)).toBe("");
  });

  it("echo (kutipan di pesan galat): tidak pernah mengeluarkan separuh pasangan, di setiap posisi potong", () => {
    for (let pad = 0; pad < 6; pad++) {
      const raw = `${"7".repeat(36 + pad)}😀😀 sisa`;
      expect(LONE.test(echo(raw, 40)), `pad ${pad}`).toBe(false);
    }
  });

  it("sel label (status, jenis pembayaran, fraud) yang melewati 60 karakter dengan emoji di batas: tersimpan tanpa separuh pasangan", () => {
    const status = `${"a".repeat(59)}😀`;
    const r = parseSettlementCsv(`Order ID,Gross Amount,Status,Payment Type,Fraud Status\nA1,1000,${status},${status},${status}\n`);
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    const row = r.rows[0]!;
    for (const v of [row.statusText, row.paymentType, row.fraudStatusText]) expect(LONE.test(v ?? "")).toBe(false);
  });

  it("pesan galat baris (nominal rusak) tidak memuat separuh pasangan surrogate", () => {
    const r = parseSettlementCsv(`Order ID,Gross Amount\nA1,Rp${"1".repeat(37)}😀 sen\nA2,1000\n`);
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.errorCount).toBe(1);
    expect(r.issues.some((i) => LONE.test(i.message))).toBe(false);
  });
});

// W-11 (opsi A, CEO 23 Des 2026): batas dinding 2 detik terlalu dekat dengan waktu normal di runner GitHub (satu berkas 1,9-2,4 detik untuk lima kasus; dua kegagalan 2.084 dan 2.229 ms, lulus saat diulang).
// Tujuan tes ini menangkap regresi KUADRATIK (bentuk lama: 80 ribu kutip ≈ 6 detik, 1 juta ≈ 17 menit), jadi 10 detik tetap menangkapnya dan tidak lagi goyah oleh beban CPU. Logika dan assertion lain tidak berubah.
const WALL_LIMIT_MS = 10_000;

describe("R-2: berkas berukuran maksimum tidak menahan server (waktu linear)", () => {
  // Bentuk regex lama /^"+|"+$/g kuadratik pada sel berisi deret kutip di TENGAH: 80 ribu kutip ≈ 6 detik, 1 juta ≈ 17 menit (event loop terkunci).
  it("baris yang berisi sejuta tanda kutip di tengah sel diproses < 10 detik", () => {
    const n = SETTLEMENT_MAX_CHARS - 100;
    const t = Date.now();
    const r = parseSettlementCsv(`x${'"'.repeat(n)}y\nOrder ID,Gross Amount\nA,1000\n`);
    const ms = Date.now() - t;
    expect(r.ok).toBe(true);
    expect(ms, `memakan ${ms} ms`).toBeLessThan(WALL_LIMIT_MS);
  }, 120_000);

  it("pola patologis lain sepanjang batas (pemisah semua, nominal berulang, tanggal berulang) juga < 10 detik", () => {
    const n = SETTLEMENT_MAX_CHARS - 100;
    const cases = [
      ",".repeat(n),
      `Order ID,Gross Amount\nA,${"1.".repeat((n - 40) / 2)}\n`,
      `Order ID,Gross Amount\nA,${"1 ".repeat((n - 40) / 2)}\n`,
      `Order ID,Gross Amount\nA,${" idr".repeat((n - 40) / 4)}\n`,
      `Order ID,Gross Amount,Date\nA,1000,${"1:11 ".repeat((n - 60) / 5)}\n`,
    ];
    for (const text of cases) {
      const t = Date.now();
      parseSettlementCsv(text);
      expect(Date.now() - t).toBeLessThan(WALL_LIMIT_MS);
    }
  }, 120_000);
});
