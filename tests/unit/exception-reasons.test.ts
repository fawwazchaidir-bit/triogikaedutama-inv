import { describe, expect, it } from "vitest";
import { EXCEPTION_REASONS, EXCEPTION_REASON_IDS, describeExceptionReason, isExceptionReason } from "@/lib/integration/exception-reasons";

/** Daftar alasan yang MASUK kotak pengecualian integrasi dikunci di sini (spec D12): menambah/mengurangi harus disengaja. */
describe("alasan pengecualian integrasi", () => {
  it("persis 18 alasan (13 v1.0 + PROGRAM_PERIOD_REQUIRED, PROGRAM_PERIOD_INVALID, SETTLED_BY_CREDIT_NOTE dari v1.1 + FRAUD_NOT_ACCEPTED (#113) dan TAX_PROFILE_MISMATCH (#110) dari v1.2); TIDAK ada ACCRUAL_PERIOD_CLOSED", () => {
    expect([...EXCEPTION_REASON_IDS].sort()).toEqual([
      "ACCOUNT_NOT_CONFIGURED", "ACCOUNT_OPENING_DATE", "BOOKS_CLOSED", "EXTERNAL_ID_REUSED", "FRAUD_NOT_ACCEPTED", "INVOICE_CANCELLED", "INVOICE_NUMBER_COLLISION", "KIND_MISMATCH",
      "KIND_NOT_SUPPORTED", "NUMBERING_NOT_CONFIRMED", "OVERPAYMENT", "PAID_AT_IN_FUTURE", "PRICE_MISMATCH", "PROGRAM_PERIOD_INVALID", "PROGRAM_PERIOD_REQUIRED",
      "REGISTRATION_MISMATCH", "SETTLED_BY_CREDIT_NOTE", "TAX_PROFILE_MISMATCH",
    ]);
    expect(EXCEPTION_REASON_IDS).toHaveLength(18);
    expect(isExceptionReason("ACCRUAL_PERIOD_CLOSED")).toBe(false);
  });

  it("yang TIDAK dicatat: BEFORE_GO_LIVE, CONCURRENT_DUPLICATE, galat autentikasi/idempotensi, dan nilai asing", () => {
    for (const r of ["BEFORE_GO_LIVE", "CONCURRENT_DUPLICATE", "IDEMPOTENCY_IN_PROGRESS", "VALIDATION", "INVOICE_NOT_FOUND", "", "toString", "__proto__"]) {
      expect(isExceptionReason(r), r).toBe(false);
    }
    expect(isExceptionReason(undefined)).toBe(false);
    expect(isExceptionReason(42)).toBe(false);
  });

  it("setiap alasan punya label dan petunjuk tindakan untuk Finance", () => {
    for (const id of EXCEPTION_REASON_IDS) {
      expect(EXCEPTION_REASONS[id].label.length, id).toBeGreaterThan(5);
      expect(EXCEPTION_REASONS[id].hint.length, id).toBeGreaterThan(20);
    }
  });

  it("setiap alasan menjelaskan PENYEBAB dan CARA MEMPERBAIKI (hint = gabungan keduanya) serta menyatakan apakah Proses ulang dapat berhasil setelah perbaikan di FMS", () => {
    for (const id of EXCEPTION_REASON_IDS) {
      const r = EXCEPTION_REASONS[id];
      expect(r.cause.length, `${id} cause`).toBeGreaterThan(30);
      expect(r.fix.length, `${id} fix`).toBeGreaterThan(30);
      expect(r.hint, id).toBe(`${r.cause} ${r.fix}`);
      expect(typeof r.fixableInFms, id).toBe("boolean");
    }
    // yang dapat diperbaiki di FMS: buka periode, atur akun/go-live, konfirmasi penomoran, saldo awal akun, jam yang kelewat, nomor invoice berikutnya yang bentrok,
    // [v1.1] produk ditandai "diakui saat terbit" (PROGRAM_PERIOD_REQUIRED), nota kredit dibatalkan (SETTLED_BY_CREDIT_NOTE). PROGRAM_PERIOD_INVALID: data jadwal di web yang keliru.
    expect(EXCEPTION_REASON_IDS.filter((id) => EXCEPTION_REASONS[id].fixableInFms).sort()).toEqual([
      "ACCOUNT_NOT_CONFIGURED", "ACCOUNT_OPENING_DATE", "BOOKS_CLOSED", "INVOICE_NUMBER_COLLISION", "NUMBERING_NOT_CONFIRMED", "PAID_AT_IN_FUTURE",
      "PROGRAM_PERIOD_REQUIRED", "SETTLED_BY_CREDIT_NOTE", "TAX_PROFILE_MISMATCH",
    ]);
    expect(EXCEPTION_REASONS.PROGRAM_PERIOD_INVALID.fixableInFms).toBe(false);
    // [v1.2, #113] FRAUD_NOT_ACCEPTED: isi kiriman itu sendiri yang belum sah (status kartu belum accept); perbaikannya di web/Midtrans, bukan di FMS.
    expect(EXCEPTION_REASONS.FRAUD_NOT_ACCEPTED.fixableInFms).toBe(false);
    expect(EXCEPTION_REASONS.FRAUD_NOT_ACCEPTED.fix).toMatch(/dasbor Midtrans.*Tandai selesai/);
    // [v1.2, #110] TAX_PROFILE_MISMATCH: dapat diperbaiki di FMS (profil pajak dikoreksi Administrator, lalu Proses ulang); bila lembaga memang PKP, jalannya manual + keputusan baru.
    expect(EXCEPTION_REASONS.TAX_PROFILE_MISMATCH.fixableInFms).toBe(true);
    expect(EXCEPTION_REASONS.TAX_PROFILE_MISMATCH.fix).toMatch(/Ubah profil pajak.*Proses ulang.*Tandai selesai/);
    expect(EXCEPTION_REASONS.PROGRAM_PERIOD_REQUIRED.fix).toMatch(/diakui saat terbit.*Proses ulang/);
    expect(EXCEPTION_REASONS.SETTLED_BY_CREDIT_NOTE.fix).toMatch(/membatalkannya.*Proses ulang/);
    expect(EXCEPTION_REASONS.INVOICE_NUMBER_COLLISION.fix).toMatch(/Penomoran.*Proses ulang/);
    expect(EXCEPTION_REASONS.BOOKS_CLOSED.fix).toMatch(/Buka kembali.*Tutup Buku/);
  });

  it("describeExceptionReason: alasan katalog apa adanya; BEFORE_GO_LIVE dan kode tak dikenal punya keterangan cadangan (tidak pernah kosong)", () => {
    expect(describeExceptionReason("OVERPAYMENT")).toBe(EXCEPTION_REASONS.OVERPAYMENT);
    expect(describeExceptionReason("BEFORE_GO_LIVE")).toMatchObject({ label: "Pembayaran sebelum tanggal go-live", fixableInFms: true });
    const unknown = describeExceptionReason("KODE_ASING");
    expect(unknown.label).toBe("Ditolak (KODE_ASING)");
    expect(unknown.cause.length).toBeGreaterThan(20);
    expect(unknown.fix.length).toBeGreaterThan(20);
    expect(describeExceptionReason("toString").label).toBe("Ditolak (toString)"); // bukan properti Object
  });
});
