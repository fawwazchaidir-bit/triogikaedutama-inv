import "server-only";
import { createHash } from "node:crypto";
import sharp, { type Metadata } from "sharp";
import { Errors } from "../errors";
import { SEAL_RULES, type SealKind } from "@/lib/finance/seal-rules";

/**
 * Normalisasi gambar cap/tanda tangan → PNG transparan berukuran baku (lihat `seal-rules.ts`).
 *  1. validasi ukuran & rasio (hanya bila `strict`, yaitu saat unggah);
 *  2. latar terang dihapus (kecuali gambar sudah bertransparansi): goresan/tinta dipertahankan, kertas menjadi transparan;
 *  3. area kosong di tepi dipangkas; 4. diskalakan masuk ke kanvas baku dan diletakkan di tengah.
 */
const WORK_MAX = 1400; // sisi terpanjang saat memproses piksel (cukup untuk kanvas 600 px, menjaga kecepatan)
const ALPHA_INK = 24; // piksel dengan alpha di atas ini dianggap bagian gambar saat memangkas

export interface NormalizedSeal { data: Buffer; width: number; height: number; removedBackground: boolean }

const cache = new Map<string, NormalizedSeal>();

export async function normalizeSeal(kind: SealKind, bytes: Uint8Array, opts: { strict?: boolean } = {}): Promise<NormalizedSeal> {
  const strict = opts.strict ?? true;
  const key = `${kind}:${strict}:${createHash("sha256").update(bytes).digest("hex")}`;
  const hit = cache.get(key);
  if (hit) return hit;
  const out = await run(kind, bytes, strict);
  if (cache.size >= 24) cache.delete(cache.keys().next().value!);
  cache.set(key, out);
  return out;
}

async function run(kind: SealKind, bytes: Uint8Array, strict: boolean): Promise<NormalizedSeal> {
  const rule = SEAL_RULES[kind];
  const nama = rule.label.toLowerCase();
  let meta: Metadata;
  try { meta = await sharp(bytes, { limitInputPixels: 64_000_000 }).metadata(); } catch { throw Errors.validation(`Berkas ${nama} tidak dapat dibaca sebagai gambar.`); }
  const w0 = meta.width ?? 0, h0 = meta.height ?? 0;
  if (!w0 || !h0) throw Errors.validation(`Berkas ${nama} tidak dapat dibaca sebagai gambar.`);
  if (strict) {
    const short = Math.min(w0, h0), long = Math.max(w0, h0), ratio = w0 / h0;
    if (long > rule.maxSide) throw Errors.validation(`Ukuran ${nama} terlalu besar (${w0}×${h0} px). Maksimal ${rule.maxSide} px pada sisi terpanjang.`);
    if (short < rule.minShortSide || long < rule.minLongSide) throw Errors.validation(`Ukuran ${nama} terlalu kecil (${w0}×${h0} px). Minimal ${rule.minLongSide} px pada sisi terpanjang dan ${rule.minShortSide} px pada sisi terpendek; ideal ${rule.width}×${rule.height} px.`);
    if (ratio < rule.minRatio || ratio > rule.maxRatio) {
      const ok = kind === "STAMP" ? "kira-kira persegi (1:1)" : "memanjang, lebar : tinggi antara 1,5 : 1 dan 4 : 1";
      throw Errors.validation(`Bentuk ${nama} tidak sesuai (${w0}×${h0} px, rasio ${ratio.toFixed(2).replace(".", ",")} : 1). Gunakan gambar ${ok}; pangkas tepi gambar bila perlu.`);
    }
  }

  const { data, info } = await sharp(bytes, { limitInputPixels: 64_000_000 })
    .rotate()
    .resize({ width: WORK_MAX, height: WORK_MAX, fit: "inside", withoutEnlargement: true })
    .ensureAlpha()
    .raw()
    .toBuffer({ resolveWithObject: true });
  const W = info.width, H = info.height;
  const px = new Uint8Array(data.buffer, data.byteOffset, data.byteLength);

  // Sudah bertransparansi? (≥0,5% piksel setengah/penuh transparan)
  let clear = 0;
  for (let i = 3; i < px.length; i += 4) if (px[i]! < 200) clear++;
  const hasAlpha = clear / (W * H) >= 0.005;
  let removedBackground = false;

  if (!hasAlpha) {
    // Perkirakan warna kertas dari bingkai tepi gambar (nilai kanal terendah → ketahanan terhadap tinta berwarna).
    const bw = Math.max(1, Math.round(Math.min(W, H) * 0.03));
    let sum = 0, n = 0;
    for (let y = 0; y < H; y++) {
      for (let x = 0; x < W; x++) {
        if (x >= bw && x < W - bw && y >= bw && y < H - bw) { x = W - bw - 1; continue; }
        const i = (y * W + x) * 4;
        sum += Math.min(px[i]!, px[i + 1]!, px[i + 2]!); n++;
      }
    }
    const bg = sum / Math.max(n, 1);
    if (bg < 140) throw Errors.validation(`Latar gambar ${nama} terlalu gelap. Gunakan tinta di atas kertas putih atau PNG dengan latar transparan.`);
    const hi = bg - 12, lo = bg - 75;
    for (let i = 0; i < px.length; i += 4) {
      const m = Math.min(px[i]!, px[i + 1]!, px[i + 2]!);
      px[i + 3] = m >= hi ? 0 : m <= lo ? 255 : Math.round((255 * (hi - m)) / (hi - lo));
    }
    removedBackground = true;
  }

  // Kotak batas gambar yang terlihat
  let x0 = W, y0 = H, x1 = -1, y1 = -1;
  for (let y = 0; y < H; y++) {
    for (let x = 0; x < W; x++) {
      if (px[(y * W + x) * 4 + 3]! > ALPHA_INK) { if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y; }
    }
  }
  if (x1 < 0) throw Errors.validation(`Tidak ada goresan/gambar yang terdeteksi pada berkas ${nama}. Periksa kembali berkasnya.`);

  const cw = x1 - x0 + 1, ch = y1 - y0 + 1;
  const inner = { w: rule.width - 2 * rule.margin, h: rule.height - 2 * rule.margin };
  const transparent = { r: 0, g: 0, b: 0, alpha: 0 };
  const png = await sharp(px, { raw: { width: W, height: H, channels: 4 } })
    .extract({ left: x0, top: y0, width: cw, height: ch })
    .resize(inner.w, inner.h, { fit: "contain", background: transparent })
    .extend({ top: rule.margin, bottom: rule.margin, left: rule.margin, right: rule.margin, background: transparent })
    .png({ compressionLevel: 9 })
    .toBuffer();
  return { data: png, width: rule.width, height: rule.height, removedBackground };
}
