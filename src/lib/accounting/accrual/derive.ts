/**
 * BUKU AKRUAL — penurunan seluruh baris buku besar akrual (fungsi MURNI). Lihat docs/RENCANA-AKRUAL.md §3 dan §5.2.
 *
 * Buku akrual tidak disimpan: diturunkan dari data yang SAMA dengan buku kas, mulai S = accrualStartDate:
 *   R0  saldo awal akrual pada S (opening.ts)
 *   R1  invoice terbit (≥ S)       : Dr 1-1300 total / Cr 2-1210 pajak / per baris Cr 4-1100 catch-up + Cr 2-1300 sisanya
 *   R1b uang diterima < tgl invoice : Dr 2-1310 / Cr 1-1300 (pada tanggal invoice, setelah R1)
 *   R2  pengakuan per segmen        : Dr 2-1300 / Cr 4-1100 (akhir segmen; recognition.ts)
 *   R3  pembayaran & pembaliknya    : sisi kas SAMA PERSIS dengan buku kas (classifyPaymentForBook) / Cr 1-1300 (Cr 2-1310 bila sebelum tanggal invoice); tanpa kaki PPN.
 *       Baris yang tidak dihitung buku kas (pra-saldo-awal, pembalikan salah catat = R3c) → lawannya 3-2100 (koreksi saldo awal), sisi kas & PPh tetap dilewati;
 *       pembalik salah catat ≥ S atas pembayaran < S invoice < S juga mendapat kaki 2-1210 sebesar PPN-nya (lawan 3-2100, #89).
 *   R4  nota kredit                 : Dr 2-1210 PPN + Dr 2-1300 (≤ sisa ditangguhkan, pro-rata per baris) + Dr 4-1900 sisanya / Cr 1-1300
 *   R5  pembatalan (≥ S)            : Cr 1-1300 saldo piutang invoice / Dr 2-1210 sisa PPN (pajak − PPN nota kredit aktif − PPN baris dilewati buku kas yang
 *                                     selesai di saldo awal, #89) / Dr 2-1300 sisa ditangguhkan / Dr 4-1900 penyeimbang
 *   R6  jurnal penyesuaian akrual   : sebagaimana disimpan + pembalik otomatis tanggal 1 bulan berikutnya; OPENING = bagian saldo awal (adjustments.ts)
 *   R7  tagihan pemasok disetujui   : Dr beban per baris + Dr 1-1410 PPN / Cr 2-1100 total; batal = cermin (bills.ts). Tagihan pembuka → bagian R0.
 *   R8  entri kas tertaut tagihan   : bagian tertaut Dr 2-1100 menggantikan Dr beban; pembalikan entri = cermin (bills.ts)
 *   R9  entri kas berjadwal prabayar : bagian ditangguhkan Dr 1-1500 menggantikan Dr beban; amortisasi per segmen Dr beban / Cr 1-1500; pembalikan = sisa (prepaid.ts)
 *   R10 baris buku kas lain ≥ S     : IDENTIK dengan deriveLines (tanpa sumber INVOICE_PAYMENT yang diganti R3), kecuali kaki lawan entri tertaut (R8) / berjadwal (R9)
 *   R10a pembalik jurnal manual pra-S (K-9): jurnal REVERSAL ≥ S atas jurnal < S → kaki 1-1300, 2-1100, dan seluruh kaki PENDAPATAN/BEBAN dialihkan
 *       ke 3-2100 (koreksi saldo awal; R0 sudah menetralkan jurnal asalnya). Debit/kredit & nominal tetap; kaki neraca lain tetap di akunnya.
 *
 * Urutan kejadian dalam SATU hari untuk satu invoice: terbit (R1, R1b) → pembayaran → rencana baru berlaku → nota kredit → pembatalan → pengakuan akhir segmen.
 * Invoice < S tidak dijurnal R1; kejadiannya sebelum S dilipat ke saldo awal (sisa ditangguhkan per akhir S−1), kejadian ≥ S dijurnal biasa.
 */
import { deriveLines, CODE_OPENING_EQUITY, CODE_REVENUE, CODE_UNALLOCATED, type GlAccount, type GlLine } from "../ledger";
import { CODE_PPH_CREDIT, CODE_VAT_OUT } from "../tax";
import { classifyPaymentForBook } from "../payment-cash";
import { DEFAULT_TIMEZONE, todayIso } from "@/lib/format";
import { CODE_CUSTOMER_ADVANCE, CODE_DEFERRED_REVENUE, CODE_PAYABLE, CODE_PREPAID_EXPENSE, CODE_RECEIVABLE, CODE_REVENUE_CONTRA, CODE_VAT_IN } from "./accounts";
import { creditNoteSplit, dppPerLine } from "./allocation";
import { adjustmentPostings, invalidAccrualJournal } from "./adjustments";
import { planBills, replaceLinkedEntryLines } from "./bills";
import { planPrepaid, type PrepaidTrack } from "./prepaid";
import { buildAccrualOpening, type AccrualOpening } from "./opening";
import { isValidProgram, LineRecognizer, planTimeline, prevDay, type RecognitionPlan } from "./recognition";
import type {
  AccrualCreditNote, AccrualDiagnostic, AccrualInput, AccrualInvoice, AccrualLine, AccrualPayment, AccrualSource, ItemMovementKind, ItemTrack,
} from "./types";
import { deferredDelta, issueSink } from "./types";

