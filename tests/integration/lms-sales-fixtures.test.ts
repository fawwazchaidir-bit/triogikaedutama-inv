import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { readFileSync } from "node:fs";
import path from "node:path";

import { prisma } from "@/server/db";
import { resetDb, seedFixtures, type Fixtures } from "../helpers/db";
import { markClearing } from "../helpers/clearing";
import { lockBooksThrough } from "../helpers/lock";
import { machineCall, type MachineCreds } from "../helpers/machine";
import { POST } from "@/app/api/integration/v1/lms-sales/route";
import { createApiClient } from "@/server/services/integration-clients";
import { createProduct } from "@/server/services/products";
import { listLmsSaleNotices } from "@/server/services/lms-sales";

/**
 * LMS-F8 — 18 FIXTURE BERSAMA kontrak final LMS (`docs/integrasi-lms-fms/kontrak-fixtures-lms-fms-v1.json`, salinan apa adanya; SHA-256 di README folder itu),
 * DIJALANKAN sebagai test penerima FMS, dengan penyesuaian keputusan #136 yang dicatat di `docs/integrasi-lms-fms/SELISIH-FIXTURE-FMS.md` (berkas JSON tidak diubah):
 *   • C04 — pelanggan = PEMBELI per email (#111, L-4); perusahaan & NPWP di catatan internal invoice;
 *   • C17 — > Rp5.000.000 → 422 AMOUNT_OVER_LIMIT → kotak Pengecualian (L-2), bukan 201;
 *   • C18 — metode tak dikenal diterima DAN tampil "metode tidak dikenal"; DITAMBAH kasus C18-M: payment_method manual → 422 MANUAL_PAYMENT_NOT_SUPPORTED (L-5);
 *   • semua 422 bisnis masuk kotak Pengecualian (L-6).
 * Jam uji dipalsukan (hanya `Date`) ke satu menit sesudah `paid_at` tiap kasus, karena fixture bertanggal 2027–2028. Buku akrual S = 2027-01-01 (produksi, #68).
 */
interface Item { product_code: string; list_price: number; discount: number; net_amount: number; access_start: string; access_end: string }
interface Body { lms_transaction_id: number; paid_at: string; gross_amount: number; company: unknown; items: Item[]; buyer: { email: string }; [k: string]: unknown }
interface Case { id: string; idempotency_key: string; request: Body | string; harapan: Record<string, unknown> }
const FIX = JSON.parse(readFileSync(path.join(process.cwd(), "docs/integrasi-lms-fms/kontrak-fixtures-lms-fms-v1.json"), "utf8")) as { cases: Case[] };
const body = (id: string): Body => structuredClone(FIX.cases.find((c) => c.id === id)!.request as Body);
const kase = (id: string) => FIX.cases.find((c) => c.id === id)!;
const CODES = ["EL-PTOT-L4", "EL-A-L1", "EL-B-L1", "EL-C-L1"];

let fx: Fixtures;
let creds: MachineCreds & { id: string };

const setNowAfter = (b: { paid_at: string }) => {
  vi.useFakeTimers({ toFake: ["Date"], shouldAdvanceTime: true });
  vi.setSystemTime(new Date(Date.parse(b.paid_at) + 60_000));
};
const send = async (b: unknown, key: string) => {
  const r = await machineCall(POST, creds, { path: "/api/integration/v1/lms-sales", json: b, idem: key });
  return { status: r.status, replay: r.res.headers.get("Idempotent-Replay"), data: r.body.data as { receipt_number: string; invoice: { id: string; total: number } } | undefined, error: r.body.error };
};
const invoiceOf = (number: string) => prisma.invoice.findFirstOrThrow({ where: { number }, include: { items: { orderBy: { lineNo: "asc" } }, customer: true, payments: true } });
const iso = (d: Date | null) => d?.toISOString().slice(0, 10) ?? null;
const nothing = async () => ({ invoices: await prisma.invoice.count({ where: { externalSource: "lms-checkout" } }), payments: await prisma.payment.count({ where: { externalSource: "lms-checkout" } }) });

async function setup(now: { paid_at: string }) {
  setNowAfter(now);
  await resetDb();
  fx = await seedFixtures({ finance: true, openingDate: "2026-12-01" });
  await prisma.companySettings.update({ where: { id: 1 }, data: { accrualStartDate: new Date("2027-01-01T00:00:00.000Z") } });
  const coa = await prisma.coaAccount.create({ data: { code: "1-1210", name: "Midtrans (dalam penyelesaian)", type: "ASET", manualEntry: false } });
  const acct = await prisma.cashAccount.create({ data: { name: "Midtrans (dalam penyelesaian)", kind: "BANK", coaAccountId: coa.id, openingBalance: 0n, openingDate: new Date("2026-12-31T00:00:00.000Z") } });
  await markClearing(fx.admin, acct.id);
  const { client, secret } = await createApiClient(fx.admin, { name: "LMS — penjualan checkout", scopes: ["lms-sales:write"], receivingCashAccountId: acct.id, goLiveDate: "2027-01-01" });
  creds = { keyId: client.keyId, secret, id: client.id };
  for (const code of CODES) await createProduct(fx.finance, { code, name: `E-Learning ${code}`, category: "E-Learning", descriptionTemplate: "{name}", unit: "Akses", defaultPrice: 299_000, taxConfigId: null, isActive: true });
}

