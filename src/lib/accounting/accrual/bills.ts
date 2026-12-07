/**
 * BUKU AKRUAL — tagihan pemasok & utang usaha (WP-07, R7/R8 dan bagian utang usaha R0; fungsi MURNI). Lihat docs/RENCANA-AKRUAL.md §5.2, §5.3, §8 WP-07.
 *
 *   R7  tagihan DISETUJUI (bukan pembuka) : pada `billDate` Dr akun beban per baris + Dr 1-1410 PPN masukan / Cr 2-1100 total.
 *       dibatalkan (hanya bila tak ada pembayaran berlaku) : cermin persis pada tanggal batal.
 *   R8  entri kas keluar yang DITAUTKAN ke tagihan : buku kas tetap (Dr beban / Cr kas). Di buku akrual BAGIAN YANG DITAUTKAN memakai Dr 2-1100
 *       menggantikan Dr beban (sisanya tetap beban). Pembalikan entri = cermin (Cr 2-1100 menggantikan Cr beban) pada tanggal pembalikan — tagihan terbuka lagi.
 *   R0  tagihan PEMBUKA (`billDate` < S): 2-1100 di-reset ke Σ sisa per S−1 (+ Dr 1-1410 PPN pro-rata atas sisa, keputusan 7 Des 2026), lawan 3-2100.
 *       Tagihan pembuka yang dibatalkan ≥ S: cermin bagian saldo awalnya pada tanggal batal (Dr 2-1100 / Cr 1-1410 / Cr 3-2100).
 *
 * Keputusan pimpinan 7 Des 2026: baris tagihan HANYA akun beban; tautan hanya ke tagihan DISETUJUI; tagihan bukan pembuka hanya dibayar entri
 * bertanggal ≥ tanggal tagihan. "Sisa" tagihan pada tanggal d = total − Σ tautan yang BERLAKU pada d (entri disetujui, bertanggal ≤ d,
 * belum dibalik pada/sebelum d). Tautan pada entri yang menunggu persetujuan hanya MENCADANGKAN sisa (service & trigger), tidak dibukukan.
 * Pagar yang sama ada di migrasi `20261211000000_vendor_bills` (trigger database).
 */
import { allocateProRata } from "@/lib/finance/calculate";
import type { GlEntry, GlLine } from "../ledger";
import type { AccrualBillPayment, AccrualLine, AccrualVendorBill } from "./types";

export interface BillPosting {
  date: string;
  order: string;
  sourceId: string;
  sourceLabel: string;
  description: string;
  /** Kaki bertanda (+ debit / − kredit). */
  legs: { accountId: string; amount: number }[];
}

export interface OpeningPayableRow { billId: string; label: string; billDate: string; total: number; paidBefore: number; remaining: number; vat: number }

export interface BillsPlan {
  /** R7 + pembatalan (sumber BILL). */
  postings: BillPosting[];
  /** R8: entri kas (asli & pembaliknya) → nilai yang ditautkan ke tagihan. */
  linkedByEntry: Map<string, number>;
  /** R0: tagihan pembuka yang masih punya sisa per S−1. */
  opening: { rows: OpeningPayableRow[]; total: number; vat: number };
}

/** Bagian PPN dari `remaining` (pro-rata DPP : PPN, metode sisa terbesar). */
export function vatShare(remaining: number, total: number, vat: number): number {
  if (remaining <= 0 || vat <= 0) return 0;
  return Number(allocateProRata(BigInt(remaining), [BigInt(total - vat), BigInt(vat)])[1]);
}

/** Tautan BERLAKU pada tanggal d: entrinya bertanggal ≤ d dan belum dibalik pada/sebelum d. */
export const linkActiveAt = (p: AccrualBillPayment, entryDate: string, d: string): boolean =>
  entryDate <= d && !(p.reversal && p.reversal.date <= d);

/** Sisa tagihan pada tanggal d (tanpa memperhatikan pembatalan). */
export function billRemainingAt(bill: AccrualVendorBill, links: readonly AccrualBillPayment[], entryDate: ReadonlyMap<string, string>, d: string): number {
  return bill.total - links.filter((p) => p.billId === bill.id && linkActiveAt(p, entryDate.get(p.cashEntryId)!, d)).reduce((s, p) => s + p.amount, 0);
}

