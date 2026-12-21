/**
 * Keputusan #91 (audit C-13, opsi A) — fungsi MURNI. Bila pelunasan terakhir invoice berupa PEMBAYARAN setelah nota kredit, PPN pembayaran
 * (buku kas, `vatForNewPayment`, tidak memperhitungkan nota kredit) dibulatkan ke bawah sehingga Σ PPN pembayaran + Σ PPN nota kredit dapat kurang
 * ≤ Rp1 dari pajak invoice. Buku kas dan aturan jurnal TIDAK diubah; selisih ini hanya DIBERI LABEL (Rekonsiliasi Laba) dan dilaporkan
 * `db:reconcile` sebagai informasi. Pelunasan terakhir berupa nota kredit selalu tepat (PPN nota kredit memperhitungkan pembayaran).
 * R6-A5 (audit PR #6 A-09, catatan auditor #91): hanya |selisih| ≤ Rp1 per invoice (`VAT_ROUNDING_LIMIT`) yang berlabel pembulatan; selisih yang
 * lebih besar = GALAT `db:reconcile`, PERINGATAN tutup buku, dan baris "Selisih PPN di luar pembulatan" di laporan Rekonsiliasi Laba.
 */
import type { AccrualInput } from "./types";

/** Batas selisih PPN per invoice yang masih berlabel pembulatan (#91). */
export const VAT_ROUNDING_LIMIT = 1;
/** |selisih| ≤ Rp1 = pembulatan (#91); di atas itu bukan pembulatan. */
export const isVatRounding = (r: { residual: number }) => Math.abs(r.residual) <= VAT_ROUNDING_LIMIT;

export interface VatRoundingResidual { invoiceId: string; label: string; tax: number; paymentVat: number; creditNoteVat: number; residual: number }

/**
 * Invoice yang LUNAS per `upTo` (pembayaran bersih + nota kredit terbit = total), punya nota kredit terbit, dan Σ PPN-nya ≠ pajak invoice.
 * `settledFrom` (opsional, laporan per periode): hanya invoice yang BELUM lunas sehari sebelumnya — selisihnya terjadi di periode itu.
 * Semua baris pembayaran dihitung (termasuk pembayaran pra-saldo-awal dan pembalikan salah catatnya: keduanya saling meniadakan) — sama dengan
 * pemeriksaan SQL `db:reconcile`.
 */
export function vatRoundingResiduals(input: Pick<AccrualInput, "invoices" | "payments" | "creditNotes">, upTo: string, settledFrom?: string): VatRoundingResidual[] {
  const now = residualsAt(input, upTo);
  if (!settledFrom) return now;
  const before = new Set(residualsAt(input, prevDay(settledFrom), true).map((r) => r.invoiceId));
  return now.filter((r) => !before.has(r.invoiceId));
}

const prevDay = (d: string) => new Date(Date.parse(`${d}T00:00:00Z`) - 86_400_000).toISOString().slice(0, 10);

/** `settledOnly`: kembalikan SEMUA invoice ber-NK yang sudah lunas (residual 0 pun) — dipakai untuk menyaring yang lunas sebelum periode. */
function residualsAt(input: Pick<AccrualInput, "invoices" | "payments" | "creditNotes">, upTo: string, settledOnly = false): VatRoundingResidual[] {
  const out: VatRoundingResidual[] = [];
  const pays = new Map<string, { settled: number; vat: number }>();
  for (const p of input.payments) {
    if (p.date > upTo) continue;
    const a = pays.get(p.invoiceId) ?? { settled: 0, vat: 0 };
    a.settled += p.amount + p.withholding; a.vat += p.vat;
    pays.set(p.invoiceId, a);
  }
  const notes = new Map<string, { amount: number; vat: number }>();
  for (const n of input.creditNotes) {
    if (n.date > upTo || (n.cancelDate != null && n.cancelDate <= upTo)) continue;
    const a = notes.get(n.invoiceId) ?? { amount: 0, vat: 0 };
    a.amount += n.amount; a.vat += n.vat;
    notes.set(n.invoiceId, a);
  }
  for (const inv of input.invoices) {
    const cn = notes.get(inv.id);
    if (!cn || inv.tax <= 0 || inv.invoiceDate > upTo || (inv.cancelDate != null && inv.cancelDate <= upTo)) continue;
    const p = pays.get(inv.id) ?? { settled: 0, vat: 0 };
    if (p.settled + cn.amount < inv.total) continue; // belum lunas: selisih belum final
    const residual = inv.tax - p.vat - cn.vat;
    if (residual !== 0 || settledOnly) out.push({ invoiceId: inv.id, label: inv.label, tax: inv.tax, paymentVat: p.vat, creditNoteVat: cn.vat, residual });
  }
  return out;
}
