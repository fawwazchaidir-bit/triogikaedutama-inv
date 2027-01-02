import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { prisma } from "@/server/db";
import { resetDb, type Fixtures } from "../helpers/db";
import { lockBooksThrough } from "../helpers/lock";
import { setAccrualStart } from "../helpers/accrual-era";
import { GO_LIVE, OPENING, D, makeCallers, payloadAhead, type Json } from "../helpers/participant-payload";
import { csv, csvLine, importCsv, settlementWorld } from "../helpers/settlement";
import { ACCESS_END, PAID_AT, PAID_DATE, PROGRAM_END, keyOf, lmsItem, lmsSale, makeLmsCaller, nextTxId } from "../helpers/lms-payload";
import { createApiClient } from "@/server/services/integration-clients";
import { createProduct } from "@/server/services/products";
import { getIntegrationException, listIntegrationExceptions, reprocessIntegrationException, resolveIntegrationException } from "@/server/services/integration-exceptions";
import { getNotifications } from "@/server/services/notifications";
import { getTrialBalance } from "@/server/services/finance-ledger";
import { LMS_EXCEPTION_REASONS } from "@/lib/integration/lms-exception-reasons";
import type { MachineCreds } from "../helpers/machine";

/**
 * LMS-F1/F2/F4/F5/F6 — penerima penjualan checkout LMS `POST /api/integration/v1/lms-sales` (format kontrak final LMS, #133; keputusan #128, #130, #136).
 * Seluruhnya LEWAT ROUTE bertanda tangan HMAC dengan Idempotency-Key `lms-tx:<id>`, lalu diperiksa langsung di DB, buku, kotak Pengecualian, dan impor settlement.
 * Angka hitung tangan: kursus tunggal Rp299.000; bundle 3 kursus (33.334 + 33.333 + 33.333, diskon 3.334 + 3.333 + 3.333) = Rp90.000.
 */
let fx: Fixtures;
let lms: MachineCreds & { id: string; systemUserId: string | null };
let webCreds: MachineCreds & { id: string };
let midtransAcct: string;
let postLms: ReturnType<typeof makeLmsCaller>;
const YEAR = PAID_DATE.slice(0, 4);
const KW = (n: number) => `KW-LMS-${YEAR}-${String(n).padStart(6, "0")}`;

const counts = async () => ({
  invoices: await prisma.invoice.count(), payments: await prisma.payment.count(), customers: await prisma.customer.count(), products: await prisma.product.count(),
  lmsCounter: (await prisma.invoiceNumberSequence.findUnique({ where: { scopeKey: `LMS:${YEAR}` } }))?.nextValue ?? null,
  companyCounter: (await prisma.invoiceNumberSequence.findUniqueOrThrow({ where: { scopeKey: "ALL" } })).nextValue,
});
const eventOf = (p: Json) => prisma.integrationEvent.findUnique({ where: { clientId_externalId: { clientId: lms.id, externalId: keyOf(p) } } });

beforeEach(async () => {
  await resetDb();
  const w = await settlementWorld(); // fixture + akun penampung Midtrans (#108) + kredensial web
  fx = w.fx;
  webCreds = w.creds;
  midtransAcct = (await prisma.cashAccount.findFirstOrThrow({ where: { name: "Midtrans (dalam penyelesaian)" } })).id;
  // #130: kredensial LMS memakai akun penampung yang SAMA dengan web.
  const { client, secret } = await createApiClient(fx.admin, { name: "LMS — penjualan checkout", scopes: ["lms-sales:write"], receivingCashAccountId: midtransAcct, goLiveDate: GO_LIVE });
  const row = await prisma.apiClient.findUniqueOrThrow({ where: { id: client.id } });
  lms = { keyId: client.keyId, secret, id: client.id, systemUserId: row.systemUserId };
  postLms = makeLmsCaller(() => lms);
  for (const [code, name] of [["EL-PTOT-L4", "E-Learning Professional Trainer ToT Level 4"], ["EL-PTOT-L5", "E-Learning ToT Level 5"], ["EL-DEMICHEF-L3", "E-Learning Demi Chef Level 3"]]) {
    await createProduct(fx.finance, { code, name, category: "E-Learning", descriptionTemplate: "{name}", unit: "Akses", defaultPrice: 299_000, taxConfigId: null, isActive: true });
  }
});
afterEach(() => { vi.restoreAllMocks(); });

