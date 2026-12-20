/**
 * BUKU AKRUAL — segmen & nilai pengakuan pendapatan (fungsi MURNI). Lihat docs/RENCANA-AKRUAL.md §5.1, R1, R2 (K-3: diakui saat program dilaksanakan).
 *
 *  • Rencana berlaku per baris invoice = `seq` terbaru yang sudah efektif. Rencana PERTAMA berlaku sejak tanggal invoice (juga rencana hasil inventarisasi
 *    WP-09 untuk invoice sebelum S); rencana berikutnya (ubah jadwal) berlaku sejak max(effectiveFrom, tanggal invoice) dan hanya mengatur SISA yang belum diakui.
 *  • PROGRAM: periode programStart..programEnd inklusif, bobot per hari kalender, dipotong per akhir bulan (dan pada S−1 agar saldo awal akrual = porsi hari ≥ S).
 *    Jurnal pengakuan bertanggal AKHIR segmen. Nilai segmen = ⌊sisa × hariSegmen / sisaHariProgram⌋; segmen terakhir mengambil seluruh sisa.
 *  • Catch-up saat terbit: hari program ≤ tanggal invoice diakui pada tanggal invoice dengan rumus yang sama (segmen programStart..tanggal invoice).
 *  • Ubah jadwal (rencana berikutnya) pada tanggal A: sisa disebar atas hari program baru ≥ A; bila program baru sudah berakhir sebelum A → diakui seluruhnya pada A.
 *  • AT_ISSUE: diakui penuh pada tanggal invoice (atau pada A bila rencana berubah menjadi AT_ISSUE).
 */
import { addCalendarDays, diffDays } from "@/lib/finance/due-date";

export type RecognitionMethod = "PROGRAM" | "AT_ISSUE";

export interface RecognitionPlan {
  seq: number;
  recognition: RecognitionMethod;
  programStart: string | null;
  programEnd: string | null;
  effectiveFrom: string;
}

/** Rentang maksimal program (WP-03): 366 hari. Mesin tidak menolak rentang lebih panjang — validasi ada di service/trigger. */
export const PROGRAM_MAX_DAYS = 366;

export const daysInclusive = (from: string, to: string): number => diffDays(from, to) + 1;
export const nextDay = (d: string): string => addCalendarDays(d, 1);
export const prevDay = (d: string): string => addCalendarDays(d, -1);
/** Akhir bulan kalender tanggal `d`. */
export function monthEnd(d: string): string {
  const y = Number(d.slice(0, 4)), m = Number(d.slice(5, 7));
  return new Date(Date.UTC(y, m, 0)).toISOString().slice(0, 10);
}

/** ⌊sisa × hari / sisaHari⌋ (bigint, tanpa floating point); `last` → seluruh sisa. */
export function segmentAmount(remaining: number, days: number, remainingDays: number, last: boolean): number {
  if (last || remaining <= 0) return remaining;
  if (days <= 0 || remainingDays <= 0 || days > remainingDays) throw new Error("Segmen pengakuan tidak valid");
  return Number((BigInt(remaining) * BigInt(days)) / BigInt(remainingDays));
}

/** Rencana PROGRAM yang sah (tanggal ada dan mulai ≤ selesai). */
export const isValidProgram = (p: RecognitionPlan): p is RecognitionPlan & { programStart: string; programEnd: string } =>
  p.recognition === "PROGRAM" && !!p.programStart && !!p.programEnd && p.programStart <= p.programEnd;

/**
 * Garis waktu rencana per baris: daftar (tanggal mulai berlaku, rencana) yang berurutan dan BERUBAH, dimulai pada tanggal invoice.
 * Rencana pertama (seq terkecil) berlaku sejak tanggal invoice; rencana ke-k sejak max(effectiveFrom, tanggal invoice). Pada setiap tanggal berlaku
 * seq TERBESAR yang sudah efektif (rencana yang tertimpa sebelum sempat berlaku tidak pernah dipakai).
 */
export function planTimeline(plans: readonly RecognitionPlan[], invoiceDate: string): { from: string; plan: RecognitionPlan }[] {
  if (plans.length === 0) return [];
  const sorted = [...plans].sort((a, b) => a.seq - b.seq);
  const anchors = sorted.map((p, i) => ({ plan: p, from: i === 0 || p.effectiveFrom < invoiceDate ? invoiceDate : p.effectiveFrom }));
  const dates = [...new Set(anchors.map((a) => a.from))].sort();
  const out: { from: string; plan: RecognitionPlan }[] = [];
  for (const d of dates) {
    const active = anchors.filter((a) => a.from <= d).reduce((best, a) => (a.plan.seq > best.plan.seq ? a : best));
    if (out.length === 0 || out[out.length - 1]!.plan !== active.plan) out.push({ from: d, plan: active.plan });
  }
  return out;
}

/**
 * Mesin pengakuan SATU baris: menyimpan sisa ditangguhkan dan hari pertama yang belum diakui; dipanggil oleh derive.ts menurut urutan kejadian.
 * Nota kredit/pembatalan mengubah `deferred` dari luar; karena nilai segmen memakai SISA, perubahan itu otomatis ikut terhitung.
 */
export class LineRecognizer {
  deferred: number;
  /** Hari pertama program yang belum diakui (null = tidak ada segmen tertunda). */
  private next: string | null = null;
  private end: string | null = null;

  constructor(readonly amount: number, private readonly cut: string | null) {
    this.deferred = amount;
  }

  /** Rencana mulai berlaku pada `on`. `initial` = pada penerbitan (catch-up hari ≤ on). Mengembalikan nilai yang diakui SAAT ITU (tanggal `on`). */
  start(plan: RecognitionPlan | null, on: string, initial: boolean): number {
    this.next = null;
    this.end = null;
    if (!plan || !isValidProgram(plan)) return this.take(this.deferred); // AT_ISSUE / tanpa rencana sah: diakui penuh
    const { programStart: s, programEnd: e } = plan;
    if (e < on || (initial && e === on)) return this.take(this.deferred); // program sudah selesai
    this.end = e;
    if (initial && s <= on) {
      this.next = nextDay(on);
      return this.take(segmentAmount(this.deferred, daysInclusive(s, on), daysInclusive(s, e), false));
    }
    this.next = s > on ? s : on;
    return 0;
  }

  /** Tanggal akhir segmen berikutnya (null = tidak ada). */
  nextEnd(): string | null {
    if (!this.next || !this.end) return null;
    let end = monthEnd(this.next);
    if (this.end < end) end = this.end;
    if (this.cut && this.cut >= this.next && this.cut < end) end = this.cut;
    return end;
  }

  /** Akui segmen yang berakhir pada `on` (harus = nextEnd()). */
  recognize(on: string): number {
    const end = this.nextEnd();
    if (end !== on) throw new Error("Urutan segmen pengakuan tidak valid");
    const last = on === this.end;
    const amount = segmentAmount(this.deferred, daysInclusive(this.next!, on), daysInclusive(this.next!, this.end!), last);
    if (last) { this.next = null; this.end = null; } else this.next = nextDay(on);
    return this.take(amount);
  }

  /** Akui seluruh sisa ditangguhkan SAAT INI (porsi yang kembali dari nota kredit batal, ketika tidak ada lagi segmen tertunda). */
  flush(): number { return this.take(this.deferred); }

  /** Hentikan seluruh segmen tertunda (pembatalan invoice). */
  stop(): void { this.next = null; this.end = null; }

  private take(amount: number): number {
    this.deferred -= amount;
    return amount;
  }
}