export interface AccrualResult {
  lines: AccrualLine[];
  /** Buku kas lengkap yang dipakai R0/R10 (untuk pemeriksaan I-1). */
  cashLines: GlLine[];
  opening: AccrualOpening;
  /** Jejak porsi DPP per baris invoice (semua tanggal, termasuk < S) — dasar I-5 dan laporan pendapatan diterima di muka (WP-04). */
  items: ItemTrack[];
  /** Jejak saldo 1-1500 per entri berjadwal prabayar (semua tanggal, termasuk < S) — dasar I-6 1-1500 dan laporan beban dibayar di muka (WP-08). */
  prepaid: PrepaidTrack[];
  diagnostics: AccrualDiagnostic[];
}

/** `invoices.cancelledAt` (timestamp) → tanggal batal menurut zona waktu bisnis (Asia/Jakarta). */
export const cancelDateOf = (cancelledAt: Date, timeZone: string = DEFAULT_TIMEZONE): string => todayIso(timeZone, cancelledAt);

/** Tanggal batal efektif: invoice tidak dapat batal sebelum tanggalnya sendiri (invoice bertanggal maju yang dibatalkan lebih awal → batal pada tanggal invoice). */
export const effectiveCancelDate = (inv: Pick<AccrualInvoice, "invoiceDate" | "cancelDate">): string | null =>
  inv.cancelDate === null ? null : inv.cancelDate < inv.invoiceDate ? inv.invoiceDate : inv.cancelDate;

const settledOf = (p: AccrualPayment) => p.amount + p.withholding;

function accountId(coa: GlAccount[], code: string): string {
  const a = coa.find((x) => x.code === code);
  if (!a) throw new Error(`Akun sistem ${code} tidak ditemukan di bagan akun`);
  return a.id;
}

export interface DeriveOptions {
  /**
   * P0-2 (temuan B-04): `true` = data bisnis yang tidak sah menjadi diagnostik ERROR dan buku tetap tersusun (perlakuan aman, lihat types.ts).
   * SEMUA pemanggil produksi memakai `true` (dijaga test struktural). Bawaan `false` = mode ketat: `throw` dengan pesan yang sama seperti sebelum P0-2
   * (kompatibilitas test lama, RENCANA §2.4).
   */
  diagnose?: boolean;
  /**
   * B-09: baris buku kas `deriveLines(input)` yang SUDAH diturunkan pemanggil dari sumber yang sama (snapshot/transaksi yang sama) — tidak diturunkan
   * ulang. `deriveLines` hanya membaca bagian buku kas dari masukan, jadi hasilnya identik. Tanpa opsi: diturunkan di sini seperti sebelumnya.
   */
  cashLines?: ReturnType<typeof deriveLines>;
}

