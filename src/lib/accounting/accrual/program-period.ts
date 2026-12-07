/**
 * BUKU AKRUAL WP-03 — aturan periode pelaksanaan program per baris invoice (fungsi MURNI; dipakai server dan form di browser).
 * docs/RENCANA-AKRUAL.md §8 WP-03, K-3:
 *  • periode = programStart..programEnd inklusif, keduanya diisi atau keduanya kosong; mulai ≤ selesai; rentang maksimal 366 hari;
 *    programStart BOLEH sebelum tanggal invoice (bagian yang sudah lewat diakui saat terbit — catch-up);
 *  • invoice bertanggal ≥ accrualStartDate: setiap baris PROGRAM WAJIB berperiode saat diajukan/diterbitkan;
 *  • tanpa periode hanya boleh untuk produk bertanda AT_ISSUE (diakui penuh saat terbit).
 * Pagar akhirnya CHECK/trigger database (migrasi 20261207000000_revenue_recognition_plans).
 */
import { isValidIsoDate } from "@/lib/finance/due-date";
import { daysInclusive, PROGRAM_MAX_DAYS, type RecognitionMethod } from "./recognition";

export interface ProgramPeriodInput { programStart: string | null; programEnd: string | null }

/** Pesan galat per kolom untuk isian periode SATU baris (kosong keduanya = sah di tingkat isian). */
export function programPeriodErrors(p: ProgramPeriodInput): { programStart?: string; programEnd?: string } {
  const { programStart: s, programEnd: e } = p;
  if (!s && !e) return {};
  if (!s) return { programStart: "Isi tanggal mulai program (atau kosongkan keduanya)" };
  if (!e) return { programEnd: "Isi tanggal selesai program (atau kosongkan keduanya)" };
  if (!isValidIsoDate(s)) return { programStart: "Tanggal mulai tidak valid" };
  if (!isValidIsoDate(e)) return { programEnd: "Tanggal selesai tidak valid" };
  if (s > e) return { programEnd: "Tanggal selesai tidak boleh sebelum tanggal mulai" };
  if (daysInclusive(s, e) > PROGRAM_MAX_DAYS) return { programEnd: `Rentang program maksimal ${PROGRAM_MAX_DAYS} hari` };
  return {};
}

/**
 * Cara pengakuan baris yang DITETAPKAN server: AT_ISSUE hanya bila produknya bertanda AT_ISSUE dan baris ditagih tanpa periode;
 * selain itu PROGRAM (produk AT_ISSUE yang tetap diberi periode diakui sepanjang periodenya).
 */
export function lineRecognition(productRecognition: RecognitionMethod | null | undefined, p: ProgramPeriodInput): RecognitionMethod {
  return productRecognition === "AT_ISSUE" && !p.programStart && !p.programEnd ? "AT_ISSUE" : "PROGRAM";
}

/** Apakah invoice bertanggal `invoiceDate` wajib berperiode program (buku akrual aktif dan tanggal ≥ mulai buku akrual). */
export const programPeriodRequired = (invoiceDate: string, accrualStartDate: string | null): boolean =>
  accrualStartDate !== null && invoiceDate >= accrualStartDate;

/** Pesan galat kelengkapan saat diajukan/diterbitkan (null = lengkap). */
export function programPeriodMissing(line: ProgramPeriodInput & { recognition: RecognitionMethod }, invoiceDate: string, accrualStartDate: string | null): string | null {
  if (line.recognition === "AT_ISSUE" || !programPeriodRequired(invoiceDate, accrualStartDate)) return null;
  return line.programStart && line.programEnd ? null : "Periode pelaksanaan program wajib diisi";
}
