import { describe, expect, it } from "vitest";
import { clip, paymentMethodLabel } from "@/server/services/participant-payments";

/**
 * Pembantu teks pembayaran peserta (temuan review tahap 8b): teks dari web dipotong ke batas kolom FMS tanpa membelah pasangan surrogate (emoji),
 * dan label metode dicari hanya pada kamus label — bukan pada anggota prototipe objek.
 */
const LONE_SURROGATE = /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/;
const GRADUATION_CAP = "\u{1F393}"; // 2 unit UTF-16

describe("clip: pemotongan aman surrogate", () => {
  it("teks yang muat tidak diubah; teks lebih panjang dipotong tepat di batas dan spasi di ujung dibuang", () => {
    expect(clip("abc", 3)).toBe("abc");
    expect(clip("abcdef", 3)).toBe("abc");
    expect(clip("ab   def", 5)).toBe("ab");
  });

  it("batas jatuh DI TENGAH pasangan surrogate → emoji dibuang utuh (tidak menyisakan separuh)", () => {
    const text = `${"A".repeat(159)}${GRADUATION_CAP}`; // 161 unit; indeks 159–160 = emoji
    const out = clip(text, 160);
    expect(out).toBe("A".repeat(159));
    expect(LONE_SURROGATE.test(out)).toBe(false);
    expect(out.length).toBeLessThanOrEqual(160);
  });

  it("emoji yang MUAT tepat di batas dipertahankan utuh; emoji berurutan dipotong pada batas pasangan", () => {
    const fits = `${"A".repeat(158)}${GRADUATION_CAP}XYZ`; // emoji menempati indeks 158–159
    expect(clip(fits, 160)).toBe(`${"A".repeat(158)}${GRADUATION_CAP}`);
    const row = GRADUATION_CAP.repeat(100);
    for (const n of [1, 2, 3, 159, 160, 161]) {
      const out = clip(row, n);
      expect(LONE_SURROGATE.test(out), `n=${n}`).toBe(false);
      expect(out.length, `n=${n}`).toBeLessThanOrEqual(n);
      expect(out.length, `n=${n}`).toBe(n % 2 === 0 ? n : n - 1); // selalu kelipatan pasangan
    }
  });

  it("hasil tidak pernah memuat surrogate tunggal untuk batas mana pun pada campuran huruf dan emoji", () => {
    const text = "Kursus 😀 K3 🎓 Ahli 👩‍🏫 Muda 🇮🇩 selesai";
    for (let n = 1; n <= text.length + 1; n++) {
      const out = clip(text, n);
      expect(LONE_SURROGATE.test(out), `n=${n} -> ${JSON.stringify(out)}`).toBe(false);
      expect(out.length).toBeLessThanOrEqual(n);
    }
  });
});

describe("paymentMethodLabel", () => {
  it("jenis Midtrans dikenal diberi label (tanpa membedakan huruf besar/kecil); jenis tak dikenal tampil apa adanya", () => {
    expect(paymentMethodLabel("bank_transfer")).toBe("Midtrans – Transfer Bank");
    expect(paymentMethodLabel("QRIS")).toBe("Midtrans – QRIS");
    expect(paymentMethodLabel("gopay")).toBe("Midtrans – GoPay");
    expect(paymentMethodLabel("jenis_baru")).toBe("Midtrans – jenis_baru");
  });

  it("nama anggota prototipe objek (constructor, __proto__, toString, …) BUKAN kunci label: tampil apa adanya, bukan teks fungsi/objek", () => {
    for (const m of ["constructor", "Constructor", "__proto__", "toString", "valueOf", "hasOwnProperty", "isPrototypeOf", "__defineGetter__", "propertyIsEnumerable"]) {
      const label = paymentMethodLabel(m);
      expect(label, m).toBe(`Midtrans – ${m}`);
      expect(label, m).not.toMatch(/function|\[object|native code/);
    }
  });

  it("label tetap 2–40 karakter", () => {
    expect(paymentMethodLabel("a".repeat(40)).length).toBe(40);
    expect(paymentMethodLabel("x").length).toBeGreaterThanOrEqual(2);
  });
});
