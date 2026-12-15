/**
 * BUKU AKRUAL — jurnal penyesuaian akrual (WP-06, R6; fungsi MURNI). Lihat docs/RENCANA-AKRUAL.md §5.2 (R6), §5.3 (beban masih harus dibayar pembuka)
 * dan §8 WP-06. Keputusan pimpinan 7 Des 2026:
 *   (1) OPENING mengikuti §5.3: disimpan Dr beban / Cr 2-1400 bertanggal S. Pada S mesin membukukan bagian saldo awal Dr 3-2100 / Cr 2-1400
 *       (sumber ACCRUAL_OPENING) dan pembalik otomatis Dr 2-1400 / Cr beban (sumber ACCRUAL_JOURNAL) yang menetralkan pembayaran kas bulan pertama;
 *   (2) baris hanya AKUN PENYESUAIAN: pendapatan/beban (kecuali 4-1900), 1-1310, 2-1400 — `accrualJournalAccountBlock`;
 *   (3) pembalikan manual atas jurnal yang dibalik otomatis hanya sebelum tanggal 1 bulan berikutnya (`autoReverseDate`).
 * Pembalik otomatis TIDAK disimpan: diturunkan di sini. Pembalikan manual (koreksi) disimpan dan menggantikan pembalik otomatis.
 * Pagar yang sama ada di migrasi `20261210000000_accrual_journals` (trigger database).
 */
import type { CoaType, GlAccount } from "../ledger";
import { CODE_ACCRUED_EXPENSE, CODE_ACCRUED_REVENUE, CODE_REVENUE_CONTRA } from "./accounts";
import type { AccrualJournal, AccrualJournalKind, IssueSink } from "./types";

/** Tanggal pembalik otomatis: tanggal 1 bulan berikutnya. */
export function autoReverseDate(date: string): string {
  const y = Number(date.slice(0, 4)), m = Number(date.slice(5, 7));
  return m === 12 ? `${y + 1}-01-01` : `${y}-${String(m + 1).padStart(2, "0")}-01`;
}

/** Jenis yang bawaannya dibalik otomatis (OPENING selalu). */
export const AUTO_REVERSE_DEFAULT: Record<AccrualJournalKind, boolean> = { ACCRUED_EXPENSE: true, ACCRUED_REVENUE: true, OPENING: true, OTHER: false };

export const ACCRUAL_JOURNAL_KIND_LABEL: Record<AccrualJournalKind, string> = {
  ACCRUED_EXPENSE: "Beban masih harus dibayar",
  ACCRUED_REVENUE: "Pendapatan masih harus diterima",
  OPENING: "Beban masih harus dibayar pembuka (saldo awal)",
  OTHER: "Penyesuaian akrual lain",
};

/** Alasan akun ditolak pada baris jurnal penyesuaian akrual BARU, atau `null` bila boleh (akun kas/bank & status aktif diperiksa terpisah). */
export function accrualJournalAccountBlock(account: { code: string; type: CoaType }): string | null {
  if (account.code === CODE_ACCRUED_REVENUE || account.code === CODE_ACCRUED_EXPENSE) return null;
  if ((account.type === "PENDAPATAN" || account.type === "BEBAN") && account.code !== CODE_REVENUE_CONTRA) return null;
  return `akun ${account.code} tidak boleh dipakai pada jurnal penyesuaian akrual (hanya akun pendapatan/beban, ${CODE_ACCRUED_REVENUE}, ${CODE_ACCRUED_EXPENSE})`;
}

/** Aturan bentuk per jenis (selain akun yang diizinkan), atau `null` bila sah. Sama dengan trigger `accrual_journal_lines_*`. */
export function accrualJournalShapeError(
  kind: AccrualJournalKind,
  lines: readonly { code: string; type: CoaType; debit: number; credit: number }[],
): string | null {
  if (kind === "OPENING") {
    const bad = lines.find((l) => !((l.debit > 0 && l.type === "BEBAN") || (l.credit > 0 && l.code === CODE_ACCRUED_EXPENSE)));
    if (bad) return `jurnal akrual pembuka hanya boleh: debit akun beban, kredit ${CODE_ACCRUED_EXPENSE} (akun ${bad.code})`;
  }
  if ((kind === "ACCRUED_EXPENSE" || kind === "OPENING") && !lines.some((l) => l.code === CODE_ACCRUED_EXPENSE && l.credit > 0)) {
    return `jurnal beban masih harus dibayar wajib memuat kredit ${CODE_ACCRUED_EXPENSE}`;
  }
  if (kind === "ACCRUED_REVENUE" && !lines.some((l) => l.code === CODE_ACCRUED_REVENUE && l.debit > 0)) {
    return `jurnal pendapatan masih harus diterima wajib memuat debit ${CODE_ACCRUED_REVENUE}`;
  }
  return null;
}

