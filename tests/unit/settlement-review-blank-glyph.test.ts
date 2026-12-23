import { describe, expect, it } from "vitest";
import { settlementReviewSchema } from "@/server/services/integration-settlement-review";

/**
 * R7-F8 (audit tahap 2, temuan T2-9): alasan tinjauan yang hanya berisi karakter "KOSONG" yang bukan karakter format/kontrol Unicode lolos hitungan 5 karakter terlihat:
 * U+3164 HANGUL FILLER (kategori Lo) dan U+2800 BRAILLE PATTERN BLANK (So) tidak termasuk `\p{Cf}`/`\p{Cc}`, padahal tidak menggambar apa pun. Sebelum perbaikan, lima U+3164 dan
 * lima U+2800 berturut-turut diterima sebagai alasan sah. Sesudahnya karakter yang tidak digambar dihitung 0 — `Default_Ignorable_Code_Point` (Hangul filler U+115F/U+1160/U+3164/U+FFA0, vokal Khmer
 * bawaan U+17B4/U+17B5, penyambung grafem U+034F, pemilih variasi) ditambah U+2800 (blank braille, satu-satunya yang bukan Default_Ignorable) — di atas format/kontrol yang sudah ada.
 *
 * HITUNG TANGAN: n karakter kosong saja = 0 terlihat → ditolak; "abcd" + 1 karakter kosong = 4 terlihat → ditolak; "abcde" + karakter kosong di mana pun = 5 terlihat → diterima.
 * Yang TIDAK boleh ikut terbuang: huruf Hangul sungguhan, titik braille berisi (U+2801…), spasi biasa di tengah (dihitung seperti sebelumnya), dan emoji.
 * Batas lama tetap: 5 karakter terlihat, 400 karakter, NUL dan separuh surrogate ditolak.
 */
const parse = (reason: unknown) => settlementReviewSchema.safeParse({ reason, reasonAtReview: "BELUM_DICOCOKKAN" });
const message = (reason: unknown) => { const r = parse(reason); return r.success ? "OK" : r.error.issues[0]!.message; };
const hex = (cp: number) => `U+${cp.toString(16).toUpperCase().padStart(4, "0")}`;

/** Karakter kosong yang BUKAN \p{Cf}/\p{Cc} (itu sudah diuji di settlement-review-text.test.ts). */
const BLANK_NOT_FORMAT = [0x3164, 0x2800, 0x115f, 0x1160, 0xffa0, 0x17b4, 0x17b5, 0x034f, 0xfe0f, 0x180b] as const;

describe("alasan tinjauan: karakter kosong yang bukan karakter format/kontrol (T2-9)", () => {
  it.each(BLANK_NOT_FORMAT.map((cp) => [hex(cp), String.fromCodePoint(cp)] as const))("5 × %s → ditolak (0 karakter terlihat)", (_n, ch) => {
    expect(message(ch.repeat(5))).toMatch(/Alasan tinjauan wajib diisi/);
    expect(message(ch.repeat(400))).toMatch(/Alasan tinjauan wajib diisi/); // panjang besar pun tetap 0 terlihat
  });

  it("campuran semua karakter kosong (dan format) tanpa satu pun karakter terlihat → ditolak", () => {
    const mixed = BLANK_NOT_FORMAT.map((cp) => String.fromCodePoint(cp)).join("") + "\u200b\u00ad\u2060";
    expect(message(mixed)).toMatch(/Alasan tinjauan wajib diisi/);
    expect(message("\u3164\u2800\u3164\u2800\u3164")).toMatch(/Alasan tinjauan wajib diisi/);
  });

  it.each([
    ["4 huruf + 1 Hangul filler (4 terlihat)", "abcd\u3164"], ["4 huruf + 1 braille blank (4 terlihat)", "ab\u2800cd"],
    ["2 huruf + 3 Hangul filler (2 terlihat)", "ab\u3164\u3164\u3164"], ["3 huruf + 2 braille blank di ujung (3 terlihat)", "abc\u2800\u2800"],
    ["\"a\" + 4 filler + \"b\" (2 terlihat; panjang 6)", "a\u3164\u3164\u3164\u3164b"], ["4 huruf dipisah filler tengah (4 terlihat)", "ab\u3164cd"],
  ])("%s → ditolak", (_n, reason) => {
    expect(message(reason)).toMatch(/Alasan tinjauan wajib diisi/);
  });

  it.each([
    ["5 huruf + Hangul filler di mana pun", "ab\u3164cde"], ["5 huruf + braille blank di ujung", "abcde\u2800\u2800"], ["5 huruf dikelilingi filler", "\u3164abcde\u3164"],
    ["5 huruf Hangul sungguhan (bukan filler)", "한국어입니"], ["5 jamo Hangul sungguhan (ㄱㄴㄷㄹㅁ)", "ㄱㄴㄷㄹㅁ"], ["5 titik braille berisi (U+2801…)", "\u2801\u2802\u2803\u2804\u2805"],
    ["emoji + pemilih variasi U+FE0F: 5 hati terlihat", "\u2764\ufe0f".repeat(5)], ["spasi biasa di tengah tetap dihitung (seperti sebelumnya)", "a b c"], ["tepat 5 huruf", "abcde"],
  ])("%s → diterima", (_n, reason) => {
    expect(message(reason)).toBe("OK");
  });

  it("batas lain tidak berubah: 400 diterima, 401 ditolak; NUL dan surrogate tunggal tetap 'tidak valid'; zero-width lama tetap ditolak", () => {
    expect(message("x".repeat(400))).toBe("OK");
    expect(message("x".repeat(401))).toMatch(/maksimal 400/);
    expect(message("alasan\u0000kotor")).toBe("Alasan tinjauan memuat karakter tidak valid");
    expect(message("alasan \ud83d")).toBe("Alasan tinjauan memuat karakter tidak valid");
    expect(message("\u200b\u200b\u200b\u200b\u200b")).toMatch(/Alasan tinjauan wajib diisi/);
  });
});
