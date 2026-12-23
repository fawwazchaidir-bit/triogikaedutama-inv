import { describe, expect, it } from "vitest";
import { accessPeriod, amountProblem, inclusiveDays, lmsSaleSchema, parseLmsIdempotencyKey, saleFingerprint, wibDate } from "@/lib/integration/lms-sales";

/** LMS-F2/F4: aturan murni penerima penjualan LMS — hitung tangan. */
const sale = (over: Record<string, unknown> = {}) => lmsSaleSchema.parse({
  event: "sale.paid", source: "lms_checkout", lms_transaction_id: 4567, order_id: "TRX-4567-A", midtrans_transaction_id: "mt-1",
  paid_at: "2027-01-12T14:03:22+07:00", payment_method: "qris", gross_amount: 299_000, voucher_code: null,
  buyer: { name: "Nama Pembeli", email: "Pembeli@Contoh.id" }, company: null,
  items: [{ product_code: "el-ptot-l4", lms_course_id: 123, title: "E-Learning ToT L4", list_price: 299_000, discount: 0, net_amount: 299_000, access_start: "2027-01-12T14:03:22+07:00", access_end: "2028-01-12T14:03:22+07:00" }],
  ...over,
});

describe("Idempotency-Key lms-tx (usulan L-7)", () => {
  it.each([
    ["lms-tx:4567", { transactionId: "4567", resend: null }],
    ["lms-tx:4567:r1", { transactionId: "4567", resend: 1 }],
    ["lms-tx:1:r12", { transactionId: "1", resend: 12 }],
  ])("%s sah", (k, want) => expect(parseLmsIdempotencyKey(k)).toEqual(want));
  it.each(["lms-tx:", "lms-tx:0", "lms-tx:0123", "lms-tx:12:", "lms-tx:12:r0", "lms-tx:12:r", "lms-tx:12:x1", "LMS-TX:12", "wp:12", "lms-tx:12:r1:r2", "lms-tx:-1", "lms-tx:1.5"])("%s ditolak", (k) => {
    expect(parseLmsIdempotencyKey(k)).toBeNull();
  });
});

describe("skema kiriman (kontrak final LMS §3)", () => {
  it("menormalkan kode produk & email; kosong → null; status opsional tidak wajib", () => {
    const s = sale({ voucher_code: "  ", payment_method: "", company: { is_company_paid: true, name: " PT  Contoh ", npwp: null } });
    expect(s.items[0]!.product_code).toBe("EL-PTOT-L4");
    expect(s.buyer.email).toBe("pembeli@contoh.id");
    expect([s.voucher_code, s.payment_method, s.company?.name, s.transaction_status ?? null]).toEqual([null, null, "PT Contoh", null]);
  });
  it.each([
    [{ event: "sale.refund" }], [{ source: "web" }], [{ gross_amount: 0 }], [{ gross_amount: 1.5 }], [{ items: [] }], [{ paid_at: "2027-01-12 14:03:22" }],
    [{ order_id: "A B" }], [{ buyer: { name: "X", email: "bukan-email" } }], [{ fraud_status: "unknown" }],
  ])("galat bentuk %j", (over) => expect(() => sale(over)).toThrow());
});

