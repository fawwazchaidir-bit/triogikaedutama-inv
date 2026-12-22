/**
 * 18 kasus kontrak bersama LMS ↔ FMS (`tests/fixtures/kontrak-fixtures-lms-fms-v1.json`, salinan persis berkas koordinasi). Satu kasus = satu tes,
 * seluruhnya lewat route dengan permintaan bertanda tangan. Nilai selain kode HTTP dan `reason` bersifat semantik (lihat `cara_pakai` berkas).
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { prisma } from "@/server/db";
import { lockBooksThrough } from "../helpers/lock";
import {
  NOTHING, counts, fixtureBody, fixtures, receipt, send, setNow, setNowAfter, setupLms, type LmsBody, type LmsEnv, type LmsResponse,
} from "../helpers/lms-sales";

let env: LmsEnv;
beforeEach(async () => { env = await setupLms(); });
afterEach(() => { vi.useRealTimers(); });

const day = (d: Date | null) => d?.toISOString().slice(0, 10) ?? null;

async function accept(id: string): Promise<{ body: LmsBody; res: LmsResponse; inv: Awaited<ReturnType<typeof receipt>> }> {
  const body = fixtureBody(id);
  setNowAfter(body);
  const res = await send(env, body);
  expect(res.error).toBeUndefined();
  expect(res.status).toBe(201);
  return { body, res, inv: await receipt(res.data!.invoice_id) };
}

async function refuse(id: string, reason: string): Promise<void> {
  const body = fixtureBody(id);
  // C15 dibayar sebelum 2027: jam uji tetap sesudah waktu bayar.
  setNowAfter(body);
  const res = await send(env, body);
  expect(res.status).toBe(422);
  expect(res.error?.reason).toBe(reason);
  expect(await counts()).toEqual(NOTHING);
}

/** Kwitansi: terbit, lunas, tanpa PPN, pembayaran penuh ke akun penampung bertanggal WIB `paid_at`, menunggu pencocokan settlement. */
function expectPaidReceipt(body: LmsBody, inv: Awaited<ReturnType<typeof receipt>>, date: string) {
  expect(inv.number).toMatch(new RegExp(`^KW-LMS-${date.slice(0, 4)}-\\d{6}$`));
  expect(inv).toMatchObject({ status: "ISSUED", paymentStatus: "PAID", externalSource: "lms-sales", externalRef: String(body.lms_transaction_id) });
  expect(Number(inv.totalAmount)).toBe(body.gross_amount);
  expect(Number(inv.taxAmount)).toBe(0);
  expect(Number(inv.balanceAmount)).toBe(0);
  expect(day(inv.invoiceDate)).toBe(date);
  expect(inv.items).toHaveLength(body.items.length);
  expect(inv.items.map((i) => [i.product?.code, Number(i.unitPrice), Number(i.discountAmount), Number(i.netAmount)]))
    .toEqual(body.items.map((i) => [i.product_code, i.list_price, i.discount, i.net_amount]));
  expect(inv.payments).toHaveLength(1);
  const pay = inv.payments[0]!;
  expect(Number(pay.amount)).toBe(body.gross_amount);
  expect(day(pay.paymentDate)).toBe(date);
  expect(pay.cashAccountId).toBe(env.accountId);
  expect((pay.externalMeta as { method: string }).method).toBe(body.payment_method);
  expect(pay.settlementMatch).toMatchObject({ midtransOrderId: body.order_id, midtransTransactionId: body.midtrans_transaction_id, status: "BELUM_DICOCOKKAN" });
  expect(Number(pay.settlementMatch!.expectedAmount)).toBe(body.gross_amount);
}

const periods = (inv: Awaited<ReturnType<typeof receipt>>) => inv.items.map((i) => [day(i.programStart), day(i.programEnd)]);

