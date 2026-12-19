import { describe, expect, it } from "vitest";
import { EXCEPTION_REASONS, EXCEPTION_REASON_IDS, describeExceptionReason, isExceptionReason } from "@/lib/integration/exception-reasons";

/** Daftar alasan yang MASUK kotak pengecualian integrasi dikunci di sini (spec D12): menambah/mengurangi harus disengaja. */
describe("alasan pengecualian integrasi", () => {
  it("persis daftar yang disetujui (+ INVOICE_CANCELLED untuk pesanan yang invoicenya sudah dibatalkan, + INVOICE_NUMBER_COLLISION untuk nomor berikutnya yang sudah dipakai)", () => {
    expect([...EXCEPTION_REASON_IDS].sort()).toEqual([
      "ACCOUNT_NOT_CONFIGURED", "ACCOUNT_OPENING_DATE", "BOOKS_CLOSED", "EXTERNAL_ID_REUSED", "INVOICE_CANCELLED", "INVOICE_NUMBER_COLLISION", "KIND_MISMATCH",
      "KIND_NOT_SUPPORTED", "NUMBERING_NOT_CONFIRMED", "OVERPAYMENT", "PAID_AT_IN_FUTURE", "PRICE_MISMATCH", "REGISTRATION_MISMATCH",
    ]);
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
    // yang dapat diperbaiki di FMS: buka periode, atur akun/go-live, konfirmasi penomoran, saldo awal akun, jam yang kelewat, nomor invoice berikutnya yang bentrok
    expect(EXCEPTION_REASON_IDS.filter((id) => EXCEPTION_REASONS[id].fixableInFms).sort()).toEqual([
      "ACCOUNT_NOT_CONFIGURED", "ACCOUNT_OPENING_DATE", "BOOKS_CLOSED", "INVOICE_NUMBER_COLLISION", "NUMBERING_NOT_CONFIRMED", "PAID_AT_IN_FUTURE",
    ]);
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
