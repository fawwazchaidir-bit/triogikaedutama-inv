/**
 * BUKU AKRUAL — beban dibayar di muka (WP-08, R9 dan bagian 1-1500 R0; fungsi MURNI). Lihat docs/RENCANA-AKRUAL.md §5.1, §5.2 R9, §5.3, §8 WP-08.
 *
 *   R9  entri kas keluar (akun lawan BEBAN) dengan jadwal prabayar yang DISETUJUI bersama entrinya:
 *       • pada `entryDate` : buku kas tetap (Dr beban / Cr kas). Di buku akrual bagian yang DITANGGUHKAN memakai Dr 1-1500 menggantikan Dr beban.
 *         Bagian yang ditangguhkan = nominal jadwal − catch-up (hari manfaat ≤ tanggal entri, rumus §5.1) → catch-up & sisa nominal entri tetap beban
 *         pada tanggal entri, sehingga tetap SATU jurnal per entri per bulan.
 *       • per segmen bulanan (rumus §5.1, akhir segmen = min(akhir bulan, akhir manfaat), dipotong pada S−1) : Dr akun beban entri / Cr 1-1500.
 *       • perubahan jadwal (seq berikutnya, berlaku sejak A): selisih nominal Dr/Cr 1-1500 lawan beban pada A, lalu SISA disebar atas hari manfaat ≥ A;
 *         manfaat yang berakhir sebelum A ("hentikan jadwal") → sisa dibebankan seluruhnya pada A. Sampai WP-10 semua perubahan berlaku sejak tanggal entri
 *         (seq terbaru menggantikan seluruh jadwal).
 *       • pembalikan entri pada R : amortisasi berhenti (segmen yang memuat R tidak dibukukan); kaki Cr beban baris pembalik di buku akrual dipecah menjadi
 *         Cr 1-1500 sisa + Cr beban bagian yang sudah diamortisasi → 1-1500 entri itu nol, laba rugi entri + pembaliknya nol.
 *   R0  entri < S: 1-1500 sebesar sisa per S−1 (Dr 1-1500 / Cr 3-2100, opening.ts).
 *
 * Keputusan pimpinan 7 Des 2026: entri tidak boleh sekaligus tertaut tagihan pemasok dan berjadwal (derive.ts menolak); nominal jadwal ≤ nominal entri.
 * Pagar yang sama ada di migrasi `20261212000000_prepaid_schedules` (trigger database).
 */
import type { GlEntry } from "../ledger";
import { LineRecognizer, planTimeline, prevDay, type RecognitionPlan } from "./recognition";
import type { AccrualPrepaidSchedule, IssueSink } from "./types";

export type PrepaidMovementKind = "PREPAY" | "AMORTIZE" | "ADJUST" | "REVERSE";
/** Mutasi saldo 1-1500 satu entri (BERTANDA: + menambah, − mengurangi). */
export interface PrepaidMovement { date: string; kind: PrepaidMovementKind; amount: number }
export interface PrepaidTrack {
  entryId: string; label: string; entryDate: string; counterAccountId: string; entryAmount: number;
  /** Versi jadwal yang berlaku terakhir (seq terbesar). */
  current: { seq: number; coverageStart: string; coverageEnd: string; amount: number };
  reversal: { entryId: string; date: string } | null;
  movements: PrepaidMovement[];
}

export interface PrepaidPosting {
  date: string; order: string; sourceId: string; sourceLabel: string; description: string;
  /** Kaki bertanda (+ debit / − kredit). */
  legs: { accountId: string; amount: number }[];
}

export interface OpeningPrepaidRow { entryId: string; label: string; entryDate: string; counterAccountId: string; amount: number; amortizedBefore: number; remaining: number }

export interface PrepaidPlan {
  /** Amortisasi & penyesuaian jadwal (sumber PREPAID_AMORTIZATION). */
  postings: PrepaidPosting[];
  /** R9: entri kas (asli & pembaliknya) → nilai yang dipindah dari akun beban ke 1-1500 pada kaki lawannya. */
  atEntry: Map<string, number>;
  /** R0: entri < S yang masih punya sisa per S−1. */
  opening: { rows: OpeningPrepaidRow[]; total: number };
  tracks: PrepaidTrack[];
}

/** Sisa 1-1500 satu entri pada akhir tanggal d. */
export const prepaidRemainingAt = (t: PrepaidTrack, d: string): number => t.movements.filter((m) => m.date <= d).reduce((s, m) => s + m.amount, 0);