export function deriveAccrual(input: AccrualInput, opts: DeriveOptions = {}): AccrualResult {
  const S = input.startDate;
  const { coa } = input;
  const diagnostics: AccrualDiagnostic[] = [];
  const issue = issueSink(opts.diagnose === true, diagnostics);
  const ids = {
    receivable: accountId(coa, CODE_RECEIVABLE), deferred: accountId(coa, CODE_DEFERRED_REVENUE), advance: accountId(coa, CODE_CUSTOMER_ADVANCE),
    contra: accountId(coa, CODE_REVENUE_CONTRA), revenue: accountId(coa, CODE_REVENUE), vat: accountId(coa, CODE_VAT_OUT), pph: accountId(coa, CODE_PPH_CREDIT),
    equity: accountId(coa, CODE_OPENING_EQUITY), unallocated: accountId(coa, CODE_UNALLOCATED),
  };
  const cashLines = opts.cashLines ?? deriveLines(input);

  const invoices = new Map(input.invoices.map((i) => [i.id, i]));
  const paymentsOf = new Map<string, AccrualPayment[]>();
  for (const p of input.payments) {
    if (!invoices.has(p.invoiceId)) {
      // PAYMENT_ORPHAN: sisi kas tetap dibukukan (I-1), lawannya 1-1300 (R3 di bawah).
      issue({ code: "PAYMENT_ORPHAN", source: "INVOICE_PAYMENT", sourceId: p.id, label: p.label, date: p.date, message: `Pembayaran ${p.id} merujuk invoice yang tidak terbit (${p.invoiceId})` });
      continue;
    }
    // P2 C-14: pembayaran/refund/pembalik ≥ S bertanggal SETELAH tanggal batal efektif invoicenya (hanya lewat SQL/restore — service mewajibkan ISSUED)
    // → diagnostik; posting TIDAK berubah (sisi kas tetap I-1, lawan 1-1300 seperti biasa), I-3 menyimpang sebesar nilainya.
    const cancelled = effectiveCancelDate(invoices.get(p.invoiceId)!);
    if (p.date >= S && cancelled !== null && p.date > cancelled) {
      issue({ code: "PAYMENT_AFTER_CANCEL", source: "INVOICE_PAYMENT", sourceId: p.id, label: p.label, date: p.date, message: `Pembayaran ${p.label} bertanggal ${p.date} setelah invoicenya dibatalkan (${cancelled})` });
    }
    (paymentsOf.get(p.invoiceId) ?? paymentsOf.set(p.invoiceId, []).get(p.invoiceId)!).push(p);
  }
  const notesOf = new Map<string, AccrualCreditNote[]>();
  const noteProblem = (n: AccrualCreditNote, inv: AccrualInvoice | undefined): { date: string; message: string } | null => {
    if (!inv) return { date: n.date, message: `Nota kredit ${n.label} merujuk invoice yang tidak terbit` };
    if (n.date < S) return { date: n.date, message: `Nota kredit ${n.label} bertanggal sebelum buku akrual dimulai (${S})` };
    if (n.date < inv.invoiceDate) return { date: n.date, message: `Nota kredit ${n.label} bertanggal sebelum invoicenya` };
    if (!(n.vat >= 0 && n.amount >= n.vat)) return { date: n.date, message: `Nota kredit ${n.label}: nilai/PPN tidak valid` };
    const c = effectiveCancelDate(inv);
    if (c !== null && n.date > c) return { date: n.date, message: `Nota kredit ${n.label} bertanggal setelah invoicenya dibatalkan` };
    if (n.cancelDate != null) {
      if (n.cancelDate < n.date) return { date: n.cancelDate, message: `Nota kredit ${n.label} dibatalkan sebelum tanggal terbitnya` };
      if (c !== null && n.cancelDate > c) return { date: n.cancelDate, message: `Nota kredit ${n.label} dibatalkan setelah invoicenya dibatalkan` };
    }
    return null;
  };
  for (const n of input.creditNotes) {
    const bad = noteProblem(n, invoices.get(n.invoiceId));
    if (bad) { issue({ code: "CREDIT_NOTE_INVALID", source: "CREDIT_NOTE", sourceId: n.id, label: n.label, ...bad }); continue; } // dilewati
    (notesOf.get(n.invoiceId) ?? notesOf.set(n.invoiceId, []).get(n.invoiceId)!).push(n);
  }

  const lines: AccrualLine[] = [];
  const items: ItemTrack[] = [];
  /** Invoice yang dapat dibukukan (INVOICE_INVALID dilewati) — juga dasar saldo awal R0. */
  const booked: AccrualInvoice[] = [];
  const effectiveCancel = new Map<string, string | null>();
  const deferredAtStart: { invoiceId: string; itemId: string; amount: number }[] = [];

  /** Satu jurnal (hanya bila bertanggal ≥ S): kaki bertanda (+ debit / − kredit). */
  const post = (date: string, order: string, source: AccrualSource, sourceId: string, sourceLabel: string, description: string,
    legs: { accountId: string; amount: number; invoiceItemId?: string }[]) => {
    if (date < S) return;
    if (legs.reduce((s, l) => s + l.amount, 0) !== 0) throw new Error(`Jurnal akrual tidak seimbang (${source} ${sourceLabel})`);
    for (const l of [...legs.filter((x) => x.amount > 0), ...legs.filter((x) => x.amount < 0)]) { // sisi debit lebih dulu (seperti buku kas)
      lines.push({
        date, order, source, sourceId, sourceLabel, description, accountId: l.accountId,
        debit: l.amount > 0 ? l.amount : 0, credit: l.amount < 0 ? -l.amount : 0, ...(l.invoiceItemId ? { invoiceItemId: l.invoiceItemId } : {}),
      });
    }
  };

  // B-11 cabang B (keputusan #89): PPN baris pembayaran invoice < S yang DILEWATI buku kas (sebelum saldo awal akun penerimanya / pembalikan
  // salah catat) sudah SELESAI di saldo awal (R0 b1 memakai Σ PPN riwayat < S). Satu predikat untuk R5 (sisa PPN yang dibalik) dan R3c (kaki PPN).
  const openings = new Map(input.accounts.map((a) => [a.id, a.openingDate]));
  const bookStatus = (p: AccrualPayment) => classifyPaymentForBook({ date: p.date, accountId: p.accountId, ...(p.excluded ? { excluded: true } : {}) }, openings);
  const vatSettledInOpening = (p: AccrualPayment, inv: AccrualInvoice): boolean => {
    if (inv.invoiceDate >= S) return false;                                    // keputusan: invoice < S
    const st = bookStatus(p);
    if (st !== "BEFORE_OPENING" && st !== "SKIPPED_REVERSAL") return false;   // hanya baris yang dilewati buku kas
    if (p.date < S) return true;                                               // sama dengan dasar b1 (Σ PPN riwayat < S)
    const open = p.accountId ? openings.get(p.accountId) : undefined;          // ≥ S: hanya pembalik salah catat atas pembayaran yang pasti < S
    return st === "SKIPPED_REVERSAL" && open !== undefined && open <= S;       // (BEFORE_OPENING ≥ S / akun dibuka > S: di luar keputusan)
  };

  for (const inv of input.invoices) {
    const cancel = effectiveCancelDate(inv);
    effectiveCancel.set(inv.id, cancel);
    if (inv.invoiceDate < S && cancel !== null && cancel < S) continue; // batal sebelum buku akrual dimulai: tidak berpengaruh
    let dpp: number[];
    try {
      if (inv.items.length === 0) throw new Error(`Invoice ${inv.label} tidak memiliki baris`);
      dpp = dppPerLine(inv); // DPP negatif / diskon tambahan di luar rentang / nilai baris negatif
    } catch (e) {
      issue({ code: "INVOICE_INVALID", source: "INVOICE_ISSUE", sourceId: inv.id, label: inv.label, date: inv.invoiceDate, message: (e as Error).message });
      effectiveCancel.delete(inv.id);
      continue;
    }
    booked.push(inv);
    const payments = paymentsOf.get(inv.id) ?? [];
    const notes = [...(notesOf.get(inv.id) ?? [])].sort((a, b) => a.date.localeCompare(b.date) || a.createdAt.localeCompare(b.createdAt) || a.id.localeCompare(b.id));
    const cut = prevDay(S);

    const lineState = inv.items.map((it, k) => {
      const timeline = planTimeline(it.plans, inv.invoiceDate);
      if (inv.invoiceDate >= S) {
        const diag = (code: "PLAN_MISSING" | "PLAN_INVALID", message: string) => diagnostics.push({
          code, severity: "WARNING", source: "INVOICE_ISSUE", sourceId: inv.id, label: inv.label, date: inv.invoiceDate, message,
          invoiceId: inv.id, invoiceLabel: inv.label, itemId: it.id, lineNo: it.lineNo,
        });
        if (timeline.length === 0) diag("PLAN_MISSING", `Baris ${it.lineNo}: periode pelaksanaan program belum diisi — sementara diakui penuh pada tanggal invoice.`);
        else if (timeline.some((t) => t.plan.recognition === "PROGRAM" && !isValidProgram(t.plan))) diag("PLAN_INVALID", `Baris ${it.lineNo}: periode pelaksanaan program tidak valid — diakui penuh saat rencana itu berlaku.`);
      }
      const track: ItemTrack = { itemId: it.id, invoiceId: inv.id, lineNo: it.lineNo, dpp: dpp[k]!, movements: [] };
      items.push(track);
      return { item: it, rec: new LineRecognizer(dpp[k]!, cut), track, switches: timeline.slice(1), first: timeline[0]?.plan ?? null };
    });
    const move = (st: (typeof lineState)[number], date: string, kind: ItemMovementKind, amount: number) => { if (amount !== 0) st.track.movements.push({ date, kind, amount }); };

    // P2 C-08: posting pengakuan pertama hari itu = `${invoice}@${hari}` (tetap); posting berikutnya pada hari yang sama (fase lain) diberi
    // akhiran fase agar Buku Jurnal menampilkannya sebagai jurnal terpisah dengan deskripsinya sendiri. Total tidak berubah.
    const usedRec = new Set<string>();
    const PHASE_TAG: Record<string, string> = { "1-3": "jadwal", "1-4y": "nk-batal", "1-6": "segmen" };
    const postRecognition = (day: string, phase: string, recs: { st: (typeof lineState)[number]; amount: number }[], text: string) => {
      const legs = recs.flatMap(({ st, amount }) => [
        { accountId: ids.deferred, amount, invoiceItemId: st.item.id }, { accountId: ids.revenue, amount: -amount, invoiceItemId: st.item.id },
      ]);
      if (!legs.some((l) => l.amount !== 0)) return;
      const base = `${inv.id}@${day}`;
      const sid = usedRec.has(base) ? `${base}#${PHASE_TAG[phase] ?? phase}` : base;
      usedRec.add(base);
      post(day, `${phase}-${inv.id}`, "REVENUE_RECOGNITION", sid, inv.label, `${text} ${inv.label}`, legs);
    };

    // ── R1 + R1b pada tanggal invoice ──
    const D = inv.invoiceDate;
    const issueLegs: { accountId: string; amount: number; invoiceItemId?: string }[] = [{ accountId: ids.receivable, amount: inv.total }, { accountId: ids.vat, amount: -inv.tax }];
    for (const st of lineState) {
      const recognized = st.rec.start(st.first, D, true);
      move(st, D, "ISSUE_RECOGNIZED", recognized);
      move(st, D, "ISSUE_DEFERRED", st.track.dpp - recognized);
      issueLegs.push({ accountId: ids.revenue, amount: -recognized, invoiceItemId: st.item.id }, { accountId: ids.deferred, amount: -(st.track.dpp - recognized), invoiceItemId: st.item.id });
    }
    post(D, `1-0-${inv.id}`, "INVOICE_ISSUE", inv.id, inv.label, `Invoice terbit ${inv.label}`, issueLegs);
    const advance = payments.filter((p) => p.date < D).reduce((s, p) => s + settledOf(p), 0);
    post(D, `1-1-${inv.id}`, "INVOICE_ISSUE", `${inv.id}:uang-muka`, inv.label, `Uang muka pelanggan menjadi pelunasan ${inv.label}`,
      [{ accountId: ids.advance, amount: advance }, { accountId: ids.receivable, amount: -advance }]);

    // ── kejadian setelah terbit, menurut tanggal ──
    let noteIdx = 0;
    // Pembatalan nota kredit (jurnal balik persis bertanggal pembatalan), urut tanggal batal lalu waktu batal.
    const cancels = notes.filter((n) => n.cancelDate != null)
      .sort((a, b) => a.cancelDate!.localeCompare(b.cancelDate!) || (a.cancelledAt ?? "").localeCompare(b.cancelledAt ?? "") || a.id.localeCompare(b.id));
    let cancelIdx = 0;
    const posted = new Map<string, { toDeferred: number[]; toContra: number }>();
    for (;;) {
      const candidates: string[] = [];
      for (const st of lineState) {
        if (st.switches.length) candidates.push(st.switches[0]!.from);
        const e = st.rec.nextEnd();
        if (e) candidates.push(e);
      }
      if (noteIdx < notes.length) candidates.push(notes[noteIdx]!.date);
      if (cancelIdx < cancels.length) candidates.push(cancels[cancelIdx]!.cancelDate!);
      if (cancel !== null) candidates.push(cancel);
      if (candidates.length === 0) break;
      const day = candidates.reduce((a, b) => (b < a ? b : a));
      const recognitions: { st: (typeof lineState)[number]; amount: number }[] = [];

      for (const st of lineState) {
        while (st.switches.length && st.switches[0]!.from === day) {
          const plan: RecognitionPlan = st.switches.shift()!.plan;
          const amount = st.rec.start(plan, day, false);
          move(st, day, "RECOGNIZE", amount);
          recognitions.push({ st, amount });
        }
      }
      postRecognition(day, "1-3", recognitions, "Pengakuan pendapatan (perubahan jadwal)");

      // Nota kredit terbit dan pembatalan nota kredit pada hari yang sama diproses menurut URUTAN WAKTU sebenarnya (waktu terbit vs waktu batal;
      // nota yang sama: terbit lebih dulu), agar koreksi "batalkan lalu terbitkan ulang" memakai pendapatan ditangguhkan yang dipulihkan pembatalan.
      // Pembatalan: jurnal balik PERSIS (Dr 1-1300 / Cr 2-1210, Cr 2-1300 per baris, Cr 4-1900). Porsi yang kembali ditangguhkan diakui pada sisa hari
      // program; bila baris tidak lagi punya jadwal tertunda (program selesai / diakui saat terbit) → diakui pada tanggal batal (di akhir hari).
      const flushed: { st: (typeof lineState)[number]; amount: number }[] = [];
      const issueNote = (n: AccrualCreditNote, key: string) => {
        const split = creditNoteSplit(n.amount - n.vat, lineState.map((st) => st.rec.deferred));
        const legs: { accountId: string; amount: number; invoiceItemId?: string }[] = [{ accountId: ids.vat, amount: n.vat }];
        lineState.forEach((st, k) => {
          const amt = split.toDeferred[k]!;
          st.rec.deferred -= amt;
          move(st, day, "CREDIT_NOTE", amt);
          legs.push({ accountId: ids.deferred, amount: amt, invoiceItemId: st.item.id });
        });
        legs.push({ accountId: ids.contra, amount: split.toContra }, { accountId: ids.receivable, amount: -n.amount });
        post(day, key, "CREDIT_NOTE", n.id, n.label, `Nota kredit ${n.label} atas ${inv.label}`, legs);
        posted.set(n.id, split);
      };
      const cancelNote = (n: AccrualCreditNote, key: string) => {
        const split = posted.get(n.id);
        if (!split) throw new Error(`Nota kredit ${n.label} dibatalkan sebelum terbit`);
        const legs: { accountId: string; amount: number; invoiceItemId?: string }[] = [{ accountId: ids.vat, amount: -n.vat }];
        lineState.forEach((st, k) => {
          const amt = split.toDeferred[k]!;
          st.rec.deferred += amt;
          move(st, day, "CREDIT_NOTE_CANCEL", amt);
          legs.push({ accountId: ids.deferred, amount: -amt, invoiceItemId: st.item.id });
        });
        legs.push({ accountId: ids.contra, amount: -split.toContra }, { accountId: ids.receivable, amount: n.amount });
        post(day, key, "CREDIT_NOTE", `${n.id}:batal`, n.label, `Pembatalan nota kredit ${n.label} atas ${inv.label}`, legs);
        lineState.forEach((st, k) => { if (split.toDeferred[k]! > 0) flushed.push({ st, amount: 0 }); });
      };
      const dayIssues: AccrualCreditNote[] = [];
      while (noteIdx < notes.length && notes[noteIdx]!.date === day) dayIssues.push(notes[noteIdx++]!);
      const dayCancels: AccrualCreditNote[] = [];
      while (cancelIdx < cancels.length && cancels[cancelIdx]!.cancelDate === day) dayCancels.push(cancels[cancelIdx++]!);
      const events = [
        ...dayIssues.map((n, i) => ({ n, cancel: false, ts: n.createdAt, seq: i })),
        ...dayCancels.map((n, i) => ({ n, cancel: true, ts: n.cancelledAt ?? "", seq: i })),
      ];
      const issuedToday = new Set(dayIssues.map((n) => n.id));
      // waktu batal tidak mungkin mendahului waktu terbit nota yang sama; tanpa waktu batal → setelah semua nota terbit hari itu
      const at = (e: (typeof events)[number]) => (e.cancel && (!e.ts || (issuedToday.has(e.n.id) && e.ts < e.n.createdAt)) ? "\uffff" : e.ts);
      events.sort((x, y) => at(x).localeCompare(at(y)) || Number(x.cancel) - Number(y.cancel) || x.seq - y.seq);
      events.forEach((e, i) => {
        const key = `1-4-${String(i).padStart(4, "0")}-${e.n.id}`;
        if (e.cancel) cancelNote(e.n, key); else issueNote(e.n, key);
      });
      if (flushed.length) {
        const recs = [...new Set(flushed.map((f) => f.st))].filter((st) => st.rec.nextEnd() === null && st.switches.length === 0).map((st) => {
          const amount = st.rec.flush();
          move(st, day, "RECOGNIZE", amount);
          return { st, amount };
        });
        postRecognition(day, "1-4y", recs, "Pengakuan pendapatan (nota kredit dibatalkan)");
      }

      if (cancel === day) {
        const settled = payments.filter((p) => p.date <= day).reduce((s, p) => s + settledOf(p), 0);
        const noted = notes.slice(0, noteIdx).filter((n) => n.cancelDate == null || n.cancelDate > day);
        const receivable = inv.total - settled - noted.reduce((s, n) => s + n.amount, 0);
        // #89: PPN baris yang dilewati buku kas sudah selesai di saldo awal → tidak dibalik lagi (tanpa residu 2-1210); penyeimbang 4-1900.
        const settledOutside = payments.filter((p) => p.date <= day && vatSettledInOpening(p, inv)).reduce((s, p) => s + p.vat, 0);
        const vatRemaining = inv.tax - noted.reduce((s, n) => s + n.vat, 0) - settledOutside;
        const legs: { accountId: string; amount: number; invoiceItemId?: string }[] = [{ accountId: ids.receivable, amount: -receivable }, { accountId: ids.vat, amount: vatRemaining }];
        let deferredTotal = 0;
        for (const st of lineState) {
          const amt = st.rec.deferred;
          st.rec.deferred = 0;
          st.rec.stop();
          st.switches = [];
          deferredTotal += amt;
          move(st, day, "CANCEL", amt);
          legs.push({ accountId: ids.deferred, amount: amt, invoiceItemId: st.item.id });
        }
        legs.push({ accountId: ids.contra, amount: receivable - vatRemaining - deferredTotal });
        post(day, `1-5-${inv.id}`, "INVOICE_CANCEL", inv.id, inv.label, `Pembatalan ${inv.label}`, legs);
        if (noteIdx < notes.length) throw new Error(`Nota kredit ${notes[noteIdx]!.label} bertanggal setelah invoicenya dibatalkan`);
        if (cancelIdx < cancels.length) throw new Error(`Nota kredit ${cancels[cancelIdx]!.label} dibatalkan setelah invoicenya dibatalkan`);
        break;
      }

      const segment: { st: (typeof lineState)[number]; amount: number }[] = [];
      for (const st of lineState) {
        if (st.rec.nextEnd() === day) {
          const amount = st.rec.recognize(day);
          move(st, day, "RECOGNIZE", amount);
          segment.push({ st, amount });
        }
      }
      postRecognition(day, "1-6", segment, "Pengakuan pendapatan");
    }

    if (inv.invoiceDate < S) {
      for (const st of lineState) {
        const amount = st.track.movements.filter((m) => m.date < S).reduce((s, m) => s + deferredDelta(m), 0);
        deferredAtStart.push({ invoiceId: inv.id, itemId: st.item.id, amount });
      }
    }

  }

  // ── R3: pembayaran ≥ S ──
  const bookedIds = new Set(booked.map((i) => i.id));
  const cashCoa = new Map(input.accounts.map((a) => [a.id, a.coaAccountId]));
  for (const p of input.payments) {
    if (p.date < S) continue;
    const inv = invoices.get(p.invoiceId); // undefined = PAYMENT_ORPHAN (diagnostik di atas): lawan 1-1300
    const status = bookStatus(p);
    const s = settledOf(p);
    // #89: pembalik salah catat ≥ S atas pembayaran < S invoice < S membatalkan juga PPN yang "selesai" di saldo awal → kaki 2-1210 lawan 3-2100.
    const v = status === "COUNTED" || status === "NO_ACCOUNT" ? 0 : inv && bookedIds.has(inv.id) && vatSettledInOpening(p, inv) ? p.vat : 0;
    const target = inv && p.date < inv.invoiceDate ? ids.advance : ids.receivable;
    const legs = status === "COUNTED" || status === "NO_ACCOUNT"
      ? [{ accountId: status === "COUNTED" ? cashCoa.get(p.accountId!)! : ids.unallocated, amount: p.amount }, { accountId: ids.pph, amount: p.withholding }, { accountId: target, amount: -s }]
      : [{ accountId: ids.equity, amount: s - v }, { accountId: ids.vat, amount: v }, { accountId: target, amount: -s }]; // pra-saldo-awal / pembalikan salah catat (R3c): koreksi saldo awal
    const what = p.kind === "REFUND" ? "Refund pembayaran" : p.kind === "REFUND_REVERSAL" ? "Pembalikan refund" : s < 0 ? "Pembalikan pembayaran" : "Pembayaran";
    const note = status === "BEFORE_OPENING" ? " (sebelum saldo awal akun — koreksi saldo awal)" : status === "SKIPPED_REVERSAL" ? " (pembalikan salah catat — koreksi saldo awal)" : "";
    post(p.date, `1-2-${p.createdAt}${p.id}`, "INVOICE_PAYMENT", p.id, p.label, `${what} ${p.label}${note}`, legs);
  }

  // ── R6: jurnal penyesuaian akrual ──
  const pl = new Set(coa.filter((a) => a.type === "PENDAPATAN" || a.type === "BEBAN").map((a) => a.id));
  const journalCtx = { coa, cashCoaIds: new Set(input.accounts.map((a) => a.coaAccountId)) };
  const journalsOk = input.accrualJournals.filter((j) => !invalidAccrualJournal(j, S, journalCtx));
  for (const p of adjustmentPostings(input.accrualJournals, S, ids.equity, (id) => pl.has(id), issue, journalCtx)) post(p.date, p.order, p.source, p.sourceId, p.sourceLabel, p.description, p.legs);

  // ── R7: tagihan pemasok (akun 2-1100 & 1-1410 dicari hanya bila dipakai) ──
  const lazy = (code: string) => { let id: string | null = null; return () => (id ??= accountId(coa, code)); };
  const payableId = lazy(CODE_PAYABLE), vatInId = lazy(CODE_VAT_IN);
  const bills = input.vendorBills.length || input.billPayments.length
    ? planBills({ bills: input.vendorBills, payments: input.billPayments, entries: input.entries, startDate: S, ids: { payable: payableId(), equity: ids.equity, vatIn: vatInId }, issue })
    : null;
  for (const p of bills?.postings ?? []) post(p.date, p.order, "BILL", p.sourceId, p.sourceLabel, p.description, p.legs);

  // ── R9: beban dibayar di muka (akun 1-1500 dicari hanya bila dipakai). Entri tidak boleh sekaligus tertaut tagihan (keputusan 7 Des 2026). ──
  const prepaidId = lazy(CODE_PREPAID_EXPENSE);
  const isExpense = (id: string) => coa.find((a) => a.id === id)?.type === "BEBAN";
  const entryById = new Map(input.entries.map((e) => [e.id, e]));
  // PREPAID_AND_BILL_LINKED: entri berjadwal sekaligus tertaut tagihan.
  //  • mode diagnose: jadwal itu dilewati (tautan tagihan berlaku) + diagnostik;
  //  • mode ketat: PERSIS seperti sebelum P0-2 — semua jadwal direncanakan (validasi lengkap lebih dulu), baru konflik dilempar.
  let prepaid: ReturnType<typeof planPrepaid> | null;
  if (opts.diagnose === true) {
    const schedules = input.prepaidSchedules.filter((sch) => {
      if (!bills?.linkedByEntry.has(sch.cashEntryId)) return true;
      const e = entryById.get(sch.cashEntryId);
      issue({ code: "PREPAID_AND_BILL_LINKED", source: "PREPAID_AMORTIZATION", sourceId: sch.cashEntryId, label: sch.label, date: e?.date ?? S, message: `Entri kas ${sch.cashEntryId} tertaut tagihan pemasok sekaligus berjadwal prabayar` });
      return false;
    });
    prepaid = schedules.length ? planPrepaid({ schedules, entries: input.entries, startDate: S, isExpense, ids: { prepaid: prepaidId }, issue }) : null;
  } else {
    prepaid = input.prepaidSchedules.length ? planPrepaid({ schedules: input.prepaidSchedules, entries: input.entries, startDate: S, isExpense, ids: { prepaid: prepaidId }, issue }) : null;
    for (const id of prepaid?.atEntry.keys() ?? []) {
      if (bills?.linkedByEntry.has(id)) throw new Error(`Entri kas ${id} tertaut tagihan pemasok sekaligus berjadwal prabayar`);
    }
  }
  for (const p of prepaid?.postings ?? []) post(p.date, p.order, "PREPAID_AMORTIZATION", p.sourceId, p.sourceLabel, p.description, p.legs);

  // ── R0 saldo awal & R10 baris buku kas lain (R8: kaki lawan entri tertaut tagihan → 2-1100) ──
  const { lines: openingLines, opening } = buildAccrualOpening({
    coa, cashLines, startDate: S, invoices: booked, payments: input.payments, effectiveCancel, deferredAtStart, accrualJournals: journalsOk,
    ...(bills ? { payableBills: bills.opening, vatInId } : {}),
    ...(prepaid ? { prepaid: prepaid.opening, prepaidId } : {}),
  });
  let rest = cashLines.filter((l) => l.date >= S && l.source !== "INVOICE_PAYMENT");
  // R10a (K-9): pembalik jurnal manual pra-S = koreksi saldo awal. Set → pencarian O(1).
  const preStart = new Set(input.preStartReversalIds ?? []);
  if (preStart.size) {
    const payableCoa = coa.find((a) => a.code === CODE_PAYABLE)?.id;
    const redirect = (accId: string) => pl.has(accId) || accId === ids.receivable || (payableCoa !== undefined && accId === payableCoa);
    const memo = `Koreksi saldo awal (pembalik jurnal sebelum ${S})`;
    rest = rest.map((l) => (l.source === "MANUAL" && preStart.has(l.sourceId) && redirect(l.accountId)
      ? { ...l, accountId: ids.equity, description: `${l.description} — ${memo}` }
      : l));
  }
  let r10: AccrualLine[] = bills && bills.linkedByEntry.size ? replaceLinkedEntryLines(rest, input.entries, bills.linkedByEntry, payableId()) : rest.map((l) => ({ ...l }));
  if (prepaid && [...prepaid.atEntry.values()].some((v) => v !== 0)) r10 = replaceLinkedEntryLines(r10, input.entries, prepaid.atEntry, prepaidId());
  lines.push(...r10);
  const all = [...openingLines, ...lines].sort((a, b) => a.date.localeCompare(b.date) || a.order.localeCompare(b.order));
  return { lines: all, cashLines, opening, items, prepaid: prepaid?.tracks ?? [], diagnostics };
}

/** Baris buku besar akrual (urut tanggal lalu kunci urut). */
export const deriveAccrualLines = (input: AccrualInput): AccrualLine[] => deriveAccrual(input).lines;