const CASES: Record<string, () => Promise<void>> = {
  C01: async () => {
    const { body, res, inv } = await accept("C01");
    expectPaidReceipt(body, inv, "2027-01-12");
    expect(res.data).toMatchObject({ receipt_number: "KW-LMS-2027-000001", total: 299_000, tax: 0, flags: [] });
    expect(periods(inv)).toEqual([["2027-01-12", "2028-01-11"]]);
    expect(inv.customer).toMatchObject({ email: "budi@contoh.id", externalSource: "lms-sales", externalRef: "budi@contoh.id" });
  },
  C02: async () => {
    const { body, inv } = await accept("C02");
    expectPaidReceipt(body, inv, "2027-01-13");
    expect(inv.items.map((i) => Number(i.netAmount))).toEqual([33_334, 33_333, 33_333]);
  },
  C03: async () => {
    const { body, inv } = await accept("C03");
    expectPaidReceipt(body, inv, "2027-01-13");
    expect(Number(inv.totalAmount)).toBe(199_999);
    expect((inv.payments[0]!.externalMeta as { voucherCode: string }).voucherCode).toBe("PROMO100K");
  },
  C04: async () => {
    const { body, inv } = await accept("C04");
    expectPaidReceipt(body, inv, "2027-01-14");
    expect(inv.customer).toMatchObject({ name: "PT Contoh Maju", npwp: "01.234.567.8-901.000", externalRef: "npwp:012345678901000" });
  },
  C05: async () => {
    const { body, inv } = await accept("C05");
    expectPaidReceipt(body, inv, "2027-12-05");
    expect(periods(inv)).toEqual([["2027-12-20", "2028-12-18"]]);
  },
  C06: async () => {
    const { body, inv } = await accept("C06");
    expectPaidReceipt(body, inv, "2028-01-10");
    expect(periods(inv)).toEqual([["2028-01-10", "2029-01-08"]]);
  },
  C07: async () => {
    const first = await accept("C01");
    const again = await send(env, first.body);
    expect(again.status).toBe(201);
    expect(again.replay).toBe("true");
    expect(again.data?.receipt_number).toBe(first.res.data!.receipt_number);
    expect(await counts()).toMatchObject({ invoices: 1, payments: 1 });
  },
  C08: async () => {
    const first = await accept("C01");
    const again = await send(env, first.body, "lms-tx:4567:r1");
    expect(again.status).toBe(200);
    expect(again.data?.receipt_number).toBe(first.res.data!.receipt_number);
    expect(await counts()).toMatchObject({ invoices: 1, payments: 1, customers: 1 });
  },
  C09: async () => {
    const first = await accept("C01");
    const changed = { ...first.body, gross_amount: 199_000, items: [{ ...first.body.items[0]!, list_price: 199_000, net_amount: 199_000 }] };
    const res = await send(env, changed, "lms-tx:4567:r2");
    expect(res.status).toBe(409);
    expect(res.error).toMatchObject({ code: "LMS_TRANSACTION_CONFLICT", reason: "LMS_TRANSACTION_CONFLICT" });
    expect(await counts()).toMatchObject({ invoices: 1, payments: 1 });
  },
  C10: async () => {
    const body = fixtureBody("C01");
    setNowAfter(body);
    const res = await send(env, body, "lms-tx:9999");
    expect(res.status).toBe(400);
    expect(res.error).toMatchObject({ code: "IDEMPOTENCY_KEY_INVALID", reason: "IDEMPOTENCY_KEY_INVALID" });
    expect(await counts()).toEqual(NOTHING);
  },
  C11: () => refuse("C11", "PRODUCT_CODE_UNKNOWN"),
  C12: () => refuse("C12", "AMOUNT_MISMATCH"),
  C13: () => refuse("C13", "ACCESS_PERIOD_INVALID"),
  C14: () => refuse("C14", "ACCESS_PERIOD_INVALID"),
  C15: () => refuse("C15", "BEFORE_START_DATE"),
  C16: async () => {
    setNow("2027-02-05T09:00:00+07:00");
    await lockBooksThrough("2027-01-31");
    const res = await send(env, fixtureBody("C16"));
    expect(res.status).toBe(422);
    expect(res.error?.reason).toBe("PERIOD_CLOSED");
    expect(await counts()).toEqual(NOTHING);
  },
  C17: async () => {
    const { body, res, inv } = await accept("C17");
    expectPaidReceipt(body, inv, "2027-01-21");
    expect(Number(inv.totalAmount)).toBe(5_000_001);
    expect(res.data?.flags).toEqual(["EMETERAI"]);
    expect(inv.internalNote).toContain("Perlu e-meterai");
  },
  C18: async () => {
    const { body, res, inv } = await accept("C18");
    expectPaidReceipt(body, inv, "2027-01-21");
    expect((inv.payments[0]!.externalMeta as { method: string }).method).toBe("pembayaran_baru_xyz");
    expect(res.data?.flags).toEqual(["METODE_TIDAK_DIKENAL"]);
  },
};

describe("kontrak LMS ↔ FMS: fixture bersama", () => {
  it("18 kasus terbaca dan semuanya punya tes", () => {
    expect(fixtures.scope).toBe("lms-sales:write");
    expect(fixtures.cases.map((c) => c.id)).toEqual(Array.from({ length: 18 }, (_, n) => `C${String(n + 1).padStart(2, "0")}`));
    expect(Object.keys(CASES).sort()).toEqual(fixtures.cases.map((c) => c.id));
  });

  for (const c of fixtures.cases) it(`${c.id}: ${c.judul}`, () => CASES[c.id]!());
});
