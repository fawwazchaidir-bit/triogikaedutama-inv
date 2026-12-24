import { formatRupiah } from "@/lib/finance/money";

/**
 * ═══════════ PAGAR PENGGUNAAN AKUN PENAMPUNG PAYMENT GATEWAY — keputusan (R7-G3; keputusan CEO #145, usulan W-9 OPSI B) ═══════════
 * Fungsi MURNI (tanpa basis data, tanpa "server-only"): memutuskan apakah sebuah penulisan MANUAL pada akun penampung (#108) sah, dan menyusun galat bakunya. Pembacaan penanda +
 * penguncian ada di `src/server/services/integration-clearing-accounts.ts` (`assertClearingEntryAllowed`, `assertClearingPaymentAllowed`, `assertClearingOpeningUnchanged`).
 *
 * Teks resmi keputusan #145: "Pada akun kas yang ditetapkan sebagai akun penampung (#108): (a) entri kas manual HANYA boleh berkategori 4-2100 (masuk) atau 6-1800 (keluar) untuk selisih
 * pencairan (#109); (b) pembayaran invoice manual HANYA pada invoice asal website (invoices.externalSource terisi), yaitu pelunasan yang belum otomatis (#143); (c) saldo awal dan tanggal
 * saldo awal tidak dapat diubah. Transfer (keluar, masuk, pembalikan) dan pembayaran dari mesin integrasi tidak dibatasi."
 *
 * Mengapa: uang pelanggan web masuk ke akun penampung lewat mesin integrasi dan keluar lewat TRANSFER ke rekening bank; entri kas manual dan pembayaran manual lain di akun itu
 * mencampur saldo Midtrans "dalam penyelesaian" dengan uang lain, padahal #108 justru memisahkannya.
 *
 * Lanjutan (R7-H1; keputusan CEO #155, melengkapi #145 — dicatat sesi audit di branch audit, BELUM di `main`): refund (`refundPayment`) yang dibayar KELUAR dari akun penampung hanya boleh untuk
 * invoice asal website (`invoices.externalSource` terisi), mis. refund peserta web yang dipotong Midtrans; refund invoice LOKAL dari akun penampung ditolak dengan pesan yang mengarahkan ke akun asal
 * pembayaran. Memakai fungsi keputusan yang SAMA dengan butir (b) (`clearingPaymentViolation`, jalur "REFUND") dan alasan baku yang sama; transfer, pembalikan, dan pembayaran mesin tetap tidak dibatasi.
 *
 * Bentuk galat (mengikuti pola R7-G1 `COA_USED_BY_CLEARING_ACCOUNT`): 422 VALIDATION dengan galat KOLOM + `extra.reason` stabil (BUKAN salah satu kode alasan kotak Pengecualian integrasi).
 * Pesan dan teks kolom MANDIRI — formulir Entri kas, Akun kas & bank, dan Setoran pajak menyembunyikan Notice atas bila ada galat kolom, jadi teks kolomnya sendiri menyebut akun
 * penampung, aturannya, dan jalan keluarnya. Kolom yang dipakai adalah kolom yang SUDAH tampil pada formulir: entri → `counterAccountId` (Kategori) dan `cashAccountId` (Akun kas/bank/"Dibayar dari";
 * satu-satunya kolom yang tampil pada formulir Setoran pajak) serta `direction` bila arahnya yang salah; pembayaran → `cashAccountId` ("Diterima di"); saldo awal → `openingBalance` / `openingDate`
 * (hanya yang diubah). PENGECUALIAN — DP TANPA galat kolom (`fieldErrors` kosong): galat DP muncul pada dialog "Ajukan untuk verifikasi?" dan "Setujui & terbitkan invoice?"
 * (`invoice-actions.tsx`), yang tidak memiliki kolom `dpCashAccountId` dan mengosongkan Notice atasnya begitu ada galat kolom — pesan akan hilang dan dialog diam saja. Dengan `fieldErrors` kosong
 * Notice dialog menampilkan `message`, dan jalur "Simpan & ajukan" di formulir invoice menampilkannya lewat toast; karena itu `message` DP memuat jalan keluarnya sendiri (ganti akun penerima DP
 * pada draft: staf lewat Edit draft, Finance Manager lewat Kembalikan ke staff). Tanpa mengubah UI (tidak ada fitur baru).
 */

/** Kategori selisih pencairan (#109): lebih → pendapatan lain-lain (uang MASUK); kurang → administrasi & biaya bank (uang KELUAR). */
export const CLEARING_IN_CODE = "4-2100";
export const CLEARING_OUT_CODE = "6-1800";

