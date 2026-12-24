import { describe, expect, it } from "vitest";
import type { Customer, Invoice } from "@prisma/client";
import { assertRegistrationMatches, scheduleOf, type InvoiceForRegistration, type ParticipantPaymentInput } from "@/server/services/participant-payments";
import type { AppError } from "@/server/errors";

/** R7-C7(c): pembanding isi pendaftaran terhadap invoice tersimpan — fungsi murni (tanpa DB). */
const inv = (): InvoiceForRegistration => ({
  number: "00434", totalAmount: 3_250_000n,
  customer: { externalRef: "budi@example.com" } as Customer,
  items: [{ productCode: "WEB-17", unitPrice: 3_500_000n, discountAmount: 250_000n }],
} as unknown as Invoice & { customer: Customer; items: { productCode: string | null; unitPrice: bigint; discountAmount: bigint }[] });

const input = (program: Record<string, unknown> = {}): ParticipantPaymentInput => ({
  registration: {
    orderId: "9b1f0000-0000-4000-8000-000000000001", registeredAt: null,
    participant: { name: "Budi", email: "budi@example.com", phone: null, institution: null },
    program: { id: 17, title: "TOT", scheduleId: 42, scheduleStart: "2027-02-15", scheduleEnd: "2027-02-19", ...program },
    pricing: { programPrice: 3_500_000, discountAmount: 250_000, promoCode: null, totalBill: 3_250_000 },
  },
} as unknown as ParticipantPaymentInput);

const attempt = (i: ParticipantPaymentInput, stored: ReturnType<typeof scheduleOf> | null) => {
  try { assertRegistrationMatches(inv(), i, stored); return null; } catch (e) { return e as AppError; }
};

describe("scheduleOf", () => {
  it("nullish → null; nilai dipertahankan", () => {
    expect(scheduleOf({})).toEqual({ scheduleId: null, start: null, end: null });
    expect(scheduleOf({ scheduleId: undefined, scheduleStart: null, scheduleEnd: undefined })).toEqual({ scheduleId: null, start: null, end: null });
    expect(scheduleOf({ scheduleId: 42, scheduleStart: "2027-02-15", scheduleEnd: "2027-02-19" })).toEqual({ scheduleId: 42, start: "2027-02-15", end: "2027-02-19" });
  });
});

describe("assertRegistrationMatches: jadwal", () => {
  const stored = { scheduleId: 42, start: "2027-02-15", end: "2027-02-19" };
  it("jadwal sama → lolos; tanpa cuplikan tersimpan (null) → jadwal TIDAK dibandingkan (data lama)", () => {
    expect(attempt(input(), stored)).toBeNull();
    expect(attempt(input({ scheduleStart: "2030-01-01" }), null)).toBeNull();
  });
  it("tiap bidang jadwal yang berbeda dilaporkan tepat pada namanya, berurutan; undefined = null", () => {
    expect(attempt(input({ scheduleId: 43 }), stored)?.extra?.differences).toEqual(["program.scheduleId"]);
    expect(attempt(input({ scheduleStart: "2027-02-16" }), stored)?.extra?.differences).toEqual(["program.scheduleStart"]);
    expect(attempt(input({ scheduleEnd: "2027-02-20" }), stored)?.extra?.differences).toEqual(["program.scheduleEnd"]);
    expect(attempt(input({ scheduleId: undefined, scheduleStart: undefined, scheduleEnd: undefined }), stored)?.extra?.differences).toEqual(["program.scheduleId", "program.scheduleStart", "program.scheduleEnd"]);
    expect(attempt(input({ scheduleId: undefined }), { ...stored, scheduleId: null })).toBeNull();
  });
  it("galat: 422 VALIDATION, reason REGISTRATION_MISMATCH, fieldErrors per bidang; pesan menyebut Ubah jadwal hanya bila jadwal yang berbeda", () => {
    const e = attempt(input({ scheduleStart: "2027-02-16" }), stored)!;
    expect(e).toMatchObject({ status: 422, code: "VALIDATION", extra: { reason: "REGISTRATION_MISMATCH" }, fieldErrors: { "registration.program.scheduleStart": "Berbeda dari data tersimpan" } });
    expect(e.message).toMatch(/Ubah jadwal/);
    const price = input();
    (price.registration.pricing as { totalBill: number }).totalBill = 1;
    expect(attempt(price, stored)?.message).not.toMatch(/Ubah jadwal/);
  });
  it("urutan differences: harga lebih dulu, lalu program, email, kemudian jadwal", () => {
    const i = input({ id: 18, scheduleStart: "2027-02-16" });
    (i.registration.participant as { email: string }).email = "x@y.id";
    expect(attempt(i, stored)?.extra?.differences).toEqual(["program.id", "participant.email", "program.scheduleStart"]);
  });
});