/** Saldo 1-1500 yang SEHARUSNYA menurut sub-buku jadwal pada tanggal d ≥ S (I-6). */
export const expectedPrepaid = (tracks: readonly PrepaidTrack[], d: string): number => tracks.reduce((s, t) => s + prepaidRemainingAt(t, d), 0);

const toPlan = (v: AccrualPrepaidSchedule["versions"][number]): RecognitionPlan => ({
  seq: v.seq, recognition: "PROGRAM", programStart: v.coverageStart, programEnd: v.coverageEnd, effectiveFrom: v.effectiveFrom,
});

export function planPrepaid(args: {
  schedules: readonly AccrualPrepaidSchedule[];
  entries: readonly GlEntry[];
  startDate: string;
  isExpense: (accountId: string) => boolean;
  ids: { prepaid: () => string };
  /** P0-2: masalah data → diagnostik (PREPAID_INVALID: jadwal dilewati; PREPAID_BELOW_AMORTIZED: sisa dibatasi 0). Tanpa sink: `throw` (perilaku lama). */
  issue?: IssueSink;
}): PrepaidPlan {
  const { schedules, startDate: S } = args;
  const issue: IssueSink = args.issue ?? ((i) => { throw new Error(i.message); });
  const entries = new Map(args.entries.map((e) => [e.id, e]));
  const postings: PrepaidPosting[] = [];
  const atEntry = new Map<string, number>();
  const tracks: PrepaidTrack[] = [];
  const seen = new Set<string>();

  for (const sch of schedules) {
    const e = entries.get(sch.cashEntryId);
    const what = `Jadwal prabayar ${sch.label}`;
    const bad = invalidPrepaidSchedule(sch, (id) => entries.get(id), seen, args.isExpense);
    if (bad) { issue({ code: "PREPAID_INVALID", source: "PREPAID_AMORTIZATION", sourceId: sch.cashEntryId, label: sch.label, date: e?.date ?? S, message: `${what}${bad}` }); continue; }
    if (!e) continue; // tidak terjangkau: invalidPrepaidSchedule sudah menolak
    seen.add(e.id);
    const versions = [...sch.versions].sort((a, b) => a.seq - b.seq);
    const r = sch.reversal;

    const amountOf = new Map(versions.map((v) => [v.seq, v.amount]));
    const timeline = planTimeline(versions.map(toPlan), e.date);
    const moves: PrepaidMovement[] = [];
    const expense = e.counterAccountId;
    const order = `6-${e.createdAt}${e.id}`;
    const usedIds = new Map<string, number>(); // P2 C-08: posting kedua dst. pada tanggal & akhiran yang sama → `#2`, `#3` (jurnal terpisah di Buku Jurnal)
    const post = (date: string, idSuffix: string, description: string, amount: number) => {
      if (amount === 0) return;
      const base = `${e.id}@${date}${idSuffix}`;
      const n = (usedIds.get(base) ?? 0) + 1;
      usedIds.set(base, n);
      postings.push({
        date, order, sourceId: n === 1 ? base : `${base}#${n}`, sourceLabel: sch.label, description,
        legs: [{ accountId: expense, amount }, { accountId: args.ids.prepaid(), amount: -amount }],
      });
    };

    // Pada tanggal entri: bagian ditangguhkan = nominal jadwal − catch-up (lewat penggantian kaki lawan baris buku kas, bukan jurnal tersendiri).
    let base = amountOf.get(timeline[0]!.plan.seq)!;
    const rec = new LineRecognizer(base, prevDay(S));
    const catchUp = rec.start(timeline[0]!.plan, e.date, true);
    moves.push({ date: e.date, kind: "PREPAY", amount: base - catchUp });
    atEntry.set(e.id, base - catchUp);

    let ti = 1;
    let reversed = false;
    for (;;) {
      const sw = timeline[ti]?.from ?? null;
      const seg = rec.nextEnd();
      const day = [sw, seg, r && !reversed ? r.date : null].filter((x): x is string => x !== null).sort()[0];
      if (day === undefined) break;
      if (r && !reversed && r.date === day) { // pembalikan lebih dulu: segmen yang memuat R & perubahan sejak R tidak dibukukan
        const rem = rec.deferred;
        moves.push({ date: day, kind: "REVERSE", amount: -rem });
        atEntry.set(r.entryId, rem);
        rec.stop();
        reversed = true;
        break;
      }
      if (sw === day) {
        const plan = timeline[ti]!.plan;
        const next = amountOf.get(plan.seq)!;
        const delta = next - base;
        base = next;
        let adjust = delta;
        if (rec.deferred + delta < 0) {
          issue({ code: "PREPAID_BELOW_AMORTIZED", source: "PREPAID_AMORTIZATION", sourceId: e.id, label: sch.label, date: day, message: `${what}: nominal baru (${next}) lebih kecil daripada bagian yang sudah diamortisasi` });
          // Perlakuan aman: sisa 1-1500 dibatasi 0 — seluruh sisa yang ada dibebankan pada tanggal perubahan (bagian yang sudah dibebankan tidak dikembalikan).
          adjust = -rec.deferred;
        }
        rec.deferred += adjust;
        if (adjust !== 0) {
          moves.push({ date: day, kind: "ADJUST", amount: adjust });
          post(day, "~adj", `Penyesuaian jadwal prabayar ${sch.label}`, -adjust);
        }
        const taken = rec.start(plan, day, false);
        if (taken !== 0) {
          moves.push({ date: day, kind: "AMORTIZE", amount: -taken });
          post(day, "", `Amortisasi beban dibayar di muka ${sch.label}`, taken);
        }
        ti++;
        continue;
      }
      const amount = rec.recognize(day);
      moves.push({ date: day, kind: "AMORTIZE", amount: -amount });
      post(day, "", `Amortisasi beban dibayar di muka ${sch.label}`, amount);
    }

    const last = versions[versions.length - 1]!;
    tracks.push({
      entryId: e.id, label: sch.label, entryDate: e.date, counterAccountId: expense, entryAmount: e.amount,
      current: { seq: last.seq, coverageStart: last.coverageStart, coverageEnd: last.coverageEnd, amount: last.amount },
      reversal: r, movements: moves,
    });
  }

  const openingRows: OpeningPrepaidRow[] = [];
  for (const t of tracks) {
    if (t.entryDate >= S) continue;
    const before = t.movements.filter((m) => m.date < S);
    const remaining = before.reduce((s, m) => s + m.amount, 0);
    if (remaining === 0) continue;
    const amortizedBefore = -before.filter((m) => m.kind === "AMORTIZE").reduce((s, m) => s + m.amount, 0);
    openingRows.push({ entryId: t.entryId, label: t.label, entryDate: t.entryDate, counterAccountId: t.counterAccountId, amount: t.current.amount, amortizedBefore, remaining });
  }
  return { postings, atEntry, opening: { rows: openingRows, total: openingRows.reduce((s, r) => s + r.remaining, 0) }, tracks };
}

