import { describe, expect, it } from "vitest";
import { EXCEPTION_REASONS, EXCEPTION_REASON_IDS, isExceptionReason } from "@/lib/integration/exception-reasons";

/** Daftar alasan yang MASUK kotak pengecualian integrasi dikunci di sini (spec D12): menambah/mengurangi harus disengaja. */
describe("alasan pengecualian integrasi", () => {
  it("persis daftar yang disetujui (+ INVOICE_CANCELLED untuk pesanan yang invoicenya sudah dibatalkan)", () => {
    expect([...EXCEPTION_REASON_IDS].sort()).toEqual([
      "ACCOUNT_NOT_CONFIGURED", "ACCOUNT_OPENING_DATE", "BOOKS_CLOSED", "EXTERNAL_ID_REUSED", "INVOICE_CANCELLED", "KIND_MISMATCH", "KIND_NOT_SUPPORTED",
      "NUMBERING_NOT_CONFIRMED", "OVERPAYMENT", "PAID_AT_IN_FUTURE", "PRICE_MISMATCH", "REGISTRATION_MISMATCH",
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
});