describe("LMS-F1/F2: penjualan tercatat (201) — hitung tangan", () => {
  it("kursus tunggal Rp299.000: invoice TERBIT + LUNAS seri KW-LMS- 000001, satu baris, pembayaran penuh ke akun penampung, pelanggan per email, settlement belum dicocokkan", async () => {
    const before = await counts();
    const p = lmsSale();
    const r = await postLms(p);
    expect(r.status, JSON.stringify(r.body)).toBe(201);
    const d = r.body.data as { receipt_number: string; invoice: Record<string, unknown>; customer: { email: string }; created: Record<string, boolean> };
    expect(d.receipt_number).toBe(KW(1));
    expect(d.invoice).toMatchObject({ number: KW(1), status: "ISSUED", documentType: "KWITANSI", issuedAt: PAID_DATE, total: 299_000, paid: 299_000, balance: 0 });
    expect(d.customer.email).toBe("pembeli@contoh.id");
    expect(d.created).toEqual({ invoice: true, payment: true, customer: true });

    const inv = await prisma.invoice.findFirstOrThrow({ where: { number: KW(1) }, include: { items: true, payments: true, customer: true } });
    expect(inv).toMatchObject({ externalSource: "lms-checkout", externalRef: String(p.lms_transaction_id), reference: p.order_id, status: "ISSUED", paymentStatus: "PAID", numberScope: `LMS:${YEAR}` });
    expect(inv.items).toHaveLength(1);
    expect(inv.items[0]).toMatchObject({ productCode: "EL-PTOT-L4", quantity: expect.anything(), taxConfigId: null });
    expect(Number(inv.items[0]!.unitPrice)).toBe(299_000);
    expect(inv.items[0]!.description).toMatch(/E-Learning Professional Trainer ToT Level 4 — Pembeli: Nama Pembeli — Akses: /);
    expect(Number(inv.taxAmount)).toBe(0);
    expect(inv.payments).toHaveLength(1);
    expect(inv.payments[0]).toMatchObject({ cashAccountId: midtransAcct, externalSource: "lms-checkout", externalRef: p.order_id, reference: p.midtrans_transaction_id, method: "Midtrans – QRIS" });
    expect(Number(inv.payments[0]!.amount)).toBe(299_000);
    expect(inv.customer).toMatchObject({ externalSource: "web-utama", externalRef: "pembeli@contoh.id", name: "Nama Pembeli" });
    const match = await prisma.integrationSettlementMatch.findUniqueOrThrow({ where: { paymentId: inv.payments[0]!.id } });
    expect(match).toMatchObject({ status: "BELUM_DICOCOKKAN", externalId: keyOf(p), midtransOrderId: p.order_id, midtransTransactionId: p.midtrans_transaction_id });
    expect(Number(match.expectedAmount)).toBe(299_000);

    const after = await counts();
    expect(after).toMatchObject({ invoices: before.invoices + 1, payments: before.payments + 1, customers: before.customers + 1, products: before.products, lmsCounter: 2 });
    expect(after.companyCounter).toBe(before.companyCounter); // seri invoice perusahaan tidak terpakai
    expect(await prisma.auditLog.count({ where: { action: "integration.lms-sale.recorded" } })).toBe(1);
  });

  it("nomor berurutan per tahun; pembeli yang sama (email beda huruf) = pelanggan yang sama; pelanggan web dengan email sama dipakai bersama (#111)", async () => {
    await payWebFirst();
    const a = await postLms(lmsSale({ buyer: { name: "Budi Santoso", email: "BUDI@example.com" } }));
    const b = await postLms(lmsSale({ buyer: { name: "Budi S.", email: "budi@example.com" } }));
    expect([a.status, b.status]).toEqual([201, 201]);
    expect([(a.body.data as { receipt_number: string }).receipt_number, (b.body.data as { receipt_number: string }).receipt_number]).toEqual([KW(1), KW(2)]);
    expect(await prisma.customer.count({ where: { email: "budi@example.com" } })).toBe(1);
    expect((b.body.data as { created: { customer: boolean } }).created.customer).toBe(false);
  });

  it("bundle 3 kursus Rp90.000 (pembagian LMS: 33.334/33.333/33.333, diskon 3.334/3.333/3.333): tiga baris, total = gross_amount", async () => {
    const items = [
      lmsItem({ product_code: "EL-PTOT-L4", list_price: 33_334, discount: 3_334, net_amount: 30_000 }),
      lmsItem({ product_code: "EL-PTOT-L5", lms_course_id: 124, title: "ToT L5", list_price: 33_333, discount: 3_333, net_amount: 30_000 }),
      lmsItem({ product_code: "el-demichef-l3", lms_course_id: 125, title: "Demi Chef L3", list_price: 33_333, discount: 3_333, net_amount: 30_000 }),
    ];
    const r = await postLms(lmsSale({ gross_amount: 90_000, voucher_code: "PROMO10", items }));
    expect(r.status, JSON.stringify(r.body)).toBe(201);
    const inv = await prisma.invoice.findFirstOrThrow({ where: { number: KW(1) }, include: { items: { orderBy: { lineNo: "asc" } } } });
    expect(inv.items.map((i) => [i.productCode, Number(i.unitPrice), Number(i.discountAmount)])).toEqual([["EL-PTOT-L4", 33_334, 3_334], ["EL-PTOT-L5", 33_333, 3_333], ["EL-DEMICHEF-L3", 33_333, 3_333]]);
    expect(Number(inv.totalAmount)).toBe(90_000);
  });

  it("data perusahaan masuk catatan internal invoice (L-4); pelanggan tetap pembeli", async () => {
    const r = await postLms(lmsSale({ company: { is_company_paid: true, name: "PT Contoh", npwp: "00.000.000.0-000.000" } }));
    expect(r.status).toBe(201);
    const inv = await prisma.invoice.findFirstOrThrow({ where: { number: KW(1) }, include: { customer: true } });
    expect(inv.internalNote).toBe("Dibayar perusahaan (checkout LMS): PT Contoh · NPWP 00.000.000.0-000.000. Invoice resmi perusahaan dibuat manual dengan merujuk nomor ini (#128).");
    expect(inv.customer.name).toBe("Nama Pembeli");
  });

  it("buku kas: Dr akun penampung Midtrans 299.000 (neraca saldo); tidak ada PPN", async () => {
    await postLms(lmsSale());
    const tb = await getTrialBalance(fx.finance, { asOf: PAID_DATE });
    const row = (tb as unknown as { rows: { code: string; debit: number; credit: number }[] }).rows.find((x) => x.code === "1-1210");
    expect(row && row.debit - row.credit).toBe(299_000);
  });
});