export function planBills(args: {
  bills: readonly AccrualVendorBill[];
  payments: readonly AccrualBillPayment[];
  entries: readonly GlEntry[];
  startDate: string;
  ids: { payable: string; equity: string; vatIn: () => string };
}): BillsPlan {
  const { bills, payments, startDate: S, ids } = args;
  const byId = new Map(bills.map((b) => [b.id, b]));
  const entries = new Map(args.entries.map((e) => [e.id, e]));
  const entryDate = new Map(args.entries.map((e) => [e.id, e.date]));

  for (const b of bills) {
    if (b.isOpening !== b.billDate < S) throw new Error(`Tagihan ${b.label}: tanda pembuka tidak sesuai tanggal tagihan (${b.billDate}, mulai ${S})`);
    if (b.lines.length === 0) throw new Error(`Tagihan ${b.label} tidak memiliki baris`);
    if (b.lines.some((l) => !(Number.isInteger(l.amount) && l.amount > 0)) || !(b.vat >= 0)) throw new Error(`Tagihan ${b.label}: nilai baris/PPN tidak valid`);
    if (b.lines.reduce((s, l) => s + l.amount, 0) + b.vat !== b.total) throw new Error(`Tagihan ${b.label}: Σ baris + PPN ≠ total`);
    if (b.cancelDate != null && b.cancelDate < b.billDate) throw new Error(`Tagihan ${b.label} dibatalkan sebelum tanggalnya`);
  }

  const linkedByEntry = new Map<string, number>();
  const linksOf = new Map<string, AccrualBillPayment[]>();
  for (const p of payments) {
    const b = byId.get(p.billId);
    if (!b) throw new Error(`Tautan pembayaran ${p.id} merujuk tagihan yang tidak disetujui (${p.billId})`);
    const e = entries.get(p.cashEntryId);
    if (!e) throw new Error(`Tautan pembayaran ${p.id}: entri kas ${p.cashEntryId} tidak ada di buku`);
    if (e.entryType !== "ENTRY" || e.direction !== "OUT") throw new Error(`Tautan pembayaran ${p.id}: entri kas bukan pengeluaran`);
    if (!b.lines.some((l) => l.accountId === e.counterAccountId)) throw new Error(`Tautan pembayaran ${p.id}: akun lawan entri bukan akun baris tagihan ${b.label}`);
    if (!b.isOpening && e.date < b.billDate) throw new Error(`Tautan pembayaran ${p.id}: entri bertanggal sebelum tagihan ${b.label}`);
    if (!(Number.isInteger(p.amount) && p.amount > 0)) throw new Error(`Tautan pembayaran ${p.id}: nilai tidak valid`);
    if (p.reversal) {
      const r = entries.get(p.reversal.entryId);
      if (!r || r.entryType !== "REVERSAL" || r.date !== p.reversal.date || r.date < e.date) throw new Error(`Tautan pembayaran ${p.id}: pembalikan entri tidak valid`);
    }
    (linksOf.get(b.id) ?? linksOf.set(b.id, []).get(b.id)!).push(p);
    linkedByEntry.set(e.id, (linkedByEntry.get(e.id) ?? 0) + p.amount);
    if (p.reversal) linkedByEntry.set(p.reversal.entryId, (linkedByEntry.get(p.reversal.entryId) ?? 0) + p.amount);
  }
  for (const [id, linked] of linkedByEntry) {
    const e = entries.get(id)!;
    if (linked > e.amount) throw new Error(`Entri kas ${id}: Σ tautan tagihan ${linked} melebihi nominal ${e.amount}`);
  }

  const postings: BillPosting[] = [];
  const openingRows: OpeningPayableRow[] = [];
  for (const b of bills) {
    const links = linksOf.get(b.id) ?? [];
    // Σ tautan yang berlaku tidak pernah melebihi total (diperiksa pada setiap tanggal perubahan).
    const checkpoints = new Set<string>(links.map((p) => entryDate.get(p.cashEntryId)!));
    for (const d of checkpoints) if (billRemainingAt(b, links, entryDate, d) < 0) throw new Error(`Tagihan ${b.label}: Σ pembayaran tertaut melebihi total pada ${d}`);
    if (b.cancelDate != null) {
      const active = links.filter((p) => !(p.reversal && p.reversal.date <= b.cancelDate!));
      if (active.length) throw new Error(`Tagihan ${b.label} dibatalkan padahal masih punya pembayaran tertaut yang berlaku`);
    }
    const lineLegs = b.lines.map((l) => ({ accountId: l.accountId, amount: l.amount }));
    if (!b.isOpening) {
      const legs = [...lineLegs, ...(b.vat > 0 ? [{ accountId: ids.vatIn(), amount: b.vat }] : []), { accountId: ids.payable, amount: -b.total }];
      postings.push({ date: b.billDate, order: `1-9-${b.createdAt}${b.id}`, sourceId: b.id, sourceLabel: b.label, description: `Tagihan pemasok ${b.label}`, legs });
      if (b.cancelDate != null) {
        postings.push({
          date: b.cancelDate, order: `1-9z-${b.cancelledAt ?? ""}${b.id}`, sourceId: `${b.id}:batal`, sourceLabel: b.label,
          description: `Pembatalan tagihan pemasok ${b.label}`, legs: legs.map((l) => ({ accountId: l.accountId, amount: -l.amount })),
        });
      }
      continue;
    }
    // Tagihan pembuka
    if (b.cancelDate != null && b.cancelDate < S) continue; // batal sebelum buku akrual: tidak berpengaruh
    const eve = S; // "per S−1": tautan berlaku pada akhir S−1 = entri bertanggal < S yang belum dibalik sebelum S
    const paidBefore = links.filter((p) => entryDate.get(p.cashEntryId)! < eve && !(p.reversal && p.reversal.date < eve)).reduce((s, p) => s + p.amount, 0);
    const remaining = b.total - paidBefore;
    const vat = vatShare(remaining, b.total, b.vat);
    if (remaining > 0) openingRows.push({ billId: b.id, label: b.label, billDate: b.billDate, total: b.total, paidBefore, remaining, vat });
    if (b.cancelDate != null) {
      // Tidak ada tautan berlaku saat batal → sisa = total; bagian saldo awal (sisa per S−1) + pembalikan tautan pra-S yang terjadi ≥ S (R8) = total.
      postings.push({
        date: b.cancelDate, order: `1-9z-${b.cancelledAt ?? ""}${b.id}`, sourceId: `${b.id}:batal`, sourceLabel: b.label,
        description: `Pembatalan tagihan pemasok pembuka ${b.label} (koreksi saldo awal)`,
        legs: [{ accountId: ids.payable, amount: b.total }, ...(vat > 0 ? [{ accountId: ids.vatIn(), amount: -vat }] : []), { accountId: ids.equity, amount: -(b.total - vat) }],
      });
    }
  }
  return {
    postings, linkedByEntry,
    opening: { rows: openingRows, total: openingRows.reduce((s, r) => s + r.remaining, 0), vat: openingRows.reduce((s, r) => s + r.vat, 0) },
  };
}

