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
import type { AccrualBillPayment, AccrualLine, AccrualVendorBill, IssueSink } from "./types";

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
  /** P0-2: masalah data → diagnostik (perlakuan aman per kode, lihat types.ts). Tanpa sink: `throw` dengan pesan yang sama (perilaku lama). */
  issue?: IssueSink;
}): BillsPlan {
  const { startDate: S, ids } = args;
  const issue: IssueSink = args.issue ?? ((i) => { throw new Error(i.message); });
  const entries = new Map(args.entries.map((e) => [e.id, e]));
  const entryDate = new Map(args.entries.map((e) => [e.id, e.date]));

  const bills: AccrualVendorBill[] = [];
  for (const b of args.bills) {
    const bad = (message: string) => issue({ code: "BILL_INVALID", source: "BILL", sourceId: b.id, label: b.label, date: b.billDate, message });
    if (b.isOpening !== b.billDate < S) { bad(`Tagihan ${b.label}: tanda pembuka tidak sesuai tanggal tagihan (${b.billDate}, mulai ${S})`); continue; }
    if (b.lines.length === 0) { bad(`Tagihan ${b.label} tidak memiliki baris`); continue; }
    if (b.lines.some((l) => !(Number.isInteger(l.amount) && l.amount > 0)) || !(b.vat >= 0)) { bad(`Tagihan ${b.label}: nilai baris/PPN tidak valid`); continue; }
    if (b.lines.reduce((s, l) => s + l.amount, 0) + b.vat !== b.total) { bad(`Tagihan ${b.label}: Σ baris + PPN ≠ total`); continue; }
    if (b.cancelDate != null && b.cancelDate < b.billDate) { bad(`Tagihan ${b.label} dibatalkan sebelum tanggalnya`); continue; }
    bills.push(b);
  }
  const byId = new Map(bills.map((b) => [b.id, b]));

  // 1) tautan yang sah
  const valid: AccrualBillPayment[] = [];
  for (const p of args.payments) {
    const e = entries.get(p.cashEntryId);
    const bad = (message: string) => issue({ code: "BILL_LINK_INVALID", source: "BILL", sourceId: p.id, label: byId.get(p.billId)?.label ?? p.billId, date: e?.date ?? S, message });
    const b = byId.get(p.billId);
    if (!b) { bad(`Tautan pembayaran ${p.id} merujuk tagihan yang tidak disetujui (${p.billId})`); continue; }
    if (!e) { bad(`Tautan pembayaran ${p.id}: entri kas ${p.cashEntryId} tidak ada di buku`); continue; }
    if (e.entryType !== "ENTRY" || e.direction !== "OUT") { bad(`Tautan pembayaran ${p.id}: entri kas bukan pengeluaran`); continue; }
    if (!b.lines.some((l) => l.accountId === e.counterAccountId)) { bad(`Tautan pembayaran ${p.id}: akun lawan entri bukan akun baris tagihan ${b.label}`); continue; }
    if (!b.isOpening && e.date < b.billDate) { bad(`Tautan pembayaran ${p.id}: entri bertanggal sebelum tagihan ${b.label}`); continue; }
    if (!(Number.isInteger(p.amount) && p.amount > 0)) { bad(`Tautan pembayaran ${p.id}: nilai tidak valid`); continue; }
    if (p.reversal) {
      const r = entries.get(p.reversal.entryId);
      if (!r || r.entryType !== "REVERSAL" || r.date !== p.reversal.date || r.date < e.date) { bad(`Tautan pembayaran ${p.id}: pembalikan entri tidak valid`); continue; }
    }
    valid.push(p);
  }
  // 2) Σ tautan per entri ≤ nominal entri — kelebihan: tautan dibatasi menurut urutan, sisanya tetap beban (R8 hanya mengganti bagian tertaut).
  const effective = new Map<AccrualBillPayment, number>(valid.map((p) => [p, p.amount]));
  const perEntry = new Map<string, AccrualBillPayment[]>();
  for (const p of valid) (perEntry.get(p.cashEntryId) ?? perEntry.set(p.cashEntryId, []).get(p.cashEntryId)!).push(p);
  for (const [id, ps] of perEntry) {
    const e = entries.get(id)!;
    const linked = ps.reduce((s, p) => s + p.amount, 0);
    if (linked <= e.amount) continue;
    issue({ code: "ENTRY_OVERLINKED", source: "CASH_ENTRY", sourceId: id, label: e.description, date: e.date, message: `Entri kas ${id}: Σ tautan tagihan ${linked} melebihi nominal ${e.amount}` });
    let left = e.amount;
    for (const p of ps) { const take = Math.min(p.amount, left); effective.set(p, take); left -= take; }
  }
  // 3) per tagihan: Σ tautan BERLAKU pada setiap tanggal ≤ total. Kelebihan: tautan (urut tanggal entri) dibatasi pada sisa tagihan per tanggal
  //    entrinya — tautan yang sudah diterima bertanggal ≤ tanggal itu, sehingga puncaknya di tanggal entri — agar 2-1100 tagihan tidak < 0.
  const linksOf = new Map<string, AccrualBillPayment[]>();
  const cancelOf = new Map<string, string | null>(bills.map((b) => [b.id, b.cancelDate]));
  for (const b of bills) {
    const links = valid.filter((p) => p.billId === b.id && effective.get(p)! > 0);
    const asLinks = (xs: readonly AccrualBillPayment[]) => xs.map((p) => ({ ...p, amount: effective.get(p)! }));
    const checkpoints = new Set<string>(links.map((p) => entryDate.get(p.cashEntryId)!));
    const over = [...checkpoints].sort().find((d) => billRemainingAt(b, asLinks(links), entryDate, d) < 0);
    if (over !== undefined) {
      issue({ code: "BILL_OVERPAID_ON_DATE", source: "BILL", sourceId: b.id, label: b.label, date: over, message: `Tagihan ${b.label}: Σ pembayaran tertaut melebihi total pada ${over}` });
      const accepted: AccrualBillPayment[] = [];
      for (const p of [...links].sort((x, y) => entryDate.get(x.cashEntryId)!.localeCompare(entryDate.get(y.cashEntryId)!))) {
        const at = entryDate.get(p.cashEntryId)!;
        const room = Math.max(0, billRemainingAt(b, asLinks(accepted), entryDate, at));
        effective.set(p, Math.min(effective.get(p)!, room));
        accepted.push(p);
      }
    }
    const kept = links.filter((p) => effective.get(p)! > 0);
    if (b.cancelDate != null) {
      const active = kept.filter((p) => !(p.reversal && p.reversal.date <= b.cancelDate!));
      if (active.length) {
        issue({ code: "BILL_CANCELLED_WITH_PAYMENTS", source: "BILL", sourceId: b.id, label: b.label, date: b.cancelDate, message: `Tagihan ${b.label} dibatalkan padahal masih punya pembayaran tertaut yang berlaku` });
        cancelOf.set(b.id, null); // pembatalan diabaikan: tagihan tetap terbuka
      }
    }
    linksOf.set(b.id, asLinks(kept));
  }
  const linkedByEntry = new Map<string, number>();
  for (const ls of linksOf.values()) {
    for (const p of ls) {
      linkedByEntry.set(p.cashEntryId, (linkedByEntry.get(p.cashEntryId) ?? 0) + p.amount);
      if (p.reversal) linkedByEntry.set(p.reversal.entryId, (linkedByEntry.get(p.reversal.entryId) ?? 0) + p.amount);
    }
  }

  const postings: BillPosting[] = [];
  const openingRows: OpeningPayableRow[] = [];
  for (const bill of bills) {
    const b = { ...bill, cancelDate: cancelOf.get(bill.id) ?? null };
    const links = linksOf.get(b.id) ?? [];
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
    // "per S−1" (x < S ≡ x ≤ prevDay(S), sama dengan opening.ts): tautan berlaku pada akhir S−1 = entri bertanggal < S yang belum dibalik sebelum S
    const cutoff = S;
    const paidBefore = links.filter((p) => entryDate.get(p.cashEntryId)! < cutoff && !(p.reversal && p.reversal.date < cutoff)).reduce((s, p) => s + p.amount, 0);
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
  // B-09: tautan pembayaran dikelompokkan per tagihan SEKALI (urutan masukan dipertahankan) — `billRemainingAt` per tagihan menyaring semua tautan (O(B×L)).
  const linksOf = new Map<string, AccrualBillPayment[]>();
  for (const p of payments) { const g = linksOf.get(p.billId); if (g) g.push(p); else linksOf.set(p.billId, [p]); }
  let total = 0;
  for (const b of bills) {
    if (!b.isOpening && b.billDate > d) continue;
    if (b.cancelDate != null && (b.cancelDate <= d || b.cancelDate < S)) continue;
    total += billRemainingAt(b, linksOf.get(b.id) ?? [], entryDate, d);
  }
  return total;
}