describe("LMS-F4: periode program = masa akses (era buku akrual)", () => {
  it("S aktif sebelum tanggal bayar: baris berperiode tanggal bayar … access_end − 1 (365 hari) dan rencana pengakuan dibuat", async () => {
    await setAccrualStart(D(40));
    const r = await postLms(lmsSale());
    expect(r.status, JSON.stringify(r.body)).toBe(201);
    const inv = await prisma.invoice.findFirstOrThrow({ where: { number: KW(1) }, include: { items: true } });
    expect(inv.items[0]!.programStart?.toISOString().slice(0, 10)).toBe(PAID_DATE);
    expect(inv.items[0]!.programEnd?.toISOString().slice(0, 10)).toBe(PROGRAM_END);
    expect(await prisma.revenueRecognitionPlan.count({ where: { invoiceItemId: inv.items[0]!.id } })).toBe(1);
  });

  it("buku akrual belum aktif: baris tanpa periode (era kas), penjualan tetap tercatat", async () => {
    await setAccrualStart(null);
    expect((await postLms(lmsSale())).status).toBe(201);
    const inv = await prisma.invoice.findFirstOrThrow({ where: { number: KW(1) }, include: { items: true } });
    expect(inv.items[0]!.programStart).toBeNull();
  });
});

describe("LMS-F1: idempotensi dan kode respons (kontrak LMS §3, L-7)", () => {
  it("kunci + isi sama → 201 + Idempotent-Replay; kirim ulang manual :r1 isi sama → 200 nomor sama; :r2 isi beda → 409 LMS_TRANSACTION_CONFLICT (code = reason)", async () => {
    const p = lmsSale();
    expect((await postLms(p)).status).toBe(201);
    const replay = await postLms(p);
    expect(replay.status).toBe(201);
    expect(replay.res.headers.get("Idempotent-Replay")).toBe("true");
    const resend = await postLms({ ...p, buyer: { name: "Nama Diperbarui", email: "pembeli@contoh.id" } }, { idem: keyOf(p, 1) });
    expect(resend.status, JSON.stringify(resend.body)).toBe(200);
    expect((resend.body.data as { receipt_number: string }).receipt_number).toBe(KW(1));
    const diff = await postLms({ ...p, gross_amount: 300_000, items: [lmsItem({ list_price: 300_000, net_amount: 300_000 })] }, { idem: keyOf(p, 2) });
    expect(diff.status).toBe(409);
    expect(diff.body.error).toMatchObject({ code: "LMS_TRANSACTION_CONFLICT", reason: "LMS_TRANSACTION_CONFLICT" });
    expect(await prisma.invoice.count({ where: { externalSource: "lms-checkout" } })).toBe(1);
    // [LMS-R8, T15-13] penjualan sudah berkwitansi → bukan pengecualian, hanya informasi.
    expect(await eventOf(p)).toBeNull();
    expect(await prisma.auditLog.count({ where: { action: "integration.lms-sale.info" } })).toBe(1);
  });

  it("order_id yang sama pada transaksi LMS lain → 409 LMS_TRANSACTION_CONFLICT, tanpa invoice kedua", async () => {
    const p = lmsSale();
    await postLms(p);
    const q = lmsSale({ order_id: p.order_id });
    const r = await postLms(q);
    expect(r.status).toBe(409);
    expect(r.body.error?.code).toBe("LMS_TRANSACTION_CONFLICT");
    expect(await prisma.invoice.count({ where: { externalSource: "lms-checkout" } })).toBe(1);
    // Transaksi q BELUM tercatat → tetap pekerjaan Finance (kotak), bukan informasi.
    expect((await eventOf(q))?.reason).toBe("LMS_TRANSACTION_CONFLICT");
    expect(await prisma.auditLog.count({ where: { action: "integration.lms-sale.info" } })).toBe(0);
  });

  it("[LMS-R8, T15-13] 409 atas penjualan berkwitansi tidak membuka ulang baris Pengecualian yang sudah RESOLVED; tercatat sebagai informasi; tutup buku tidak terhalang", async () => {
    await lockBooksThrough(PAID_DATE);
    const p = lmsSale();
    expect((await postLms(p)).status).toBe(422); // PERIOD_CLOSED → baris OPEN
    expect((await eventOf(p))?.status).toBe("OPEN");
    await lockBooksThrough(null);
    expect((await postLms(p, { idem: keyOf(p, 1) })).status).toBe(201); // kiriman ulang menutup baris
    const resolved = await eventOf(p);
    expect(resolved).toMatchObject({ status: "RESOLVED", resolution: "PROCESSED" });
    const r = await postLms({ ...p, gross_amount: 300_000, items: [lmsItem({ list_price: 300_000, net_amount: 300_000 })] }, { idem: keyOf(p, 2) });
    expect([r.status, r.body.error?.code]).toEqual([409, "LMS_TRANSACTION_CONFLICT"]);
    const after = await eventOf(p);
    expect(after).toMatchObject({ status: "RESOLVED", resolution: "PROCESSED", attempts: resolved!.attempts, lastSeenAt: resolved!.lastSeenAt });
    expect(await prisma.integrationEvent.count({ where: { status: "OPEN" } })).toBe(0);
    const { listLmsInfoEvents } = await import("@/server/services/lms-sales");
    const info = await listLmsInfoEvents(fx.finance);
    expect(info).toHaveLength(1);
    expect(info[0]).toMatchObject({ kind: "CONFLICT_ON_RECORDED", lmsTransactionId: p.lms_transaction_id, orderId: p.order_id, receiptNumber: KW(1) });
    const { getPeriodChecklist } = await import("@/server/services/periods");
    const [y, m] = PAID_DATE.split("-").map(Number);
    const ck = await getPeriodChecklist(fx.admin, { year: y, month: m });
    expect(ck.checks.find((c) => c.id === "integration-exceptions")?.ok).toBe(true);
  });

  it("Idempotency-Key tidak cocok dengan lms_transaction_id → 400 (konfigurasi pengirim; tanpa pengecualian)", async () => {
    const p = lmsSale();
    for (const idem of [`lms-tx:${(p.lms_transaction_id as number) + 1}`, "wp:midtrans:abc", "lms-tx:12:x"]) {
      const r = await postLms(p, { idem });
      expect(r.status, idem).toBe(400);
    }
    expect(await prisma.invoice.count({ where: { externalSource: "lms-checkout" } })).toBe(0);
    expect(await prisma.integrationEvent.count()).toBe(0);
  });

  it("galat bentuk → 422 VALIDATION tanpa reason; dicatat ke kotak sebagai PAYLOAD_INVALID (LMS-R2, T15-2)", async () => {
    const p = lmsSale({ gross_amount: 0 });
    const r = await postLms(p);
    expect(r.status).toBe(422);
    expect(r.body.error?.reason).toBeUndefined();
    expect(await prisma.integrationEvent.findMany({ select: { externalId: true, reason: true } })).toEqual([{ externalId: `${keyOf(p)}#bentuk`, reason: "PAYLOAD_INVALID" }]);
  });

  it("scope: kredensial web tidak dapat memakai lms-sales (403); kredensial LMS tidak dapat memakai participant-payments (403)", async () => {
    expect((await postLms(lmsSale(), {}, webCreds)).status).toBe(403);
    const { post } = makeCallers(() => lms);
    expect((await post(payloadAhead())).status).toBe(403);
  });
});