/**
 * R8: ganti kaki akun lawan baris buku kas entri yang ditautkan. Baris kas tidak berubah (I-1); kaki lawan dipecah menjadi
 * (nominal − tertaut) pada akun lawan + tertaut pada 2-1100, sisi yang sama, kunci urut & sumber yang sama (satu jurnal).
 * Dipakai juga R9 (WP-08) dengan akun 1-1500 (`payableId` = akun pengganti).
 */
export function replaceLinkedEntryLines(cashLines: readonly (GlLine | AccrualLine)[], entries: readonly GlEntry[], linkedByEntry: ReadonlyMap<string, number>, payableId: string): AccrualLine[] {
  const counter = new Map(entries.map((e) => [e.id, e.counterAccountId]));
  const out: AccrualLine[] = [];
  for (const l of cashLines) {
    const linked = l.source === "CASH_ENTRY" ? linkedByEntry.get(l.sourceId) ?? 0 : 0;
    if (linked === 0 || l.accountId !== counter.get(l.sourceId)) { out.push({ ...l }); continue; }
    const amount = l.debit || l.credit;
    const side = (v: number) => (l.debit > 0 ? { debit: v, credit: 0 } : { debit: 0, credit: v });
    if (amount - linked > 0) out.push({ ...l, ...side(amount - linked) });
    out.push({ ...l, accountId: payableId, ...side(linked) });
  }
  return out;
}

/** Saldo utang usaha yang SEHARUSNYA menurut sub-buku tagihan pada tanggal d ≥ S (I-6). */
export function expectedPayable(bills: readonly AccrualVendorBill[], payments: readonly AccrualBillPayment[], entries: readonly GlEntry[], S: string, d: string): number {
  const entryDate = new Map(entries.map((e) => [e.id, e.date]));
  let total = 0;
  for (const b of bills) {
    if (!b.isOpening && b.billDate > d) continue;
    if (b.cancelDate != null && (b.cancelDate <= d || b.cancelDate < S)) continue;
    total += billRemainingAt(b, payments, entryDate, d);
  }
  return total;
}
