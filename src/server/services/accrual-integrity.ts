import "server-only";
import { env } from "../env";
import { getAccrualStartDate } from "./accrual-settings";
import { loadAccrualGl } from "./accrual-ledger";
import { errorDiagnostics, type AccrualDiagnostic } from "@/lib/accounting/accrual/types";
import { checkAccrualInvariants, preStartReversalLeaks, type InvariantViolation } from "@/lib/accounting/accrual/invariants";
import { monthEnd } from "@/lib/accounting/accrual/recognition";
import { todayIso } from "@/lib/format";

/**
 * ═══════════ INTEGRITAS BUKU AKRUAL BERJALAN (`db:reconcile` butir 12) ═══════════
 * P0-2 (B-04): buku akrual disusun SEKALI sampai hari ini dalam mode diagnostik; setiap diagnostik ERROR = galat reconcile.
 * P0-4 (B-05) menambahkan invarian I-1…I-6 per akhir bulan dari S sampai bulan berjalan + hari ini, dan pemeriksaan R10a (P0-1).
 */
export interface RunningAccrualCheck {
  asOf: string;
  startDate: string;
  /** Tanggal yang diperiksa invarian (akhir bulan S … bulan berjalan, ditambah hari ini). */
  dates: string[];
  diagnostics: AccrualDiagnostic[];
  /** P0-4: I-1, I-2, I-3, I-6 (galat). */
  errors: InvariantViolation[];
  /** P0-4: I-4, I-5 (peringatan). */
  warnings: InvariantViolation[];
  /** P0-1/P0-4: kaki 1-1300/2-1100/laba rugi pembalik jurnal pra-S yang lolos ke buku akrual (galat). */
  r10aLeaks: string[];
  /** Lama menyusun & memeriksa buku (ms). */
  ms: number;
}
const ERROR_CODES = new Set(["I-1", "I-2", "I-3", "I-6"]);

/** Akhir bulan dari bulan `S` sampai bulan `today` (inklusif), ditambah `today` — terurut, unik. */
export function monthEndsThrough(S: string, today: string): string[] {
  const out = new Set<string>();
  for (let d = monthEnd(S); d < today; d = monthEnd(`${nextMonth(d.slice(0, 7))}-01`)) out.add(d);
  out.add(today);
  return [...out].sort();
}
const nextMonth = (ym: string) => {
  const y = Number(ym.slice(0, 4)), m = Number(ym.slice(5, 7));
  return m === 12 ? `${y + 1}-01` : `${y}-${String(m + 1).padStart(2, "0")}`;
};

/** `null` bila buku akrual belum aktif atau hari ini < S (tidak ada yang diperiksa). */
export async function checkRunningAccrualBook(today: string = todayIso(env().APP_TIMEZONE)): Promise<RunningAccrualCheck | null> {
  const S = await getAccrualStartDate();
  if (!S || today < S) return null;
  const t0 = performance.now();
  const gl = await loadAccrualGl(today);
  const dates = monthEndsThrough(S, today);
  const violations = checkAccrualInvariants(gl.input, gl.result, dates);
  return {
    asOf: today, startDate: S, dates, diagnostics: errorDiagnostics(gl.result.diagnostics),
    errors: violations.filter((v) => ERROR_CODES.has(v.code)), warnings: violations.filter((v) => !ERROR_CODES.has(v.code)),
    r10aLeaks: preStartReversalLeaks(gl.input, gl.result),
    ms: Math.round(performance.now() - t0),
  };
}

/**
 * PA-2 (audit P0, P-02): alasan butir 12 dilewati — dicetak `db:reconcile` agar "bersih" tidak disangka sudah memeriksa buku akrual.
 * `null` = butir 12 berjalan.
 */
export async function runningAccrualSkipReason(today: string = todayIso(env().APP_TIMEZONE)): Promise<string | null> {
  const S = await getAccrualStartDate();
  if (!S) return "tanggal mulai buku akrual belum diisi";
  if (today < S) return `hari ini (${today}) sebelum tanggal mulai buku akrual (${S})`;
  return null;
}