export const CLEARING_ENTRY_CATEGORY = "CLEARING_ACCOUNT_ENTRY_CATEGORY";
export const CLEARING_PAYMENT_NOT_WEB = "CLEARING_ACCOUNT_PAYMENT_NOT_WEB";
export const CLEARING_OPENING_LOCKED = "CLEARING_ACCOUNT_OPENING_LOCKED";
export type ClearingFenceReason = typeof CLEARING_ENTRY_CATEGORY | typeof CLEARING_PAYMENT_NOT_WEB | typeof CLEARING_OPENING_LOCKED;

/** Jalur pencatat pembayaran manual: pembayaran biasa, DP saat diajukan/diterbitkan, pengaitan akun pembayaran lama (alokasi), atau refund yang dibayar keluar dari akun (R7-H1, #155). */
export type ClearingPaymentChannel = "PAYMENT" | "DOWN_PAYMENT" | "ALLOCATION" | "REFUND";

export interface ClearingAccountRef { id: string; name: string }
export interface ClearingFenceViolation {
  reason: ClearingFenceReason;
  message: string;
  fieldErrors: Record<string, string>;
  /** Muatan tambahan galat (tanpa `reason`): dipakai pemanggil bersama `reason` sebagai `AppError.extra`. */
  extra: Record<string, unknown>;
}

// ───────────────────────────── (a) entri kas manual ─────────────────────────────

/** Aturan (a): uang MASUK hanya 4-2100, uang KELUAR hanya 6-1800. Kategori lain atau arah sebaliknya → tidak sah. */
export function isClearingEntryAllowed(a: { direction: "IN" | "OUT"; code: string }): boolean {
  return (a.direction === "IN" && a.code === CLEARING_IN_CODE) || (a.direction === "OUT" && a.code === CLEARING_OUT_CODE);
}

export function clearingEntryViolation(a: { account: ClearingAccountRef; direction: "IN" | "OUT"; counter: { code: string; name: string } }): ClearingFenceViolation | null {
  if (isClearingEntryAllowed({ direction: a.direction, code: a.counter.code })) return null;
  const name = a.account.name;
  const arah = a.direction === "IN" ? "uang masuk" : "uang keluar";
  const message = `Akun "${name}" adalah akun penampung payment gateway (keputusan CEO #108): entri kas manual di akun ini hanya boleh untuk selisih pencairan Midtrans (keputusan #109) — `
    + `uang MASUK berkategori ${CLEARING_IN_CODE} atau uang KELUAR berkategori ${CLEARING_OUT_CODE} — sedangkan entri ini ${arah} berkategori ${a.counter.code} (${a.counter.name}). `
    + `Aturan ini (keputusan CEO #145) menjaga saldo Midtrans agar tidak bercampur dengan uang lain. `
    + `Catat selisih pencairan dengan kategori itu, atau pilih akun kas/bank lain; uang antar-rekening dicatat lewat Transfer antar akun, bukan entri kas.`;
  const fieldErrors: Record<string, string> = {
    counterAccountId: `Akun penampung "${name}": hanya kategori ${CLEARING_IN_CODE} (uang masuk) atau ${CLEARING_OUT_CODE} (uang keluar) untuk selisih pencairan (keputusan CEO #145). Pilih kategori itu, atau pilih akun kas/bank lain.`,
    cashAccountId: `"${name}" adalah akun penampung payment gateway: entri manual hanya untuk selisih pencairan (${CLEARING_IN_CODE} masuk / ${CLEARING_OUT_CODE} keluar; keputusan CEO #145). Pilih akun kas/bank lain, atau catat uang antar-rekening lewat Transfer.`,
  };
  // Kategori selisih yang ARAHNYA terbalik: kolom Arah ikut ditandai (kategori itu sendiri sah pada akun penampung).
  if (a.counter.code === CLEARING_IN_CODE || a.counter.code === CLEARING_OUT_CODE) {
    fieldErrors.direction = `Pada akun penampung ${a.counter.code} hanya untuk ${a.counter.code === CLEARING_IN_CODE ? "uang masuk" : "uang keluar"} (keputusan CEO #145).`;
  }
  return {
    reason: CLEARING_ENTRY_CATEGORY, message, fieldErrors,
    extra: {
      account: { id: a.account.id, name }, direction: a.direction, category: { code: a.counter.code, name: a.counter.name },
      allowed: [{ direction: "IN", code: CLEARING_IN_CODE }, { direction: "OUT", code: CLEARING_OUT_CODE }],
    },
  };
}

// ───────────────────────────── (b) pembayaran invoice manual ─────────────────────────────