export interface AdjustmentPosting {
  date: string;
  order: string;
  source: "ACCRUAL_JOURNAL" | "ACCRUAL_OPENING";
  sourceId: string;
  sourceLabel: string;
  description: string;
  /** Kaki bertanda (+ debit / − kredit). */
  legs: { accountId: string; amount: number }[];
}

/**
 * R6: posting setiap jurnal penyesuaian akrual. `plAccount(id)` = akun laba rugi (pendapatan/beban); `equityId` = 3-2100.
 * Kunci urut: OPENING `0!z-` (setelah bagian saldo awal R0), lainnya `5-` (setelah baris buku kas pada tanggal yang sama).
 */
export function adjustmentPostings(
  journals: readonly AccrualJournal[], S: string, equityId: string, plAccount: (accountId: string) => boolean,
  /** P0-2: masalah data → diagnostik ACCRUAL_JOURNAL_INVALID, jurnal (beserta pembaliknya) dilewati. Tanpa sink: `throw` (perilaku lama). */
  issue: IssueSink = (i) => { throw new Error(i.message); },
  /** PA-1: bagan akun + akun bagan yang dipetakan ke kas/bank — untuk memeriksa keseimbangan & akun yang diizinkan. */
  ctx?: AccrualJournalCheckContext,
): AdjustmentPosting[] {
  const out: AdjustmentPosting[] = [];
  for (const j of journals) {
    const bad = invalidAccrualJournal(j, S, ctx);
    if (bad) { issue({ code: "ACCRUAL_JOURNAL_INVALID", source: "ACCRUAL_JOURNAL", sourceId: j.id, label: j.label, date: bad.date, message: bad.message }); continue; }
    const signed = j.lines.map((l) => ({ accountId: l.accountId, amount: l.debit - l.credit }));
    const mirror = (legs: { accountId: string; amount: number }[]) => legs.map((l) => ({ accountId: l.accountId, amount: -l.amount }));
    const rev = j.reversal ?? null;
    const key = `${j.createdAt}${j.id}`;
    if (j.kind === "OPENING") {
      // Bagian saldo awal: kaki laba rugi (beban) diganti 3-2100 — laba sebelum S sudah dipindah ke 3-2100 oleh R0.
      const equity = signed.filter((l) => plAccount(l.accountId)).reduce((s, l) => s + l.amount, 0);
      const opening = [...signed.filter((l) => !plAccount(l.accountId)), { accountId: equityId, amount: equity }];
      out.push({ date: S, order: `0!z-${key}`, source: "ACCRUAL_OPENING", sourceId: `opening:jurnal:${j.id}`, sourceLabel: j.label, description: `Beban masih harus dibayar pembuka ${j.label}: ${j.description}`, legs: opening });
      if (rev) {
        out.push({ date: S, order: `0!z-${key}~`, source: "ACCRUAL_OPENING", sourceId: `opening:jurnal:${j.id}:batal`, sourceLabel: rev.label, description: `Pembalikan ${j.label}: ${rev.reason}`, legs: mirror(opening) });
      } else {
        out.push({ date: S, order: `5-${key}~`, source: "ACCRUAL_JOURNAL", sourceId: `${j.id}:balik`, sourceLabel: j.label, description: `Pembalik otomatis ${j.label}: ${j.description}`, legs: mirror(signed) });
      }
      continue;
    }
    out.push({ date: j.date, order: `5-${key}`, source: "ACCRUAL_JOURNAL", sourceId: j.id, sourceLabel: j.label, description: j.description, legs: signed });
    if (rev) {
      out.push({ date: rev.date, order: `5-${rev.createdAt}${rev.id}`, source: "ACCRUAL_JOURNAL", sourceId: rev.id, sourceLabel: rev.label, description: `Pembalikan ${j.label}: ${rev.reason}`, legs: mirror(signed) });
    } else if (j.autoReverse) {
      out.push({ date: autoReverseDate(j.date), order: `5-${key}~`, source: "ACCRUAL_JOURNAL", sourceId: `${j.id}:balik`, sourceLabel: j.label, description: `Pembalik otomatis ${j.label}: ${j.description}`, legs: mirror(signed) });
    }
  }
  return out;
}