/**
 * Alasan jadwal prabayar tidak dapat dibukukan (data bisnis) — akhiran pesan setelah "Jadwal prabayar <label>", sama dengan sebelum P0-2 — atau null.
 * Juga dipakai `derive.ts` untuk menyaring jadwal yang entrinya tertaut tagihan.
 */
export function invalidPrepaidSchedule(
  sch: AccrualPrepaidSchedule, entryOf: (id: string) => GlEntry | undefined, seen: ReadonlySet<string>, isExpense: (accountId: string) => boolean,
): string | null {
  const e = entryOf(sch.cashEntryId);
  if (!e) return ` merujuk entri kas yang tidak berlaku (${sch.cashEntryId})`;
  if (seen.has(e.id)) return ": entri kas memiliki lebih dari satu jadwal";
  if (e.entryType !== "ENTRY" || e.direction !== "OUT") return ": entri kas harus pengeluaran (bukan pembalik)";
  if (!isExpense(e.counterAccountId)) return ": akun lawan entri bukan akun beban";
  if (sch.versions.length === 0) return ": tidak ada versi jadwal";
  const versions = [...sch.versions].sort((a, b) => a.seq - b.seq);
  for (const [i, v] of versions.entries()) {
    if (v.seq !== i + 1) return ": urutan jadwal tidak berurutan";
    if (!Number.isSafeInteger(v.amount) || v.amount <= 0 || v.amount > e.amount) return ": nominal jadwal tidak valid";
    if (!(v.coverageStart <= v.coverageEnd)) return ": periode manfaat tidak valid";
    if (v.effectiveFrom < e.date) return ": perubahan berlaku sebelum tanggal entri";
  }
  const r = sch.reversal;
  if (r) {
    const re = entryOf(r.entryId);
    if (!re || re.entryType !== "REVERSAL" || re.date !== r.date || re.counterAccountId !== e.counterAccountId || re.amount !== e.amount || re.direction !== "IN") {
      return ": entri pembalik tidak konsisten";
    }
    if (r.date < e.date) return ": dibalik sebelum tanggal entri";
  }
  return null;
}
