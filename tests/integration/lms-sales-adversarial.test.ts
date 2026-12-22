/**
 * `lms-sales` di bawah masukan yang bermusuhan: badan rusak tidak pernah jadi 500 atau meninggalkan jejak, isi bertentangan bersamaan hanya menghasilkan
 * satu kwitansi, pagar basis data menolak penulisan ganda, dan teks berbahaya tersimpan apa adanya.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { prisma } from "@/server/db";
import { createCustomer, setCustomerActive } from "@/server/services/customers";
import { reversePayment } from "@/server/services/payments";
import { POST } from "@/app/api/integration/v1/lms-sales/route";
import { machineCall } from "../helpers/machine";
import { NOTHING, PATH, counts, fixtureBody, receipt, send, setNow, setupLms, type LmsBody, type LmsEnv } from "../helpers/lms-sales";

let env: LmsEnv;
beforeEach(async () => { env = await setupLms(); setNow("2027-02-01T09:00:00+07:00"); });
afterEach(() => { vi.useRealTimers(); });

const base = (): LmsBody => fixtureBody("C01");
const raw = (rawBody: string, idem = "lms-tx:4567") => machineCall(POST, env.creds, { path: PATH, rawBody, idem });

describe("badan rusak: 400/422, tidak pernah 500, tidak ada jejak", () => {
  const item = (over: object) => ({ items: [{ ...base().items[0]!, ...over }] });
  const BAD: [string, object][] = [
    ["event salah", { event: "sale.refunded" }],
    ["sumber salah", { source: "web" }],
    ["id berupa teks", { lms_transaction_id: "4567" }],
    ["id di luar bilangan aman", { lms_transaction_id: 2 ** 60 }],
    ["order_id kosong", { order_id: "   " }],
    ["order_id terlalu panjang", { order_id: "x".repeat(121) }],
    ["paid_at tanpa zona", { paid_at: "2027-01-12T10:00:00" }],
    ["paid_at bukan tanggal", { paid_at: "kemarin" }],
    ["nominal pecahan", { gross_amount: 299000.5 }],
    ["nominal negatif", { gross_amount: -1 }],
    ["nominal nol", { gross_amount: 0, ...item({ list_price: 0, net_amount: 0 }) }],
    ["nominal raksasa", { gross_amount: 1e18, ...item({ list_price: 1e18, net_amount: 1e18 }) }],
    ["items kosong", { items: [] }],
    ["101 item", { items: Array.from({ length: 101 }, () => base().items[0]!) }],
    ["diskon negatif", item({ discount: -1, net_amount: 299_001 })],
    ["NUL di judul", item({ title: "a\u0000b" })],
    ["surrogate tunggal di nama", { buyer: { name: "a\ud800b", email: "a@b.id" } }],
    ["email tanpa @", { buyer: { name: "A", email: "bukan-email" } }],
    ["buyer null", { buyer: null }],
    ["company bukan objek", { company: "PT" }],
    ["kode produk null", item({ product_code: null })],
    ["periode null", item({ access_start: null })],
    ["periode terbalik", item({ access_start: "2027-03-01T00:00:00+07:00", access_end: "2027-02-01T00:00:00+07:00" })],
  ];

  it.each(BAD)("%s", async (_name, over) => {
    const res = await raw(JSON.stringify({ ...base(), ...over }), "lms-tx:4567");
    expect([400, 422]).toContain(res.status);
    expect(await counts()).toEqual(NOTHING);
  });

  it.each([["bukan JSON", "{"], ["array", "[]"], ["null", "null"], ["angka", "5"], ["kosong", ""]])("%s", async (_name, body) => {
    const res = await raw(body);
    expect([400, 422]).toContain(res.status);
    expect(await counts()).toEqual(NOTHING);
  });

  it.each(["lms-tx:4567:r0", "lms-tx:04567", "lms-tx:4567:retry", "lms-tx:45678", "LMS-TX:4567", "lms-tx:4567:r1:r2", "wp:4567xxxx"])("kunci %s ditolak 400", async (key) => {
    const res = await raw(JSON.stringify(base()), key);
    expect(res.status).toBe(400);
    expect(res.body.error?.reason).toBe("IDEMPOTENCY_KEY_INVALID");
    expect(await counts()).toEqual(NOTHING);
  });

  it("tanda tangan salah atau kredensial web tidak diterima", async () => {
    const res = await machineCall(POST, { keyId: env.creds.keyId, secret: "fmss_salah" }, { path: PATH, json: base(), idem: "lms-tx:4567" });
    expect(res.status).toBe(401);
    expect(await counts()).toEqual(NOTHING);
  });
});

describe("balapan & ganda", () => {
  it("isi bertentangan untuk id yang sama, bersamaan: satu 201, sisanya 409 konflik, satu kwitansi", async () => {
    const res = await Promise.all([0, 1, 2, 3, 4].map((n) => {
      const body = base();
      body.order_id = `ORD-BEDA-${n}`;
      return send(env, body, `lms-tx:4567:r${n + 1}`);
    }));
    expect(res.map((r) => r.status).sort()).toEqual([201, 409, 409, 409, 409]);
    expect(res.filter((r) => r.status === 409).every((r) => r.error?.reason === "LMS_TRANSACTION_CONFLICT")).toBe(true);
    expect(await counts()).toMatchObject({ invoices: 1, payments: 1 });
  });

  it("nama, judul, metode, atau voucher berubah saat kirim ulang: tetap penjualan yang sama (200), data lama tidak ditimpa", async () => {
    await send(env, base());
    const body = base();
    body.buyer.name = "Nama Baru";
    body.items[0]!.title = "Judul Baru";
    body.payment_method = "gopay";
    body.voucher_code = "X";
    expect((await send(env, body, "lms-tx:4567:r1")).status).toBe(200);
    expect((await prisma.customer.findFirstOrThrow({ where: { externalSource: "lms-sales" } })).name).toBe(base().buyer.name);
  });

  it("pagar basis data: pembayaran kedua dengan kunci alami yang sama ditolak walau ditulis lewat SQL", async () => {
    await send(env, base());
    const p = await prisma.payment.findFirstOrThrow({ where: { externalSource: "lms-sales" } });
    await expect(prisma.$executeRawUnsafe(
      `INSERT INTO payments SELECT (jsonb_populate_record(NULL::payments, to_jsonb(p) || jsonb_build_object('id', gen_random_uuid()))).* FROM payments p WHERE p.id = '${p.id}'`,
    )).rejects.toThrow(/unique|duplicate|23505/i);
  });

  it("sesudah Finance membalik pembayaran, kirim ulang tidak membuat kwitansi kedua", async () => {
    const first = await send(env, base());
    const p = await prisma.payment.findFirstOrThrow({ where: { externalSource: "lms-sales" } });
    await reversePayment(env.fx.finance, p.id, { reason: "Uji pembalikan pembayaran LMS" });
    const again = await send(env, base(), "lms-tx:4567:r1");
    expect(again.status).toBe(200);
    expect(again.data?.receipt_number).toBe(first.data?.receipt_number);
    expect(await prisma.invoice.count()).toBe(1);
  });
});

describe("teks berbahaya & pelanggan", () => {
  it("karakter SQL/HTML tersimpan apa adanya, tabel utuh", async () => {
    const body = fixtureBody("C04");
    body.buyer = { name: "Robert'); DROP TABLE invoices;--", email: "o'brien+x@contoh.id" };
    body.company = { is_company_paid: true, name: "PT <script>alert(1)</script> & 'Co'", npwp: "' OR 1=1 --" };
    const res = await send(env, body);
    expect(res.status).toBe(201);
    const inv = await receipt(res.data!.invoice_id);
    expect(inv.customer).toMatchObject({ name: body.company.name, contactName: body.buyer.name, email: "o'brien+x@contoh.id", npwp: "' OR 1=1 --" });
    expect(await prisma.invoice.count()).toBe(1);
  });

  it("pelanggan ber-NPWP sama yang diarsipkan diaktifkan kembali, bukan digandakan", async () => {
    const manual = await createCustomer(env.fx.admin, { name: "PT Arsip", npwp: "01.234.567.8-901.000" });
    await setCustomerActive(env.fx.admin, manual.id, false);
    const res = await send(env, fixtureBody("C04"));
    const inv = await receipt(res.data!.invoice_id);
    expect(inv.customer).toMatchObject({ id: manual.id, isActive: true });
  });
});

describe("nilai batas", () => {
  const one = (id: number, amount: number, over: Partial<LmsBody> = {}): LmsBody => {
    const b = base();
    return { ...b, lms_transaction_id: id, order_id: `B-${id}`, midtrans_transaction_id: `mt-b-${id}`, gross_amount: amount, items: [{ ...b.items[0]!, list_price: amount, net_amount: amount }], ...over };
  };

  it("e-meterai hanya DI ATAS Rp 5.000.000", async () => {
    expect((await send(env, one(1, 5_000_000))).data?.flags).toEqual([]);
    expect((await send(env, one(2, 5_000_001))).data?.flags).toEqual(["EMETERAI"]);
  });

  it("selisih per item yang saling menutup tetap ditolak", async () => {
    const b = fixtureBody("C02");
    b.items[0]!.net_amount += 1;
    b.items[1]!.net_amount -= 1;
    const res = await send(env, b);
    expect([res.status, res.error?.reason]).toEqual([422, "AMOUNT_MISMATCH"]);
    expect(await counts()).toEqual(NOTHING);
  });

  it("penjualan pada hari saldo awal akun penampung ditolak ACCOUNT_OPENING_DATE", async () => {
    const res = await send(env, one(3, 1000, { paid_at: "2027-01-01T10:00:00+07:00" }));
    expect([res.status, res.error?.reason]).toEqual([422, "ACCOUNT_OPENING_DATE"]);
    expect(await counts()).toEqual(NOTHING);
  });

  it("akun penerima yang bukan akun penampung ditolak", async () => {
    await prisma.integrationClearingAccount.deleteMany({ where: { cashAccountId: env.accountId } });
    const res = await send(env, base());
    expect([res.status, res.error?.reason]).toEqual([422, "ACCOUNT_NOT_CONFIGURED"]);
    expect(await counts()).toEqual(NOTHING);
  });
});