describe("LMS-R3: kirim ulang atas penjualan yang SUDAH berkwitansi — dedupe sebelum aturan penolakan (audit PR #15 T15-3)", () => {
  it.each([
    ["pelunasan manual", { payment_method: "manual", midtrans_transaction_id: null }],
    ["di atas Rp5 jt", { gross_amount: 6_000_000, items: [lmsItem({ list_price: 6_000_000, net_amount: 6_000_000 })] }],
    ["ID transaksi Midtrans berbeda", { midtrans_transaction_id: "mt-lain" }],
    ["metode bayar berbeda", { payment_method: "gopay" }],
  ])(":r1 dengan %s → 409 LMS_TRANSACTION_CONFLICT (bukan 422/200), tanpa pengecualian bisnis baru selain konflik", async (_n, over) => {
    const p = lmsSale();
    expect((await postLms(p)).status).toBe(201);
    const r = await postLms({ ...p, ...over }, { idem: keyOf(p, 1) });
    expect([r.status, r.body.error?.code]).toEqual([409, "LMS_TRANSACTION_CONFLICT"]);
    expect(await eventOf(p)).toBeNull(); // [LMS-R8, T15-13] informasi, bukan pengecualian
    expect(await prisma.invoice.count({ where: { externalSource: "lms-checkout" } })).toBe(1);
  });

  it(":r1 isi sama sesudah keadaan FMS berubah (produk diarsipkan, profil PKP, buku ditutup) → tetap 200 nomor sama, tanpa pengecualian", async () => {
    const p = lmsSale();
    expect((await postLms(p)).status).toBe(201);
    await prisma.product.update({ where: { code: "EL-PTOT-L4" }, data: { isActive: false } });
    await prisma.companySettings.update({ where: { id: 1 }, data: { isPkp: true } });
    await lockBooksThrough(PAID_DATE);
    const r = await postLms(p, { idem: keyOf(p, 1) });
    expect([r.status, (r.body.data as { receipt_number: string }).receipt_number]).toEqual([200, KW(1)]);
    expect(await prisma.integrationEvent.count()).toBe(0);
  });
});