describe("masa akses → periode program (F-4, hitung tangan)", () => {
  it("365 hari akses 12 Jan 2027 14:03 → 12 Jan 2028 14:03 = program 2027-01-12…2028-01-11 (365 hari inklusif)", () => {
    expect(accessPeriod({ access_start: "2027-01-12T14:03:22+07:00", access_end: "2028-01-12T14:03:22+07:00" }))
      .toEqual({ ok: true, programStart: "2027-01-12", programEnd: "2028-01-11", days: 365 });
  });
  it("tanggal WIB, bukan UTC: 23:30 WIB = 16:30Z tetap hari yang sama; 00:30 WIB = hari sebelumnya di UTC", () => {
    expect(wibDate("2027-03-01T23:30:00+07:00")).toBe("2027-03-01");
    expect(wibDate("2027-02-28T17:30:00Z")).toBe("2027-03-01");
    expect(accessPeriod({ access_start: "2027-02-28T17:30:00Z", access_end: "2028-02-29T17:30:00Z" })).toMatchObject({ ok: true, programStart: "2027-03-01", programEnd: "2028-02-29", days: 366 });
  });
  it("perpanjangan: dari habis akses lama (mis. 1 Mar 2027 10:00) + 365 hari", () => {
    expect(accessPeriod({ access_start: "2027-03-01T10:00:00+07:00", access_end: "2028-02-29T10:00:00+07:00" })).toEqual({ ok: true, programStart: "2027-03-01", programEnd: "2028-02-28", days: 365 });
  });
  it.each([
    [{ access_start: null, access_end: "2028-01-12T00:00:00+07:00" }, "missing"],
    [{ access_start: "2027-01-12T00:00:00+07:00", access_end: undefined }, "missing"],
    [{ access_start: "2027-01-12T10:00:00+07:00", access_end: "2027-01-12T10:00:00+07:00" }, "not-after"],
    [{ access_start: "2027-01-12T10:00:00+07:00", access_end: "2027-01-12T11:00:00+07:00" }, "not-after"], // hari yang sama: programEnd < programStart
    [{ access_start: "2027-01-12T10:00:00+07:00", access_end: "2027-01-11T10:00:00+07:00" }, "not-after"],
    [{ access_start: "2027-01-01T00:00:00+07:00", access_end: "2028-01-03T00:00:00+07:00" }, "too-long"], // 367 hari
  ])("tidak sah %j → %s", (p, problem) => expect(accessPeriod(p)).toMatchObject({ ok: false, problem }));
  it("batas 366 hari tepat: sah; 367: tidak", () => {
    expect(accessPeriod({ access_start: "2027-01-01T00:00:00+07:00", access_end: "2028-01-02T00:00:00+07:00" })).toMatchObject({ ok: true, days: 366 });
    expect(inclusiveDays("2027-01-01", "2027-01-01")).toBe(1);
  });
});

describe("konsistensi nominal AMOUNT_MISMATCH (hitung tangan)", () => {
  const items = (rows: [number, number, number][]) => rows.map(([l, d, n]) => ({ product_code: "EL-A", lms_course_id: 1, title: "t", list_price: l, discount: d, net_amount: n, access_start: null, access_end: null }));
  it("bundle 3 kursus: 100.000 dibagi 33.334 + 33.333 + 33.333 diskon 10.000 (3.334 + 3.333 + 3.333) → net 90.000 = gross", () => {
    expect(amountProblem({ gross_amount: 90_000, items: items([[33_334, 3_334, 30_000], [33_333, 3_333, 30_000], [33_333, 3_333, 30_000]]) })).toBeNull();
  });
  it("net ≠ list − discount pada item kedua", () => {
    expect(amountProblem({ gross_amount: 200, items: items([[100, 0, 100], [100, 10, 100]]) })).toEqual({ kind: "item", index: 1, listPrice: 100, discount: 10, net: 100 });
  });
  it("net negatif (BUNDLE_SPLIT_INVALID yang lolos di LMS)", () => {
    expect(amountProblem({ gross_amount: 1, items: items([[1, 0, 1], [0, 1, -1], [1, 0, 1]]) })).toEqual({ kind: "negative", index: 1, net: -1 });
  });
  it("Σ net ≠ gross", () => {
    expect(amountProblem({ gross_amount: 299_001, items: items([[299_000, 0, 299_000]]) })).toEqual({ kind: "sum", sum: 299_000, gross: 299_001 });
  });
});

describe("sidik isi (200 vs 409 LMS_TRANSACTION_CONFLICT)", () => {
  it("judul & nama pembeli boleh berubah; nominal, waktu, masa akses, kode tidak", () => {
    const a = sale();
    expect(saleFingerprint(sale({ buyer: { name: "Nama Lain", email: "pembeli@contoh.id" } }))).toBe(saleFingerprint(a));
    expect(saleFingerprint(sale({ paid_at: "2027-01-12T07:03:22Z" }))).toBe(saleFingerprint(a)); // waktu yang sama, zona lain
    for (const over of [{ gross_amount: 300_000 }, { order_id: "TRX-B" }, { paid_at: "2027-01-12T14:03:23+07:00" }]) expect(saleFingerprint(sale(over))).not.toBe(saleFingerprint(a));
  });
});

describe("LMS-R3: sidik isi memuat metode bayar dan ID transaksi Midtrans (T15-3)", () => {
  it("metode (tanpa beda huruf) dan ID Midtrans menentukan sidik", () => {
    const a = sale();
    expect(saleFingerprint(sale({ payment_method: "QRIS" }))).toBe(saleFingerprint(a));
    expect(saleFingerprint(sale({ payment_method: "manual" }))).not.toBe(saleFingerprint(a));
    expect(saleFingerprint(sale({ midtrans_transaction_id: "mt-2" }))).not.toBe(saleFingerprint(a));
  });
});
