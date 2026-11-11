import { describe, expect, it } from "vitest";
import sharp from "sharp";
import { normalizeSeal } from "@/server/images/seal";
import { SEAL_RULES } from "@/lib/finance/seal-rules";

/** Tanda tangan fiktif: goresan gelap di kertas putih (JPEG, tanpa transparansi), dengan margin putih lebar. */
async function signatureJpeg(w = 1200, h = 500) {
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}"><rect width="100%" height="100%" fill="#ffffff"/>
    <path d="M ${w * 0.3} ${h * 0.6} C ${w * 0.35} ${h * 0.2}, ${w * 0.45} ${h * 0.9}, ${w * 0.55} ${h * 0.4} S ${w * 0.7} ${h * 0.7}, ${w * 0.72} ${h * 0.5}" stroke="#111" stroke-width="10" fill="none"/></svg>`;
  return sharp(Buffer.from(svg)).jpeg({ quality: 90 }).toBuffer();
}
async function stampPng(size = 800, opaque = true) {
  const bg = opaque ? '<rect width="100%" height="100%" fill="#fff"/>' : "";
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${size}" height="${size}">${bg}<circle cx="${size / 2}" cy="${size / 2}" r="${size * 0.3}" stroke="#d11" stroke-width="14" fill="none"/>
    <text x="${size / 2}" y="${size / 2}" text-anchor="middle" font-size="${size * 0.1}" fill="#d11">STEMPEL</text></svg>`;
  return sharp(Buffer.from(svg)).png().toBuffer();
}
async function alphaAt(png: Buffer, x: number, y: number) {
  const { data, info } = await sharp(png).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
  return data[(y * info.width + x) * 4 + 3]!;
}

describe("normalisasi cap & tanda tangan", () => {
  it("tanda tangan JPEG berlatar putih → PNG transparan 600×240; sudut transparan, goresan tetap gelap", async () => {
    const out = await normalizeSeal("SIGNATURE", await signatureJpeg());
    expect(out.removedBackground).toBe(true);
    const meta = await sharp(out.data).metadata();
    expect([meta.format, meta.width, meta.height, meta.hasAlpha]).toEqual(["png", 600, 240, true]);
    expect(await alphaAt(out.data, 2, 2)).toBe(0);
    expect(await alphaAt(out.data, 597, 237)).toBe(0);
    // ada goresan yang cukup banyak dan gelap
    const { data } = await sharp(out.data).raw().toBuffer({ resolveWithObject: true });
    let ink = 0, dark = 0;
    for (let i = 0; i < data.length; i += 4) if (data[i + 3]! > 200) { ink++; if (data[i]! < 90 && data[i + 1]! < 90) dark++; }
    expect(ink).toBeGreaterThan(300);
    expect(dark / ink).toBeGreaterThan(0.8);
  });

  it("area putih di tepi dipangkas: gambar mengisi kanvas (tidak mengecil karena margin besar)", async () => {
    const out = await normalizeSeal("SIGNATURE", await signatureJpeg());
    const { data, info } = await sharp(out.data).raw().toBuffer({ resolveWithObject: true });
    let minX = info.width, maxX = 0;
    for (let y = 0; y < info.height; y++) for (let x = 0; x < info.width; x++) if (data[(y * info.width + x) * 4 + 3]! > 24) { minX = Math.min(minX, x); maxX = Math.max(maxX, x); }
    expect(maxX - minX).toBeGreaterThan(600 * 0.8);
  });

  it("cap PNG berlatar putih → 400×400 transparan; PNG yang sudah transparan dipertahankan", async () => {
    const a = await normalizeSeal("STAMP", await stampPng(800, true));
    expect(a.removedBackground).toBe(true);
    const ma = await sharp(a.data).metadata();
    expect([ma.width, ma.height, ma.hasAlpha]).toEqual([400, 400, true]);
    expect(await alphaAt(a.data, 3, 3)).toBe(0);
    expect(await alphaAt(a.data, 200, 200)).toBe(0); // bagian dalam lingkaran yang kosong ikut transparan
    const b = await normalizeSeal("STAMP", await stampPng(800, false));
    expect(b.removedBackground).toBe(false);
    expect((await sharp(b.data).metadata()).width).toBe(SEAL_RULES.STAMP.width);
  });

  it("aturan ukuran: terlalu kecil, terlalu besar, rasio tidak sesuai, latar gelap, kosong → ditolak dengan pesan jelas", async () => {
    const err = async (p: Promise<unknown>) => (await p.then(() => null, (e: unknown) => e)) as Error | null;
    expect((await err(normalizeSeal("STAMP", await stampPng(120))))?.message).toMatch(/terlalu kecil.*120×120/);
    expect((await err(normalizeSeal("STAMP", await stampPng(4100))))?.message).toMatch(/terlalu besar/);
    expect((await err(normalizeSeal("STAMP", await signatureJpeg(1200, 400))))?.message).toMatch(/Bentuk cap \/ stempel tidak sesuai/);
    expect((await err(normalizeSeal("SIGNATURE", await stampPng(600))))?.message).toMatch(/Bentuk tanda tangan tidak sesuai/);
    const dark = await sharp({ create: { width: 600, height: 240, channels: 3, background: "#101010" } }).png().toBuffer();
    expect((await err(normalizeSeal("SIGNATURE", dark)))?.message).toMatch(/terlalu gelap/);
    const blank = await sharp({ create: { width: 600, height: 240, channels: 3, background: "#ffffff" } }).png().toBuffer();
    expect((await err(normalizeSeal("SIGNATURE", blank)))?.message).toMatch(/Tidak ada goresan/);
    expect((await err(normalizeSeal("SIGNATURE", Buffer.from("bukan gambar"))))?.message).toMatch(/tidak dapat dibaca/);
  });

  it("mode lunak (render PDF berkas lama) tidak menolak ukuran/rasio yang tidak lazim", async () => {
    const out = await normalizeSeal("SIGNATURE", await stampPng(150), { strict: false });
    expect([out.width, out.height]).toEqual([600, 240]);
  });
});