describe("LMS-F5: penolakan bisnis → 422 + reason → kotak Pengecualian (sumber LMS), tidak ada yang tersimpan", () => {
  async function expectRejected(p: Json, reason: string, opts: { exception?: boolean; status?: number } = {}) {
    const before = await counts();
    const r = await postLms(p);
    expect(r.status, JSON.stringify(r.body)).toBe(opts.status ?? 422);
    expect(r.body.error?.reason).toBe(reason);
    expect(r.body.error).not.toHaveProperty("lms");
    const after = await counts();
    expect(after).toEqual(before);
    const ev = await eventOf(p);
    if (opts.exception === false) { expect(ev).toBeNull(); return r; }
    expect(ev).toMatchObject({ status: "OPEN", reason, orderId: p.order_id });
    const dto = await getIntegrationException(fx.finance, ev!.id);
    expect(dto).toMatchObject({ reasonLabel: LMS_EXCEPTION_REASONS[reason as keyof typeof LMS_EXCEPTION_REASONS].label, participantEmail: "pembeli@contoh.id", amount: p.gross_amount, paidAt: p.paid_at });
    return r;
  }

  it("PRODUCT_CODE_UNKNOWN (kode belum dibuat Finance) → Finance membuat produk → Proses ulang berhasil (RESOLVED) dengan nomor KW-LMS- pertama", async () => {
    const p = lmsSale({ items: [lmsItem({ product_code: "EL-BARU-L1" })] });
    await expectRejected(p, "PRODUCT_CODE_UNKNOWN");
    expect(await prisma.product.findUnique({ where: { code: "EL-BARU-L1" } })).toBeNull(); // integrasi tidak membuat produk
    const ev = (await eventOf(p))!;
    await createProduct(fx.finance, { code: "EL-BARU-L1", name: "Kursus baru", category: null, descriptionTemplate: "{name}", unit: "Akses", defaultPrice: 299_000, taxConfigId: null, isActive: true });
    const ok = await reprocessIntegrationException(fx.finance, ev.id, {});
    expect(ok).toMatchObject({ invoiceNumber: KW(1), alreadyRecorded: false, exception: { status: "RESOLVED" } });
    // LMS kemudian mengirim ulang (:r1) → 200 nomor yang sama, tidak ganda.
    const again = await postLms(p, { idem: keyOf(p, 1) });
    expect(again.status).toBe(200);
  });

  it("PRODUCT_CODE_UNKNOWN juga untuk kode kosong dan produk EL- yang diarsipkan", async () => {
    await expectRejected(lmsSale({ items: [lmsItem({ product_code: null })] }), "PRODUCT_CODE_UNKNOWN");
    await prisma.product.update({ where: { code: "EL-PTOT-L5" }, data: { isActive: false } });
    await expectRejected(lmsSale({ items: [lmsItem({ product_code: "EL-PTOT-L5" })] }), "PRODUCT_CODE_UNKNOWN");
  });

  it("AMOUNT_OVER_LIMIT: Rp5.000.001 ditolak; tepat Rp5.000.000 diterima (#136 L-2)", async () => {
    await expectRejected(lmsSale({ gross_amount: 5_000_001, items: [lmsItem({ list_price: 5_000_001, net_amount: 5_000_001 })] }), "AMOUNT_OVER_LIMIT");
    expect((await postLms(lmsSale({ gross_amount: 5_000_000, items: [lmsItem({ list_price: 5_000_000, net_amount: 5_000_000 })] }))).status).toBe(201);
  });

  it("ACCESS_PERIOD_INVALID: 367 hari, kosong, terbalik", async () => {
    await expectRejected(lmsSale({ items: [lmsItem({ access_end: `${new Date(Date.parse(`${PAID_DATE}T00:00:00Z`) + 367 * 86_400_000).toISOString().slice(0, 10)}T14:03:22+07:00` })] }), "ACCESS_PERIOD_INVALID");
    await expectRejected(lmsSale({ items: [lmsItem({ access_end: null })] }), "ACCESS_PERIOD_INVALID");
    await expectRejected(lmsSale({ items: [lmsItem({ access_start: ACCESS_END, access_end: PAID_AT })] }), "ACCESS_PERIOD_INVALID");
  });

  it("AMOUNT_MISMATCH: Σ net ≠ gross dan net ≠ harga − diskon", async () => {
    await expectRejected(lmsSale({ gross_amount: 299_001 }), "AMOUNT_MISMATCH");
    await expectRejected(lmsSale({ items: [lmsItem({ discount: 1_000 })] }), "AMOUNT_MISMATCH");
  });

  it("MANUAL_PAYMENT_NOT_SUPPORTED: pelunasan manual (payment_method manual, tanpa ID Midtrans) dan kiriman tanpa ID transaksi Midtrans (#136 L-5)", async () => {
    await expectRejected(lmsSale({ payment_method: "manual", midtrans_transaction_id: null }), "MANUAL_PAYMENT_NOT_SUPPORTED");
    await expectRejected(lmsSale({ midtrans_transaction_id: null }), "MANUAL_PAYMENT_NOT_SUPPORTED");
    expect(LMS_EXCEPTION_REASONS.MANUAL_PAYMENT_NOT_SUPPORTED.fix).toMatch(/bukan akun penampung/);
  });

  it.each([["MANUAL"], [" Manual "], ["man\u200Bual"], ["manual\uFEFF"], ["ｍａｎｕａｌ"]])("[LMS-R7, T15-8] payment_method %j (dengan ID Midtrans) tetap dikenali sebagai pelunasan manual", async (m) => {
    await expectRejected(lmsSale({ payment_method: m }), "MANUAL_PAYMENT_NOT_SUPPORTED");
  });

  it("FRAUD_NOT_ACCEPTED bila LMS mengirim capture tanpa accept (L-3); capture + accept dan settlement diterima", async () => {
    await expectRejected(lmsSale({ transaction_status: "capture", fraud_status: "challenge" }), "FRAUD_NOT_ACCEPTED");
    await expectRejected(lmsSale({ transaction_status: "capture" }), "FRAUD_NOT_ACCEPTED");
    expect((await postLms(lmsSale({ transaction_status: "capture", fraud_status: "accept" }))).status).toBe(201);
    expect((await postLms(lmsSale({ transaction_status: "settlement", fraud_status: "deny" }))).status).toBe(201);
  });

  it("PERIOD_CLOSED (buku ditutup sampai tanggal bayar) — reason LMS, bukan BOOKS_CLOSED; dapat diproses ulang setelah dibuka", async () => {
    await lockBooksThrough(PAID_DATE);
    const p = lmsSale();
    await expectRejected(p, "PERIOD_CLOSED");
    await lockBooksThrough(null);
    expect((await reprocessIntegrationException(fx.finance, (await eventOf(p))!.id, {})).exception.status).toBe("RESOLVED");
  });

  it("BEFORE_START_DATE: dibayar sebelum tanggal go-live kredensial → 422 dan MASUK kotak (audit PR #15 T15-1); go-live dikoreksi → Proses ulang berhasil", async () => {
    const p = lmsSale({ paid_at: `${D(31)}T10:00:00+07:00`, items: [lmsItem({ access_start: `${D(31)}T10:00:00+07:00`, access_end: `${new Date(Date.parse(`${D(31)}T00:00:00Z`) + 365 * 86_400_000).toISOString().slice(0, 10)}T10:00:00+07:00` })] });
    await expectRejected(p, "BEFORE_START_DATE");
    expect((await getIntegrationException(fx.finance, (await eventOf(p))!.id)).fix).toMatch(/tanggal go-live kredensial LMS/);
    await prisma.apiClient.update({ where: { id: lms.id }, data: { goLiveDate: new Date(`${D(40)}T00:00:00Z`) } });
    expect((await reprocessIntegrationException(fx.finance, (await eventOf(p))!.id, {})).exception.status).toBe("RESOLVED");
  });

  it("TAX_PROFILE_MISMATCH saat profil pajak PKP (#110/#129)", async () => {
    await prisma.companySettings.update({ where: { id: 1 }, data: { isPkp: true } });
    await expectRejected(lmsSale(), "TAX_PROFILE_MISMATCH");
  });

  it("ACCOUNT_NOT_CONFIGURED bila kredensial LMS tanpa akun penerima", async () => {
    await prisma.apiClient.update({ where: { id: lms.id }, data: { receivingCashAccountId: null } });
    await expectRejected(lmsSale(), "ACCOUNT_NOT_CONFIGURED");
  });

  it("Tandai selesai (Finance mencatat manual) → DISMISSED; daftar Pengecualian dapat dicari dengan email pembeli", async () => {
    const p = lmsSale({ gross_amount: 6_000_000, items: [lmsItem({ list_price: 6_000_000, net_amount: 6_000_000 })], buyer: { name: "Sari Unik", email: "sari.unik@contoh.id" } });
    await postLms(p);
    const page = await listIntegrationExceptions(fx.finance, { q: "sari.unik" });
    expect(page.items).toHaveLength(1);
    expect(page.items[0]).toMatchObject({ programTitle: "E-Learning Professional Trainer ToT Level 4", canReprocess: true });
    const done = await resolveIntegrationException(fx.finance, page.items[0]!.id, { reason: "Dicatat manual dengan e-meterai" });
    expect(done.status).toBe("DISMISSED");
  });
});