/** Aturan (b) dan refund (#155): hanya invoice asal website (`invoices.externalSource` terisi). Invoice yang dibuat di sistem ini (externalSource kosong) → tidak sah. */
export function isClearingPaymentAllowed(a: { externalSource: string | null | undefined }): boolean {
  return typeof a.externalSource === "string" && a.externalSource.length > 0;
}

/** Kolom galat per jalur. DOWN_PAYMENT = "" sengaja: TANPA galat kolom (lihat komentar kepala berkas), pesan DP tampil lewat `message`. */
const FIELD_OF: Record<ClearingPaymentChannel, string> = { PAYMENT: "cashAccountId", DOWN_PAYMENT: "", ALLOCATION: "accountId", REFUND: "cashAccountId" };

export function clearingPaymentViolation(a: {
  account: ClearingAccountRef; invoice: { id: string; number: string | null; externalSource: string | null }; channel: ClearingPaymentChannel;
  /** Hanya jalur REFUND: akun tempat pembayaran asal diterima (bila diketahui dan BUKAN akun penampung itu sendiri) — disebut dalam pesan sebagai jalan keluar. */
  origin?: ClearingAccountRef | null;
}): ClearingFenceViolation | null {
  if (isClearingPaymentAllowed({ externalSource: a.invoice.externalSource })) return null;
  const name = a.account.name;
  const inv = a.invoice.number ? `invoice ${a.invoice.number}` : "invoice ini";
  if (a.channel === "REFUND") return clearingRefundViolation({ account: a.account, invoice: a.invoice, inv, origin: a.origin ?? null });
  const what = a.channel === "DOWN_PAYMENT" ? "Down Payment (DP) yang dibukukan saat invoice diterbitkan" : a.channel === "ALLOCATION" ? "pengaitan pembayaran lama ke akun" : "pembayaran manual";
  const message = `Akun "${name}" adalah akun penampung payment gateway (keputusan CEO #108): ${what} hanya boleh pada invoice asal website — pelunasan yang belum otomatis (keputusan #143) — `
    + `sedangkan ${inv} dibuat di sistem ini. Pencatatan seperti ini mencampur saldo Midtrans dengan uang lain, jadi ditolak (keputusan CEO #145). `
    + `Pilih rekening kas/bank tempat uang benar-benar masuk (mis. rekening bank), bukan akun penampung.`
    + (a.channel === "DOWN_PAYMENT" ? ` Ganti akun penerima DP pada draft invoice: staf lewat Edit draft; bila invoice sedang diajukan, Finance Manager memakai Kembalikan ke staff agar staf menggantinya.` : "");
  // DP: TANPA galat kolom — dialog Ajukan/Setujui tidak punya kolom DP dan menyembunyikan Notice atas bila ada galat kolom (lihat komentar kepala berkas); `message` yang tampil.
  const field = FIELD_OF[a.channel];
  const fieldErrors: Record<string, string> = field === "" ? {} : {
    [field]: `"${name}" adalah akun penampung payment gateway: hanya invoice asal website yang boleh dicatat pembayarannya ke sini (keputusan CEO #145). Pilih rekening bank tempat uang benar-benar masuk.`,
  };
  return {
    reason: CLEARING_PAYMENT_NOT_WEB, message, fieldErrors,
    extra: { account: { id: a.account.id, name }, channel: a.channel, invoice: { id: a.invoice.id, number: a.invoice.number, externalSource: a.invoice.externalSource } },
  };
}

/**
 * Refund (R7-H1; keputusan CEO #155): pesan dan galat kolom untuk refund invoice LOKAL yang dibayar keluar dari akun penampung. Dipanggil `clearingPaymentViolation` (jalur "REFUND"). Teksnya MANDIRI
 * (kolom "Dibayar dari" pada dialog refund menampilkan galat kolom `cashAccountId`), menyebut #155 dan #145, dan mengarahkan ke akun asal pembayaran bila diketahui.
 */
