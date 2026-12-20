/**
 * BUKU AKRUAL — porsi DPP per baris invoice & alokasi nota kredit (fungsi MURNI). Lihat docs/RENCANA-AKRUAL.md §5.1 dan R4.
 *
 * Semua pembagian memakai metode SISA TERBESAR sehingga jumlah bagian = total persis (tanpa selisih pembulatan):
 *   • `allocateProRata` (calculate.ts) dipakai apa adanya bila total ≤ Σ bobot — di situ batas "bagian ≤ bobot" tidak pernah mengikat;
 *   • bila total > Σ bobot (DPP memuat transport & administrasi, K-4) batas itu harus dilepas agar Σ tetap persis → `allocateExact`.
 */
import { allocateProRata } from "@/lib/finance/calculate";

/**
 * Bagi `total` pro-rata terhadap `weights`, metode sisa terbesar (seri: indeks terkecil dulu). Σ hasil = total PERSIS.
 * Semua bobot 0 (atau tidak ada bobot positif) → seluruh total jatuh ke baris pertama (§5.1). Bobot & total tidak boleh negatif.
 */
export function allocateExact(total: bigint, weights: readonly bigint[]): bigint[] {
  if (weights.length === 0) throw new Error("Alokasi memerlukan minimal satu baris");
  if (total < 0n || weights.some((w) => w < 0n)) throw new Error("Alokasi hanya untuk nilai tidak negatif");
  const sumW = weights.reduce((a, b) => a + b, 0n);
  if (sumW === 0n) return weights.map((_, i) => (i === 0 ? total : 0n));
  if (total <= sumW) return allocateProRata(total, [...weights]);
  const shares = weights.map((w) => (total * w) / sumW);
  let leftover = total - shares.reduce((a, b) => a + b, 0n);
  const order = weights.map((w, i) => ({ i, r: (total * w) % sumW })).sort((a, b) => (a.r === b.r ? a.i - b.i : a.r > b.r ? -1 : 1));
  for (const { i } of order) {
    if (leftover === 0n) break;
    shares[i] = shares[i]! + 1n;
    leftover -= 1n;
  }
  return shares;
}

export interface DppLineInput { netAmount: number }

/**
 * Porsi DPP per baris (§5.1): D = total − pajak (sudah termasuk transport & administrasi, sudah dikurangi semua diskon);
 * bobot_i = nilai bersih baris − bagian diskon tambahan (alokasi yang SAMA dengan calculate.ts langkah 4). Σ d_i = D persis.
 */
export function dppPerLine(inv: { total: number; tax: number; extraDiscount: number; items: readonly DppLineInput[] }): number[] {
  const D = BigInt(inv.total) - BigInt(inv.tax);
  if (D < 0n) throw new Error("DPP invoice negatif (pajak melebihi total)");
  const nets = inv.items.map((i) => BigInt(i.netAmount));
  const extra = BigInt(inv.extraDiscount);
  const subtotal = nets.reduce((a, b) => a + b, 0n);
  if (extra < 0n || extra > subtotal) throw new Error("Diskon tambahan di luar rentang subtotal");
  const extraShares = allocateProRata(extra, nets);
  const weights = nets.map((n, i) => n - extraShares[i]!);
  return allocateExact(D, weights).map(Number);
}

/**
 * Bagian nota kredit yang mengurangi pendapatan DITANGGUHKAN (R4): DPP nota kredit dibatasi Σ sisa ditangguhkan invoice, lalu dialokasikan
 * pro-rata terhadap sisa ditangguhkan per baris; kelebihannya (sudah diakui) menjadi pengurang pendapatan 4-1900.
 */
export function creditNoteSplit(dpp: number, deferredPerLine: readonly number[]): { toDeferred: number[]; toContra: number } {
  if (dpp < 0) throw new Error("DPP nota kredit negatif");
  const weights = deferredPerLine.map((d) => BigInt(d));
  const available = weights.reduce((a, b) => a + b, 0n);
  const take = BigInt(dpp) < available ? BigInt(dpp) : available;
  const toDeferred = take === 0n ? weights.map(() => 0) : allocateProRata(take, weights).map(Number);
  return { toDeferred, toContra: dpp - Number(take) };
}