/** 422 bisnis: reason sesuai, tidak ada yang tersimpan, satu baris OPEN di kotak Pengecualian (L-6). */
async function expect422(id: string, b: Body, reason: string, key = kase(id).idempotency_key) {
  const r = await send(b, key);
  expect(r.status, `${id}: ${JSON.stringify(r.error)}`).toBe(422);
  expect(r.error?.reason).toBe(reason);
  expect(await nothing()).toEqual({ invoices: 0, payments: 0 });
  const ev = await prisma.integrationEvent.findFirst({ where: { externalId: `lms-tx:${b.lms_transaction_id}` } });
  return ev;
}

beforeEach(() => { vi.useRealTimers(); });
afterEach(() => { vi.useRealTimers(); });

describe("fixture kontrak LMS–FMS v1 (18 kasus, versi #136)", () => {
  it("C01 satu kursus QRIS → 201, KW-LMS-2027-000001, total 299.000 tanpa PPN, baris 2027-01-12…2028-01-11 (365), bayar 2027-01-12 ke akun penampung, pelanggan per email", async () => {
    const b = body("C01");
    await setup(b);
    const r = await send(b, kase("C01").idempotency_key);
    expect(r.status, JSON.stringify(r.error)).toBe(201);
    expect(r.data!.receipt_number).toMatch(/^KW-LMS-2027-\d{6}$/);
    expect(r.data!.receipt_number).toBe("KW-LMS-2027-000001");
    const inv = await invoiceOf(r.data!.receipt_number);
    expect([Number(inv.totalAmount), Number(inv.taxAmount)]).toEqual([299_000, 0]);
    expect(inv.items.map((l) => [l.productCode, Number(l.unitPrice) - Number(l.discountAmount), iso(l.programStart), iso(l.programEnd)])).toEqual([["EL-PTOT-L4", 299_000, "2027-01-12", "2028-01-11"]]);
    expect(iso(inv.payments[0]!.paymentDate)).toBe("2027-01-12");
    expect(inv.payments[0]!.method).toBe("Midtrans – QRIS");
    expect(inv.customer.email).toBe("budi@contoh.id");
  });

  it("C02 bundle tanpa promo 100.000 (33.334/33.333/33.333) dan C03 bundle promo 199.999: 3 baris, Σ net = gross", async () => {
    for (const id of ["C02", "C03"]) {
      const b = body(id);
      await setup(b);
      const r = await send(b, kase(id).idempotency_key);
      expect(r.status, `${id} ${JSON.stringify(r.error)}`).toBe(201);
      const inv = await invoiceOf(r.data!.receipt_number);
      expect(inv.items).toHaveLength(3);
      expect(Number(inv.totalAmount)).toBe(kase(id).harapan.total);
      expect(inv.items.map((l) => [Number(l.unitPrice), Number(l.discountAmount)])).toEqual(b.items.map((i) => [i.list_price, i.discount]));
    }
  });

  it("C04 [#136 L-4] perusahaan ber-NPWP → pelanggan = PEMBELI per email; perusahaan & NPWP di catatan internal invoice; tanpa faktur pajak", async () => {
    const b = body("C04");
    await setup(b);
    const r = await send(b, kase("C04").idempotency_key);
    expect(r.status).toBe(201);
    const inv = await invoiceOf(r.data!.receipt_number);
    expect(inv.customer).toMatchObject({ externalRef: b.buyer.email, email: b.buyer.email });
    expect(inv.internalNote).toContain("PT Contoh Maju");
    expect(inv.internalNote).toContain("01.234.567.8-901.000");
    expect(Number(inv.taxAmount)).toBe(0);
  });

  it("C05 perpanjangan saat akses masih berlaku: 2027-12-20…2028-12-18, bayar 2027-12-05; C06 setelah habis: 2028-01-10…2029-01-08", async () => {
    for (const [id, start, end, paid] of [["C05", "2027-12-20", "2028-12-18", "2027-12-05"], ["C06", "2028-01-10", "2029-01-08", "2028-01-10"]] as const) {
      const b = body(id);
      await setup(b);
      const r = await send(b, kase(id).idempotency_key);
      expect(r.status, `${id} ${JSON.stringify(r.error)}`).toBe(201);
      const inv = await invoiceOf(r.data!.receipt_number);
      expect([iso(inv.items[0]!.programStart), iso(inv.items[0]!.programEnd)]).toEqual([start, end]);
      expect(iso(inv.payments[0]!.paymentDate)).toBe(paid);
    }
  });

  it("C07 kirim ulang identik → 201 + Idempotent-Replay, nomor sama; C08 :r1 isi sama → 200 nomor sama; C09 :r2 isi beda (199.000) → 409 LMS_TRANSACTION_CONFLICT, bukan 500; C10 kunci lms-tx:9999 → 400 IDEMPOTENCY_KEY_INVALID", async () => {
    const b = body("C01");
    await setup(b);
    const first = await send(b, "lms-tx:4567");
    expect(first.status).toBe(201);
    const c07 = await send(b, kase("C07").idempotency_key);
    expect([c07.status, c07.replay, c07.data!.receipt_number]).toEqual([201, "true", first.data!.receipt_number]);
    const c08 = await send(b, kase("C08").idempotency_key);
    expect([c08.status, c08.data!.receipt_number]).toEqual([200, first.data!.receipt_number]);
    const changed = { ...b, gross_amount: 199_000, items: b.items.map((i) => ({ ...i, list_price: 199_000, net_amount: 199_000 })) };
    const c09 = await send(changed, kase("C09").idempotency_key);
    expect([c09.status, c09.error?.reason, c09.error?.code]).toEqual([409, "LMS_TRANSACTION_CONFLICT", "LMS_TRANSACTION_CONFLICT"]);
    const c10 = await send(b, kase("C10").idempotency_key);
    expect([c10.status, c10.error?.reason]).toEqual([400, "IDEMPOTENCY_KEY_INVALID"]);
    expect(await prisma.invoice.count({ where: { externalSource: "lms-checkout" } })).toBe(1);
  });

  it.each([
    ["C11", "PRODUCT_CODE_UNKNOWN", true],
    ["C12", "AMOUNT_MISMATCH", true],
    ["C13", "ACCESS_PERIOD_INVALID", true],
    ["C14", "ACCESS_PERIOD_INVALID", true],
    ["C15", "BEFORE_START_DATE", true], // [audit PR #15 T15-1] masuk kotak (#136 L-6); fixture asli tidak menyebut kotak
  ] as const)("%s → 422 %s, tidak ada kwitansi; Pengecualian: %s", async (id, reason, boxed) => {
    const b = body(id);
    await setup(b);
    expect(kase(id).harapan).toMatchObject({ http: 422, reason });
    const ev = await expect422(id, b, reason);
    if (boxed) expect(ev).toMatchObject({ status: "OPEN", reason });
    else expect(ev).toBeNull();
  });

  it("C16 bulan Januari 2027 ditutup → 422 PERIOD_CLOSED ke kotak Pengecualian, tanpa kwitansi", async () => {
    const b = body("C16");
    await setup(b);
    await lockBooksThrough("2027-01-31");
    const ev = await expect422("C16", b, "PERIOD_CLOSED");
    expect(ev).toMatchObject({ status: "OPEN", reason: "PERIOD_CLOSED" });
  });

  it("C17 [#136 L-2] > Rp5.000.000 → 422 AMOUNT_OVER_LIMIT ke kotak Pengecualian (fixture asli: 201 + tanda e-meterai)", async () => {
    const b = body("C17");
    await setup(b);
    expect(kase("C17").harapan.http).toBe(201); // fixture asli — diganti #136 L-2 (SELISIH-FIXTURE-FMS.md)
    const ev = await expect422("C17", b, "AMOUNT_OVER_LIMIT");
    expect(ev).toMatchObject({ status: "OPEN", reason: "AMOUNT_OVER_LIMIT" });
  });

  it("C18 metode tak dikenal → 201, metode disimpan apa adanya, tampil 'metode tidak dikenal' di daftar Pengecualian; C18-M [#136 L-5] manual → 422 MANUAL_PAYMENT_NOT_SUPPORTED ke kotak", async () => {
    const b = body("C18");
    await setup(b);
    const r = await send(b, kase("C18").idempotency_key);
    expect(r.status, JSON.stringify(r.error)).toBe(201);
    const pay = (await invoiceOf(r.data!.receipt_number)).payments[0]!;
    expect((pay.externalMeta as { method: string }).method).toBe("pembayaran_baru_xyz");
    const notices = await listLmsSaleNotices(fx.finance);
    expect(notices).toEqual([expect.objectContaining({ receiptNumber: r.data!.receipt_number, method: "pembayaran_baru_xyz", notices: ["METODE_TIDAK_DIKENAL"] })]);
    const manual = { ...body("C18"), lms_transaction_id: 6009, order_id: "ORD-6009-A", payment_method: "manual", midtrans_transaction_id: null };
    const m = await send(manual, "lms-tx:6009");
    expect([m.status, m.error?.reason]).toEqual([422, "MANUAL_PAYMENT_NOT_SUPPORTED"]);
    expect(await nothing()).toEqual({ invoices: 1, payments: 1 }); // hanya kwitansi C18
    expect(await prisma.integrationEvent.findFirst({ where: { externalId: "lms-tx:6009" } })).toMatchObject({ status: "OPEN", reason: "MANUAL_PAYMENT_NOT_SUPPORTED" });
  });
});