function clearingRefundViolation(a: {
  account: ClearingAccountRef; invoice: { id: string; number: string | null; externalSource: string | null }; inv: string; origin: ClearingAccountRef | null;
}): ClearingFenceViolation {
  const name = a.account.name;
  const origin = a.origin && a.origin.id !== a.account.id ? a.origin : null;
  const jalanKeluar = origin
    ? `Bayarkan refund dari akun asal pembayaran ("${origin.name}") atau rekening kas/bank lain yang benar-benar mengeluarkan uang, bukan dari akun penampung.`
    : `Bayarkan refund dari rekening kas/bank yang benar-benar mengeluarkan uang (mis. akun tempat pembayaran asal diterima), bukan dari akun penampung.`;
  const message = `Akun "${name}" adalah akun penampung payment gateway (keputusan CEO #108): refund yang dibayar KELUAR dari akun ini hanya boleh untuk invoice asal website — refund peserta web yang dipotong Midtrans — `
    + `sedangkan ${a.inv} dibuat di sistem ini. Refund seperti ini mencampur saldo Midtrans dengan uang lain, jadi ditolak (keputusan CEO #155, yang melengkapi keputusan CEO #145). ${jalanKeluar}`;
  const fieldErrors: Record<string, string> = {
    cashAccountId: `"${name}" adalah akun penampung payment gateway: refund invoice yang dibuat di sistem ini tidak boleh dibayar dari sini (keputusan CEO #155, melengkapi #145). `
      + (origin ? `Pilih akun asal pembayaran ("${origin.name}") atau rekening lain yang benar-benar mengeluarkan uang.` : `Pilih rekening kas/bank yang benar-benar mengeluarkan uang.`),
  };
  return {
    reason: CLEARING_PAYMENT_NOT_WEB, message, fieldErrors,
    extra: { account: { id: a.account.id, name }, channel: "REFUND", invoice: { id: a.invoice.id, number: a.invoice.number, externalSource: a.invoice.externalSource }, origin: origin ? { id: origin.id, name: origin.name } : null },
  };
}

// ───────────────────────────── (c) saldo awal ─────────────────────────────

export type ClearingOpeningField = "openingBalance" | "openingDate";

/** Kolom saldo awal yang BERUBAH. Nilai yang tidak dikirim, atau dikirim SAMA dengan yang tersimpan, bukan perubahan (formulir Edit selalu mengirim keduanya). */
export function clearingOpeningChanges(a: { current: { openingBalance: bigint; openingDate: string }; next: { openingBalance?: bigint; openingDate?: string } }): ClearingOpeningField[] {
  const out: ClearingOpeningField[] = [];
  if (a.next.openingBalance !== undefined && a.next.openingBalance !== a.current.openingBalance) out.push("openingBalance");
  if (a.next.openingDate !== undefined && a.next.openingDate !== a.current.openingDate) out.push("openingDate");
  return out;
}

export function clearingOpeningViolation(a: {
  account: ClearingAccountRef; current: { openingBalance: bigint; openingDate: string }; next: { openingBalance?: bigint; openingDate?: string };
}): ClearingFenceViolation | null {
  const changed = clearingOpeningChanges({ current: a.current, next: a.next });
  if (changed.length === 0) return null;
  const name = a.account.name;
  const parts: string[] = [];
  if (changed.includes("openingBalance")) parts.push(`saldo awal ${formatRupiah(a.current.openingBalance, "PLAIN")} → ${formatRupiah(a.next.openingBalance!, "PLAIN")}`);
  if (changed.includes("openingDate")) parts.push(`tanggal saldo awal ${a.current.openingDate} → ${a.next.openingDate}`);
  const message = `Akun "${name}" adalah akun penampung payment gateway (keputusan CEO #108): saldo awal dan tanggal saldo awalnya tidak dapat diubah (keputusan CEO #145) — `
    + `saldo Midtrans harus murni berasal dari pembayaran website sejak akun dibuka. Perubahan yang ditolak: ${parts.join("; ")}. `
    + `Mengubah nama, catatan, default, atau status aktif tetap boleh. Bila saldo awal memang keliru, minta Administrator mencabut penanda akun penampung lebih dulu `
    + `(Pengaturan → Integrasi → Akun penampung payment gateway; kredensial aktif harus dialihkan dulu, dan akun yang sudah berjejak tidak dapat ditetapkan ulang).`;
  const fieldErrors: Record<string, string> = {};
  if (changed.includes("openingBalance")) fieldErrors.openingBalance = `Akun penampung payment gateway: saldo awal tidak dapat diubah (keputusan CEO #145). Kembalikan ke ${formatRupiah(a.current.openingBalance, "PLAIN")}; nama, catatan, dan status aktif tetap boleh diubah.`;
  if (changed.includes("openingDate")) fieldErrors.openingDate = `Akun penampung payment gateway: tanggal saldo awal tidak dapat diubah (keputusan CEO #145). Kembalikan ke ${a.current.openingDate}; nama, catatan, dan status aktif tetap boleh diubah.`;
  return {
    reason: CLEARING_OPENING_LOCKED, message, fieldErrors,
    extra: {
      account: { id: a.account.id, name }, changed,
      current: { openingBalance: Number(a.current.openingBalance), openingDate: a.current.openingDate },
      requested: { openingBalance: a.next.openingBalance === undefined ? null : Number(a.next.openingBalance), openingDate: a.next.openingDate ?? null },
    },
  };
}
