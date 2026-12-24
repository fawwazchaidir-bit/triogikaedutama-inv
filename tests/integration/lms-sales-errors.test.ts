import { describe, expect, it } from "vitest";
import { AppError } from "@/server/errors";
import { toLmsError } from "@/server/services/lms-sales";

/** LMS-R7 (T15-7): pemetaan galat mesin bersama → bentuk LMS. */
describe("toLmsError", () => {
  const map = (e: AppError) => toLmsError(e) as AppError;
  it("VALIDATION/CONFLICT tanpa alasan → 422 PROCESSING_REJECTED (bukan AMOUNT_MISMATCH)", () => {
    expect(map(new AppError("VALIDATION", "x"))).toMatchObject({ status: 422, extra: { reason: "PROCESSING_REJECTED" } });
    expect(map(new AppError("CONFLICT", "Pelanggan sudah diarsipkan"))).toMatchObject({ status: 422, extra: { reason: "PROCESSING_REJECTED" } });
  });
  it("CLIENT_INACTIVE → 422 CLIENT_INACTIVE (masuk katalog); CONCURRENT_DUPLICATE tetap 409; BOOKS_CLOSED → PERIOD_CLOSED", () => {
    expect(map(new AppError("CONFLICT", "x", undefined, { reason: "CLIENT_INACTIVE" }))).toMatchObject({ status: 422, extra: { reason: "CLIENT_INACTIVE" } });
    expect(map(new AppError("CONFLICT", "x", undefined, { reason: "CONCURRENT_DUPLICATE" }))).toMatchObject({ status: 409 });
    expect(map(new AppError("CONFLICT", "x", undefined, { reason: "BOOKS_CLOSED" }))).toMatchObject({ status: 422, extra: { reason: "PERIOD_CLOSED" } });
  });
});
