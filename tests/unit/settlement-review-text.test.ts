import { describe, expect, it } from "vitest";
import { settlementReviewSchema } from "@/server/services/integration-settlement-review";
import { REVIEW_REASON_MAX } from "@/lib/integration/settlement-review";

/**
 * R7-E8 (tinjauan adversarial tahap 2): teks alasan tinjauan. Sebelumnya NUL dan separuh pasangan surrogate lolos validasi lalu ditolak driver basis data
 * (galat tak terduga → 500, bukan 422), dan lima karakter tak terlihat (zero-width) dihitung "5 karakter". HITUNG TANGAN: yang dihitung hanya karakter terlihat
 * (karakter format/kontrol Unicode tidak); spasi di tengah tetap dihitung seperti sebelumnya; batas tetap 5 dan 400.
 */
const parse = (reason: unknown) => settlementReviewSchema.safeParse({ reason, reasonAtReview: "BELUM_DICOCOKKAN" });
const message = (reason: unknown) => { const r = parse(reason); return r.success ? "OK" : r.error.issues[0]!.message; };

describe("alasan tinjauan: karakter tidak sah dan karakter tak terlihat", () => {
  it.each([
    ["NUL di tengah", "alasan\u0000kotor"], ["NUL saja ditambah teks", "\u0000abcde"], ["separuh pasangan surrogate (awal)", "alasan \ud83d"], ["separuh pasangan surrogate (akhir)", "\ude00 alasan"],
  ])("%s → ditolak sebagai galat validasi (bukan galat basis data)", (_n, reason) => {
    expect(message(reason)).toBe("Alasan tinjauan memuat karakter tidak valid");
  });

  it.each([
    ["5 zero-width space", "\u200b\u200b\u200b\u200b\u200b"], ["5 zero-width joiner + BOM + penanda arah", "\u200d\u200d\ufeff\u200e\u200f"], ["4 huruf + zero-width (hanya 4 terlihat)", "ab\u200bcd\u200b"],
    ["5 NBSP", "\u00a0\u00a0\u00a0\u00a0\u00a0"], ["5 spasi", "     "], ["4 huruf", "abcd"],
  ])("%s → ditolak (kurang dari 5 karakter yang terlihat)", (_n, reason) => {
    expect(message(reason)).toMatch(/Alasan tinjauan wajib diisi/);
  });

  it.each([
    ["tepat 5 huruf", "abcde"], ["5 karakter dengan spasi di tengah (seperti sebelumnya)", "a b c"], ["emoji utuh dihitung satu karakter ×5", "😀😀😀😀😀"], ["HTML disimpan apa adanya (ditampilkan sebagai teks)", "<b>x</b>"],
    ["teks dengan zero-width di tengah tetap sah bila ≥ 5 terlihat", "ab\u200bcde"], ["baris baru dan tab di tengah", "ok\n\tokay"],
  ])("%s → diterima", (_n, reason) => {
    expect(message(reason)).toBe("OK");
  });

  it("batas atas 400 tetap: tepat 400 diterima, 401 ditolak", () => {
    expect(message("x".repeat(REVIEW_REASON_MAX))).toBe("OK");
    expect(message("x".repeat(REVIEW_REASON_MAX + 1))).toMatch(/maksimal 400/);
  });
});