export interface AccrualJournalCheckContext {
  coa: readonly GlAccount[];
  /** Akun bagan yang dipetakan ke akun kas/bank (`accounts[].coaAccountId`). */
  cashCoaIds: ReadonlySet<string>;
}

/**
 * Alasan jurnal penyesuaian akrual tidak dapat dibukukan (data bisnis), atau null.
 * PA-1 (audit P0, P-01): juga keseimbangan (Σ debit = Σ kredit) dan akun yang diizinkan — aturan yang SAMA dengan service
 * (`accrualJournalAccountBlock`, `accrualJournalShapeError`, larangan akun kas/bank). Data seperti ini hanya lolos bila pagar database dilewati;
 * dalam mode diagnostik jurnalnya dilewati (ACCRUAL_JOURNAL_INVALID) sehingga `post()` di derive.ts tidak pernah menerima jurnal tak seimbang.
 */
export function invalidAccrualJournal(j: AccrualJournal, S: string, ctx?: AccrualJournalCheckContext): { date: string; message: string } | null {
  if (j.lines.some((l) => l.debit < 0 || l.credit < 0 || (l.debit > 0) === (l.credit > 0))) return { date: j.date, message: `Jurnal akrual ${j.label}: baris tidak valid` };
  const dr = j.lines.reduce((s, l) => s + l.debit, 0), cr = j.lines.reduce((s, l) => s + l.credit, 0);
  if (dr !== cr) return { date: j.date, message: `Jurnal akrual ${j.label} tidak seimbang: debit Rp${dr.toLocaleString("id-ID")} ≠ kredit Rp${cr.toLocaleString("id-ID")}` };
  if (ctx) {
    const byId = new Map(ctx.coa.map((a) => [a.id, a]));
    for (const l of j.lines) {
      const a = byId.get(l.accountId);
      if (!a) return { date: j.date, message: `Jurnal akrual ${j.label}: akun ${l.accountId} tidak ada di bagan akun` };
      if (ctx.cashCoaIds.has(a.id)) return { date: j.date, message: `Jurnal akrual ${j.label}: akun ${a.code} dipetakan ke kas/bank dan tidak boleh dipakai pada jurnal penyesuaian akrual` };
      const block = accrualJournalAccountBlock(a);
      if (block) return { date: j.date, message: `Jurnal akrual ${j.label}: ${block}` };
    }
    const shape = accrualJournalShapeError(j.kind, j.lines.map((l) => ({ ...byId.get(l.accountId)!, debit: l.debit, credit: l.credit })));
    if (shape) return { date: j.date, message: `Jurnal akrual ${j.label}: ${shape}` };
  }
  const rev = j.reversal ?? null;
  if (j.kind === "OPENING") {
    if (j.date !== S) return { date: j.date, message: `Jurnal akrual pembuka ${j.label} bertanggal ${j.date}, bukan tanggal mulai buku akrual ${S}` };
    if (rev && rev.date !== S) return { date: rev.date, message: `Pembalikan jurnal akrual pembuka ${j.label} harus bertanggal ${S}` };
    return null;
  }
  if (j.date < S) return { date: j.date, message: `Jurnal akrual ${j.label} bertanggal sebelum buku akrual dimulai (${S})` };
  if (rev) {
    if (rev.date < j.date) return { date: rev.date, message: `Pembalikan ${rev.label} mendahului jurnal asalnya ${j.label}` };
    if (j.autoReverse && rev.date >= autoReverseDate(j.date)) return { date: rev.date, message: `Pembalikan ${rev.label} bertanggal setelah ${j.label} dibalik otomatis` };
  }
  return null;
}