describe("LMS-F6: settlement — satu impor harian untuk web dan LMS (#130)", () => {
  it("laporan Midtrans yang sama mencocokkan pembayaran web dan LMS; lonceng menyebut sumber LMS", async () => {
    const w = await settlementWorldWeb();
    const p = lmsSale();
    await postLms(p);
    const res = await importCsv(fx.admin, csv(csvLine(w.mid, w.trx, "1004440"), csvLine(p.order_id as string, p.midtrans_transaction_id as string, "299000.00")));
    expect(res).toBeTruthy();
    const matches = await prisma.integrationSettlementMatch.findMany({ orderBy: { externalId: "asc" } });
    expect(matches.map((m) => [m.externalId.startsWith("lms-tx:") ? "lms" : "web", m.status])).toEqual([["lms", "COCOK"], ["web", "COCOK"]]);

    // Selisih nominal hanya pada LMS → lonceng menyebut checkout LMS.
    const q = lmsSale();
    await postLms(q);
    await importCsv(fx.admin, csv(csvLine(q.order_id as string, q.midtrans_transaction_id as string, "1000")));
    const items = await getNotifications(fx.admin);
    expect(items.find((i) => i.id === "settlement-mismatch")?.label).toBe("selisih settlement belum ditinjau (semuanya dari checkout LMS)");

    // [LMS-R7, T15-9] pembayaran WEB yang externalId-nya kebetulan berawalan "lms-tx:" tidak dihitung sebagai LMS.
    const { post } = makeCallers(() => webCreds);
    const pw = payloadAhead({ payment: { externalId: "lms-tx:palsu-1", midtrans: { orderId: "WEB-ORDER-2", transactionId: "web-trx-2" } } });
    expect((await post(pw)).status).toBe(201);
    await importCsv(fx.admin, csv(csvLine("WEB-ORDER-2", "web-trx-2", "1")));
    const items2 = await getNotifications(fx.admin);
    expect(items2.find((i) => i.id === "settlement-mismatch")?.label).toBe("selisih settlement belum ditinjau (1 di antaranya dari checkout LMS)");
  });

  async function settlementWorldWeb() {
    const { post } = makeCallers(() => webCreds);
    const mid = "WEB-ORDER-1", trx = "web-trx-1";
    const r = await post(payloadAhead({ payment: { midtrans: { orderId: mid, transactionId: trx } } }));
    expect(r.status).toBe(201);
    return { mid, trx };
  }
});

async function payWebFirst() {
  const { post } = makeCallers(() => webCreds);
  const r = await post(payloadAhead());
  expect(r.status).toBe(201);
  void OPENING;
  void nextTxId;
}
