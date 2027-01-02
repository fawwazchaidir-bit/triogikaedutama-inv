import { readFileSync } from "node:fs";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/** Sesi pengguna untuk uji route manusia (requireApiUser dibaca dari modul auth/current). */
const session = vi.hoisted(() => ({ user: null as unknown }));
vi.mock("@/server/auth/current", () => ({ requireApiUser: async () => session.user }));

import { prisma } from "@/server/db";
import { resetDb, seedFixtures, type Fixtures } from "../helpers/db";
import { lockBooksThrough } from "../helpers/lock";
import type { MachineCreds } from "../helpers/machine";
import { markClearing } from "../helpers/clearing";
import { D, GO_LIVE, OPENING, extIdOf, makeCallers, merge, orderOf, payloadAhead as payload, type Json } from "../helpers/participant-payload";
import { createApiClient } from "@/server/services/integration-clients";
import { getTrialBalance } from "@/server/services/finance-ledger";
import { recordPayment } from "@/server/services/payments";
import { backfillSettlementMatches, getSettlementBatch, importSettlementCsv, listSettlementBatches, listSettlementMatches, previewSettlementImport } from "@/server/services/integration-settlement";
import { POST as PREVIEW_ROUTE } from "@/app/api/integration/settlement/preview/route";
import { GET as BATCHES_ROUTE, POST as IMPORT_ROUTE } from "@/app/api/integration/settlement/imports/route";
import { GET as BATCH_ROUTE } from "@/app/api/integration/settlement/imports/[id]/route";
import { GET as MATCHES_ROUTE } from "@/app/api/integration/settlement/matches/route";
import { AppError } from "@/server/errors";

/**
 * R7-C2 (keputusan CEO #113, #107(1), #117): pencocokan settlement Midtrans — SKEMA, MESIN, IMPOR CSV.
 * Pembayaran web dicatat NYATA lewat route mesin bertanda tangan; laporan settlement SINTETIS (tests/fixtures; bukan berkas nyata Midtrans) diimpor sebagai Administrator/Finance;
 * hasilnya dibuktikan dengan SQL langsung (status, alasan, nominal, audit) dan dengan sidik jari tabel buku (tidak ada yang bergeser).
 *
 * HITUNG TANGAN (fixture settlement-midtrans-sintetis.csv, tiga baris):
 *   P1  DP   : program Rp1.000.000 + biaya layanan Rp4.440 → nominal bruto yang di-charge Rp1.004.440; laporan SIM-0001 = 1004440.00      → COCOK
 *   P2  penuh: program Rp3.250.000 + biaya Rp0            → bruto Rp3.250.000;                        laporan SIM-0002 = 3240000.00      → SELISIH NOMINAL_BERBEDA (−Rp10.000)
 *   P3  DP   : bruto Rp1.004.440; SIM-0003 TIDAK ada di laporan                                                                          → tetap BELUM_DICOCOKKAN
 *   baris SIM-9999 tidak ada pembayarannya                                                                                                → TAK_DIKENAL (informasi)
 *   Ringkasan berkas: 3 baris sah, 0 ditolak, 1 baru cocok, 1 selisih, 0 dibalik, 1 tak dikenal, 0 sudah cocok, 0 kembar, 0 ambigu.
 */
const FIX = path.resolve(__dirname, "../fixtures");
const fixture = (name: string) => readFileSync(path.join(FIX, name), "utf8");
const FIXTURE_EN = "settlement-midtrans-sintetis.csv";

let fx: Fixtures;
let creds: MachineCreds & { id: string; systemUserId: string | null };
const { post } = makeCallers(() => creds);
const err = async (p: Promise<unknown>) => (await p.then(() => null, (e: unknown) => e)) as AppError;

/** Header + baris mentah → teks CSV baku Midtrans-like (koma). */
const csv = (...rows: string[]) => ["Order ID,Transaction ID,Payment Type,Settlement Time,Gross Amount,Status", ...rows].join("\n");
const line = (orderId: string, trx: string, gross: string, status = "settlement", extra: { type?: string; date?: string } = {}) => `${orderId},${trx},${extra.type ?? "bank_transfer"},${extra.date ?? "2027-02-02 03:00:00"},${gross},${status}`;

interface Web { paymentId: string; invoiceId: string; orderId: string; externalId: string; midtransOrderId: string }
/** Pembayaran web NYATA lewat route mesin. `mid` = order id & id transaksi Midtrans yang dikirim web (sasaran pencocokan). */
async function web(mid: string, over: Json = {}, trx = `${mid.toLowerCase()}-trx`): Promise<Web> {
  const p = payload(merge({ payment: { midtrans: { orderId: mid, transactionId: trx } } }, over));
  const r = await post(p);
  expect(r.status, JSON.stringify(r.body)).toBe(201);
  const data = r.body.data as { payment: { id: string }; invoice: { id: string } };
  return { paymentId: data.payment.id, invoiceId: data.invoice.id, orderId: orderOf(p), externalId: extIdOf(p), midtransOrderId: mid };
}
/** Skenario baku: P1 (DP, bruto 1.004.440), P2 (penuh, bruto 3.250.000), P3 (DP, bruto 1.004.440), id Midtrans sesuai fixture. */
async function threePayments() {
  const p1 = await web("SIM-0001", {}, "sim-trx-0001");
  const p2 = await web("SIM-0002", { payment: { kind: "penuh", amount: 3_250_000, serviceFee: 0, grossAmount: 3_250_000 } }, "sim-trx-0002");
  const p3 = await web("SIM-0003", {}, "sim-trx-0003");
  return { p1, p2, p3 };
}

const imp = (text: string, fileName = "settlement.csv", actor = fx.admin) => importSettlementCsv(actor, { fileName, text });
const matchRows = () => prisma.$queryRaw<{ o: string; s: string; reason: string | null; report: bigint | null; sdate: string | null; batch: string | null; matched: boolean }[]>`
  SELECT "midtransOrderId" AS o, status::text AS s, "reasonCode" AS reason, "reportAmount" AS report, "settlementDate"::text AS sdate, "batchId" AS batch, ("matchedAt" IS NOT NULL) AS matched
    FROM integration_settlement_matches ORDER BY "midtransOrderId"`;
const matchOf = (mid: string) => prisma.integrationSettlementMatch.findFirstOrThrow({ where: { midtransOrderId: mid } });
const audits = (action: string) => prisma.auditLog.findMany({ where: { action }, orderBy: { createdAt: "asc" } });
const batchCount = () => prisma.integrationSettlementBatch.count();

/** Sidik jari seluruh tabel buku + neraca saldo: pencocokan settlement TIDAK BOLEH menggeser satu pun. */
async function bookFingerprint() {
  const tables = ["payments", "invoices", "invoice_items", "cash_accounts", "cash_entries", "cash_transfers", "journal_entries", "journal_lines", "coa_accounts", "bank_statements", "bank_matches"];
  const out: Record<string, string> = {};
  for (const t of tables) out[t] = (await prisma.$queryRawUnsafe<{ h: string }[]>(`SELECT md5(COALESCE(string_agg(x::text, '|' ORDER BY x::text), '')) AS h FROM ${t} x`))[0]!.h;
  out.trialBalance = JSON.stringify(await getTrialBalance(fx.finance));
  return out;
}

beforeEach(async () => {
  await resetDb();
  fx = await seedFixtures({ finance: true, openingDate: OPENING });
  const coa = await prisma.coaAccount.create({ data: { code: "1-1210", name: "Midtrans (dalam penyelesaian)", type: "ASET", manualEntry: false } });
  const acct = await prisma.cashAccount.create({
    data: { name: "Midtrans (dalam penyelesaian)", kind: "BANK", coaAccountId: coa.id, openingBalance: 0n, openingDate: new Date(`${OPENING}T00:00:00.000Z`) },
  });
  await markClearing(fx.admin, acct.id);
  const { client, secret } = await createApiClient(fx.admin, { name: "Web utama — pembayaran peserta", scopes: ["participant-payments:write", "participant-payments:read"], receivingCashAccountId: acct.id, goLiveDate: GO_LIVE });
  const row = await prisma.apiClient.findUniqueOrThrow({ where: { id: client.id } });
  creds = { keyId: client.keyId, secret, id: client.id, systemUserId: row.systemUserId };
});
afterEach(() => { vi.restoreAllMocks(); session.user = null; });

// ───────────────────────────── Pembuatan baris saat pembayaran web dicatat ─────────────────────────────

describe("pembayaran web → baris pencocokan BELUM_DICOCOKKAN di transaksi yang sama", () => {
  it("satu pembayaran = satu baris; isi dibaca dari kiriman web (SQL langsung): order id, id transaksi, nominal BRUTO, waktu bayar; belum ada bukti apa pun", async () => {
    const w = await web("SIM-0001", {}, "sim-trx-0001");
    const rows = await prisma.$queryRaw<Record<string, unknown>[]>`
      SELECT m."paymentId", m."externalId", m."midtransOrderId", m."midtransTransactionId", m."expectedAmount", m."paidAt", m.status::text AS status, m."matchedAt", m."batchId", m."reasonCode", m."reportAmount",
             p."externalRef", p.amount AS "paymentAmount"
        FROM integration_settlement_matches m JOIN payments p ON p.id = m."paymentId"`;
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      paymentId: w.paymentId, externalId: w.externalId, externalRef: w.externalId, midtransOrderId: "SIM-0001", midtransTransactionId: "sim-trx-0001",
      expectedAmount: 1_004_440n, paymentAmount: 1_000_000n, status: "BELUM_DICOCOKKAN", matchedAt: null, batchId: null, reasonCode: null, reportAmount: null,
    });
    expect((rows[0]!.paidAt as Date).toISOString()).toBe(new Date(`${D(2)}T14:03:22+07:00`).toISOString());
  });

  it("kiriman ulang (200, duplikat) dan event kedua pesanan yang sama: satu baris per PEMBAYARAN, bukan per kiriman atau per pesanan", async () => {
    const p = payload(merge({ payment: { midtrans: { orderId: "SIM-0001", transactionId: "t1" } } }, {}));
    expect((await post(p)).status).toBe(201);
    expect((await post(p, { idem: "kunci-lain-1" })).status).toBe(200); // kiriman ulang dengan kunci baru: dijawab 200, tidak mencatat ulang
    expect(await prisma.integrationSettlementMatch.count()).toBe(1);
    // event kedua pesanan yang sama (pelunasan DP tidak didukung; DP kedua dengan externalId baru)
    const second = merge(p, { payment: { externalId: `midtrans:${extIdOf(p)}-2`, amount: 500_000, serviceFee: 2_000, grossAmount: 502_000, midtrans: { orderId: "SIM-0001B", transactionId: "t2" } } });
    expect((await post(second)).status).toBe(201);
    expect(await prisma.integrationSettlementMatch.count()).toBe(2);
    expect(await prisma.payment.count({ where: { externalSource: "web-utama" } })).toBe(2);
  });

  it("penolakan bisnis (buku ditutup) tidak meninggalkan baris pencocokan", async () => {
    await lockBooksThrough(D(2));
    const r = await post(payload());
    expect(r.status).toBe(409);
    expect(await prisma.integrationSettlementMatch.count()).toBe(0);
  });

  it("ATOMIK: bila penulisan baris pencocokan gagal, SELURUH pemrosesan dibatalkan (tidak ada pembayaran, invoice, pelanggan, produk, atau nomor terpakai)", async () => {
    await prisma.$executeRawUnsafe(`CREATE FUNCTION trg_uji_settlement_gagal() RETURNS trigger AS $$ BEGIN RAISE EXCEPTION 'uji: penulisan baris pencocokan gagal'; END; $$ LANGUAGE plpgsql`);
    await prisma.$executeRawUnsafe(`CREATE TRIGGER uji_settlement_gagal BEFORE INSERT ON integration_settlement_matches FOR EACH ROW EXECUTE FUNCTION trg_uji_settlement_gagal()`);
    const nextBefore = (await prisma.invoiceNumberSequence.findUniqueOrThrow({ where: { scopeKey: "ALL" } })).nextValue;
    try {
      vi.spyOn(console, "error").mockImplementation(() => undefined);
      const r = await post(payload());
      expect(r.status).toBe(500); // bukan penolakan bisnis: galat tak terduga, web akan mengulang
    } finally {
      await prisma.$executeRawUnsafe(`DROP TRIGGER uji_settlement_gagal ON integration_settlement_matches`);
      await prisma.$executeRawUnsafe(`DROP FUNCTION trg_uji_settlement_gagal()`);
    }
    expect({
      payments: await prisma.payment.count(), invoices: await prisma.invoice.count(), items: await prisma.invoiceItem.count(), webCustomers: await prisma.customer.count({ where: { externalSource: "web-utama" } }),
      webProducts: await prisma.product.count({ where: { code: { startsWith: "WEB-" } } }), matches: await prisma.integrationSettlementMatch.count(),
      next: (await prisma.invoiceNumberSequence.findUniqueOrThrow({ where: { scopeKey: "ALL" } })).nextValue,
    }).toEqual({ payments: 0, invoices: 0, items: 0, webCustomers: 0, webProducts: 0, matches: 0, next: nextBefore });
    // setelah penyebabnya hilang, kiriman baru diterima normal
    expect((await post(payload())).status).toBe(201);
    expect(await prisma.integrationSettlementMatch.count()).toBe(1);
  });

  it("pembayaran MANUAL Finance pada invoice web tidak punya baris pencocokan (hanya pembayaran asal web yang menunggu settlement)", async () => {
    const w = await web("SIM-0001", {}, "sim-trx-0001");
    const manual = await recordPayment(fx.finance, { cashAccountId: fx.bankAcctId, invoiceId: w.invoiceId, paymentDate: D(1), amount: 500_000, method: "Transfer" });
    expect(await prisma.payment.count({ where: { invoiceId: w.invoiceId, entryType: "PAYMENT" } })).toBe(2);
    expect(await prisma.integrationSettlementMatch.count()).toBe(1);
    expect(await prisma.integrationSettlementMatch.count({ where: { paymentId: manual.id } })).toBe(0);
    expect((await listSettlementMatches(fx.finance, {})).summary).toMatchObject({ total: 1, missingRows: 0 }); // pembayaran manual tidak dihitung "baris yang belum ada"
  });
});

// ───────────────────────────── Impor hitung tangan ─────────────────────────────

describe("impor settlement: skenario hitung tangan (cocok, selisih nominal, belum muncul, baris tak dikenal)", () => {
  it("fixture sintetis → P1 COCOK, P2 SELISIH NOMINAL_BERBEDA, P3 tetap BELUM, SIM-9999 tak dikenal; angka berkas, baris, audit, dan buku (SQL langsung)", async () => {
    const { p1, p2, p3 } = await threePayments();
    const before = await bookFingerprint();
    const res = await imp(fixture(FIXTURE_EN), "settlement-feb.csv");

    expect(res.counts).toEqual({ rows: 3, errors: 0, matched: 1, mismatch: 1, changed: 0, unknown: 1, alreadyMatched: 0, duplicate: 0, ambiguous: 0 });
    const m = await matchRows();
    const batchId = res.batch.id;
    expect(m).toEqual([
      { o: "SIM-0001", s: "COCOK", reason: null, report: 1_004_440n, sdate: "2027-02-02", batch: batchId, matched: true },
      { o: "SIM-0002", s: "SELISIH", reason: "NOMINAL_BERBEDA", report: 3_240_000n, sdate: "2027-02-02", batch: batchId, matched: false },
      { o: "SIM-0003", s: "BELUM_DICOCOKKAN", reason: null, report: null, sdate: null, batch: null, matched: false },
    ]);
    const p2Row = await matchOf("SIM-0002");
    expect(p2Row.reasonDetail).toContain("Rp3.240.000");
    expect(p2Row.reasonDetail).toContain("Rp3.250.000");
    expect(p2Row.reasonDetail).toContain("Rp-10.000");

    // berkas & baris (jejak bukti)
    const batch = await prisma.integrationSettlementBatch.findUniqueOrThrow({ where: { id: batchId } });
    expect(batch).toMatchObject({
      fileName: "settlement-feb.csv", rowCount: 3, errorCount: 0, matchedCount: 1, mismatchCount: 1, changedCount: 0, unknownCount: 1, alreadyMatchedCount: 0, duplicateCount: 0, ambiguousCount: 0, importedById: fx.admin.userId,
    });
    expect(batch.fileSha256).toMatch(/^[0-9a-f]{64}$/);
    expect(batch.mapping).toMatchObject({ orderId: "Order ID", transactionId: "Transaction ID", grossAmount: "Gross Amount", status: "Status", paymentType: "Payment Type", date: "Settlement Time" });
    const rows = await prisma.$queryRaw<{ n: number; o: string; outcome: string; gross: bigint; has: boolean }[]>`
      SELECT "rowNo" AS n, "midtransOrderId" AS o, outcome::text AS outcome, "grossAmount" AS gross, ("matchId" IS NOT NULL) AS has FROM integration_settlement_rows WHERE "batchId" = ${batchId}::uuid ORDER BY "rowNo"`;
    expect(rows).toEqual([
      { n: 2, o: "SIM-0001", outcome: "COCOK", gross: 1_004_440n, has: true },
      { n: 3, o: "SIM-0002", outcome: "SELISIH", gross: 3_240_000n, has: true },
      { n: 4, o: "SIM-9999", outcome: "TAK_DIKENAL", gross: 500_000n, has: false },
    ]);

    // audit: satu per perubahan status pembayaran + satu untuk berkas; actor = pengimpor
    const matched = await audits("integration.settlement.matched");
    const mismatch = await audits("integration.settlement.mismatch");
    expect(matched).toHaveLength(1);
    expect(matched[0]).toMatchObject({ entityType: "Payment", entityId: p1.paymentId, actorId: fx.admin.userId, actorRole: "ADMIN" });
    expect(matched[0]!.before).toMatchObject({ status: "BELUM_DICOCOKKAN" });
    expect(matched[0]!.after).toMatchObject({ status: "COCOK", reportAmount: 1_004_440, expectedAmount: 1_004_440, midtransOrderId: "SIM-0001", batchId });
    expect(mismatch).toHaveLength(1);
    expect(mismatch[0]).toMatchObject({ entityType: "Payment", entityId: p2.paymentId });
    expect(mismatch[0]!.after).toMatchObject({ status: "SELISIH", reasonCode: "NOMINAL_BERBEDA", reportAmount: 3_240_000, expectedAmount: 3_250_000 });
    expect(await audits("integration.settlement.status-changed")).toHaveLength(0);
    const importAudit = await audits("integration.settlement.import");
    expect(importAudit).toHaveLength(1);
    expect(importAudit[0]).toMatchObject({ entityType: "IntegrationSettlementBatch", entityId: batchId });
    expect(importAudit[0]!.after).toMatchObject({ rows: 3, matched: 1, mismatch: 1, unknown: 1 });
    expect(await prisma.auditLog.count({ where: { entityId: p3.paymentId, action: { startsWith: "integration.settlement" } } })).toBe(0); // P3 tidak disentuh

    // buku TIDAK bergeser sedikit pun
    expect(await bookFingerprint()).toEqual(before);
  });

  it("DTO hasil impor: perubahan per pembayaran (dari → ke, alasan) dan baris dengan hasilnya", async () => {
    const { p1, p2 } = await threePayments();
    const res = await imp(fixture(FIXTURE_EN));
    expect(res.changes.map((c) => `${c.paymentId}|${c.from}>${c.to}|${c.change}|${c.reason}`).sort()).toEqual([
      `${p1.paymentId}|BELUM_DICOCOKKAN>COCOK|NEW_COCOK|null`, `${p2.paymentId}|BELUM_DICOCOKKAN>SELISIH|NEW_SELISIH|NOMINAL_BERBEDA`,
    ].sort());
    expect(res.rows.map((r) => [r.rowNo, r.outcome, r.paymentId])).toEqual([[2, "COCOK", p1.paymentId], [3, "SELISIH", p2.paymentId], [4, "TAK_DIKENAL", null]]);
    expect(res.rows[1]!.detail).toContain("Nominal berbeda");
    expect(res.mapping.grossAmount).toBe("Gross Amount");
    expect(res.batch.counts.unknown).toBe(1);
  });

  it("fixture Indonesia (BOM, CRLF, ;, baris judul di atas tabel, 1.004.440,00, dd/mm/yyyy): capture tanpa kolom fraud sah; P3 (capture) COCOK", async () => {
    await threePayments();
    const res = await imp(fixture("settlement-midtrans-sintetis-id.csv"), "laporan-feb.csv");
    expect(res.delimiter).toBe(";");
    expect(res.headerRowNo).toBe(3);
    expect((await matchRows()).map((r) => [r.o, r.s, r.reason, r.sdate])).toEqual([
      ["SIM-0001", "COCOK", null, "2027-02-02"], ["SIM-0002", "COCOK", null, "2027-02-15"], ["SIM-0003", "COCOK", null, "2027-02-15"],
    ]);
    expect(res.counts).toMatchObject({ rows: 3, matched: 3, mismatch: 0, unknown: 0 });
  });

  it("tanpa kolom id transaksi: dicocokkan lewat order id + nominal saja; peringatan 'tanpa kolom status' tercatat di berkas", async () => {
    await web("SIM-0001", {}, "sim-trx-0001");
    const res = await imp("order_id,amount\nSIM-0001,1004440");
    expect(res.counts).toMatchObject({ rows: 1, matched: 1 });
    expect(res.issues).toEqual([expect.objectContaining({ severity: "WARNING", message: expect.stringContaining("tidak memiliki kolom status") })]);
    expect((await prisma.integrationSettlementBatch.findFirstOrThrow()).errors).toEqual(res.issues);
  });
});

// ───────────────────────────── Alasan selisih ─────────────────────────────

describe("alasan SELISIH terstruktur (tiap penyimpangan dibuktikan terpisah)", () => {
  it.each([
    ["nominal berbeda", (t: string) => line("SIM-0001", t, "1004439"), "NOMINAL_BERBEDA"],
    ["refund", (t: string) => line("SIM-0001", t, "1004440", "refund"), "REFUND_CHARGEBACK"],
    ["chargeback", (t: string) => line("SIM-0001", t, "1004440", "chargeback"), "REFUND_CHARGEBACK"],
    ["expire", (t: string) => line("SIM-0001", t, "1004440", "expire"), "STATUS_BUKAN_SETTLEMENT"],
    ["pending", (t: string) => line("SIM-0001", t, "1004440", "pending"), "STATUS_BUKAN_SETTLEMENT"],
    ["status asing", (t: string) => line("SIM-0001", t, "1004440", "lorem ipsum"), "STATUS_TIDAK_DIKENAL"],
    ["id transaksi berbeda", () => line("SIM-0001", "trx-lain", "1004440"), "TRANSAKSI_BERBEDA"],
  ])("%s → SELISIH %s; nominal tidak dibandingkan toleran dan status tidak diabaikan", async (_n, mk, reason) => {
    await web("SIM-0001", {}, "sim-trx-0001");
    await imp(csv(mk("sim-trx-0001")));
    const m = await matchOf("SIM-0001");
    expect(m).toMatchObject({ status: "SELISIH", reasonCode: reason, matchedAt: null });
    expect(m.reasonDetail && m.reasonDetail.length).toBeGreaterThan(10);
  });

  it("kolom fraud: capture + challenge → FRAUD_BUKAN_ACCEPT; capture + accept → COCOK", async () => {
    await web("SIM-0001", {}, "sim-trx-0001");
    await web("SIM-0002", {}, "sim-trx-0002");
    await imp(["Order ID,Transaction ID,Gross Amount,Status,Fraud Status", "SIM-0001,sim-trx-0001,1004440,capture,challenge", "SIM-0002,sim-trx-0002,1004440,capture,accept"].join("\n"));
    expect((await matchRows()).map((r) => [r.o, r.s, r.reason])).toEqual([["SIM-0001", "SELISIH", "FRAUD_BUKAN_ACCEPT"], ["SIM-0002", "COCOK", null]]);
  });

  it("settlement + refund untuk pembayaran yang sama dalam satu berkas → SELISIH (baris yang sah tidak menutupi refund); baris sah tetap tercatat COCOK di rincian", async () => {
    const w = await web("SIM-0001", {}, "sim-trx-0001");
    const res = await imp(csv(line("SIM-0001", "sim-trx-0001", "1004440"), line("SIM-0001", "sim-trx-0001", "1004440", "refund")));
    expect(await matchOf("SIM-0001")).toMatchObject({ status: "SELISIH", reasonCode: "REFUND_CHARGEBACK" });
    expect(res.rows.map((r) => [r.outcome, r.paymentId])).toEqual([["COCOK", w.paymentId], ["SELISIH", w.paymentId]]);
    expect(res.rows[0]!.detail).toContain("pembayaran berstatus SELISIH");
    expect(res.counts).toMatchObject({ mismatch: 1, matched: 0 });
  });

  it("nominal laporan = nominal program TANPA biaya layanan → SELISIH dengan petunjuk 'nominal bersih?'", async () => {
    await web("SIM-0001", {}, "sim-trx-0001");
    await imp(csv(line("SIM-0001", "sim-trx-0001", "1000000")));
    expect((await matchOf("SIM-0001")).reasonDetail).toContain("TANPA biaya layanan");
  });
});

// ───────────────────────────── Idempotensi & perubahan status ─────────────────────────────

describe("idempotensi: berkas yang sama tidak diproses dua kali", () => {
  it("impor ulang berkas identik → 409 FILE_ALREADY_IMPORTED; tidak ada berkas/baris/status/audit baru; variasi BOM & CRLF tetap dianggap berkas yang sama", async () => {
    await threePayments();
    const text = fixture(FIXTURE_EN);
    const first = await imp(text, "a.csv");
    const snapshot = async () => ({ batches: await batchCount(), rows: await prisma.integrationSettlementRow.count(), audit: await prisma.auditLog.count(), matches: await matchRows() });
    const before = await snapshot();
    for (const variant of [text, `\uFEFF${text}`, text.replace(/\n/g, "\r\n")]) {
      const e = await err(imp(variant, "nama-lain.csv", fx.finance));
      expect(e).toBeInstanceOf(AppError);
      expect(e.code).toBe("CONFLICT");
      expect(e.status).toBe(409);
      expect(e.extra).toMatchObject({ reason: "FILE_ALREADY_IMPORTED", batchId: first.batch.id, importedByName: fx.admin.name });
      expect(e.message).toContain("sudah pernah diimpor");
    }
    expect(await snapshot()).toEqual(before);
  });

  it("berkas yang BEDA satu karakter diproses (hash isi, bukan nama berkas); baris yang sudah COCOK menjadi SUDAH_COCOK tanpa perubahan atau audit baru", async () => {
    await threePayments();
    await imp(fixture(FIXTURE_EN), "a.csv");
    const matchedAuditBefore = (await audits("integration.settlement.matched")).length;
    const m1 = await matchOf("SIM-0001");
    const res = await imp(`${fixture(FIXTURE_EN)}\n`.replace("SIM-9999", "SIM-9998"), "a.csv"); // nama sama, isi beda
    expect(res.counts).toMatchObject({ rows: 3, matched: 0, mismatch: 1, changed: 0, unknown: 1, alreadyMatched: 1 });
    expect(res.rows.map((r) => r.outcome)).toEqual(["SUDAH_COCOK", "SELISIH", "TAK_DIKENAL"]);
    expect(await matchOf("SIM-0001")).toMatchObject({ status: "COCOK", batchId: m1.batchId, matchedAt: m1.matchedAt }); // tidak ditimpa
    expect(await audits("integration.settlement.matched")).toHaveLength(matchedAuditBefore);
    expect(await audits("integration.settlement.mismatch")).toHaveLength(1); // P2 SELISIH dengan alasan sama: tidak diaudit ulang
    expect(await batchCount()).toBe(2);
  });

  it("impor serentak berkas yang sama: tepat satu berhasil, yang lain 409; hasil akhir sama dengan satu impor", async () => {
    await threePayments();
    const text = fixture(FIXTURE_EN);
    const results = await Promise.allSettled([imp(text, "x1.csv", fx.admin), imp(text, "x2.csv", fx.finance), imp(text, "x3.csv", fx.admin)]);
    expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(1);
    for (const r of results.filter((x) => x.status === "rejected")) expect(((r as PromiseRejectedResult).reason as AppError).extra).toMatchObject({ reason: "FILE_ALREADY_IMPORTED" });
    expect(await batchCount()).toBe(1);
    expect((await matchRows()).map((r) => r.s)).toEqual(["COCOK", "SELISIH", "BELUM_DICOCOKKAN"]);
    expect(await audits("integration.settlement.matched")).toHaveLength(1);
  });
});

describe("perubahan status tidak diam-diam: dibalik → tercatat di audit dan terhitung di berkas", () => {
  it("COCOK lalu laporan baru memuat refund → SELISIH (REFUND_CHARGEBACK): audit status-changed berisi sebelum/sesudah, changedCount 1, matchedAt dikosongkan", async () => {
    const w = await web("SIM-0001", {}, "sim-trx-0001");
    await imp(csv(line("SIM-0001", "sim-trx-0001", "1004440")), "hari-1.csv");
    expect(await matchOf("SIM-0001")).toMatchObject({ status: "COCOK" });
    const res = await imp(csv(line("SIM-0001", "sim-trx-0001", "1004440", "settlement"), line("SIM-0001", "sim-trx-0001", "1004440", "refund")), "hari-2.csv");
    expect(res.counts).toMatchObject({ matched: 0, mismatch: 1, changed: 1, alreadyMatched: 1 });
    expect(res.changes).toEqual([expect.objectContaining({ paymentId: w.paymentId, from: "COCOK", to: "SELISIH", change: "CHANGED_TO_SELISIH", reason: "REFUND_CHARGEBACK" })]);
    expect(await matchOf("SIM-0001")).toMatchObject({ status: "SELISIH", reasonCode: "REFUND_CHARGEBACK", matchedAt: null, batchId: res.batch.id });
    const ch = await audits("integration.settlement.status-changed");
    expect(ch).toHaveLength(1);
    expect(ch[0]!.before).toMatchObject({ status: "COCOK" });
    expect(ch[0]!.after).toMatchObject({ status: "SELISIH", reasonCode: "REFUND_CHARGEBACK", batchFile: "hari-2.csv" });
    expect(ch[0]!.summary).toContain("DIBALIK");
    expect(res.rows.map((r) => r.outcome)).toEqual(["SUDAH_COCOK", "SELISIH"]);
    expect((await prisma.integrationSettlementBatch.findUniqueOrThrow({ where: { id: res.batch.id } })).changedCount).toBe(1);
  });

  it("SELISIH lalu berkas koreksi memuat nominal benar → COCOK (dibalik, diaudit); alasan SELISIH hilang", async () => {
    const w = await web("SIM-0001", {}, "sim-trx-0001");
    await imp(csv(line("SIM-0001", "sim-trx-0001", "1000000")), "salah.csv");
    expect(await matchOf("SIM-0001")).toMatchObject({ status: "SELISIH", reasonCode: "NOMINAL_BERBEDA" });
    const res = await imp(csv(line("SIM-0001", "sim-trx-0001", "1004440")), "koreksi.csv");
    expect(res.counts).toMatchObject({ matched: 1, changed: 1, mismatch: 0 });
    expect(await matchOf("SIM-0001")).toMatchObject({ status: "COCOK", reasonCode: null, reasonDetail: null, reportAmount: 1_004_440n });
    const ch = await audits("integration.settlement.status-changed");
    expect(ch).toHaveLength(1);
    expect(ch[0]).toMatchObject({ entityId: w.paymentId });
    expect(ch[0]!.before).toMatchObject({ status: "SELISIH", reasonCode: "NOMINAL_BERBEDA" });
    expect(ch[0]!.after).toMatchObject({ status: "COCOK" });
  });

  it("SELISIH dengan alasan berbeda pada berkas berikut → diperbarui (UPDATED_SELISIH, diaudit sebagai mismatch); alasan sama DAN nominal laporan serta isi baris dasar sama → tidak ditulis ulang; alasan sama tetapi nominal laporan berubah → ditulis ulang (R7-F3)", async () => {
    await web("SIM-0001", {}, "sim-trx-0001");
    await imp(csv(line("SIM-0001", "sim-trx-0001", "1")), "a.csv");
    const first = await matchOf("SIM-0001");
    // R7-F3 (T2-3): aturan lama di tes ini ("alasan sama → tidak ditulis ulang" walau nominal laporan 1 → 2) adalah cacat T2-3 itu sendiri; kini yang tidak ditulis ulang adalah bukti yang SAMA
    // (alasan NOMINAL_BERBEDA, nominal laporan 1, isi baris dasar sama) di berkas lain: letak baris dan tanggal baris berbeda tidak dihitung.
    const same = await imp(csv(line("ASING-1", "asing-trx", "1"), line("SIM-0001", "sim-trx-0001", "1", "settlement", { date: "2027-02-05 03:00:00" })), "b.csv");
    expect(same.changes).toEqual([]);
    expect(await matchOf("SIM-0001")).toMatchObject({ batchId: first.batchId, reportAmount: 1n });
    // alasan SAMA (NOMINAL_BERBEDA) tetapi nominal laporan berubah 1 → 2: baris pencocokan ditulis ulang dengan batch baru, rincian dan nominal laporan diperbarui
    const revised = await imp(csv(line("SIM-0001", "sim-trx-0001", "2")), "b2.csv");
    expect(revised.changes[0]).toMatchObject({ change: "UPDATED_SELISIH", from: "SELISIH", to: "SELISIH", reason: "NOMINAL_BERBEDA" });
    expect(await matchOf("SIM-0001")).toMatchObject({ status: "SELISIH", reasonCode: "NOMINAL_BERBEDA", batchId: revised.batch.id, reportAmount: 2n });
    expect((await matchOf("SIM-0001")).reasonDetail).toContain("Rp2");
    const res = await imp(csv(line("SIM-0001", "sim-trx-0001", "1004440", "expire")), "c.csv"); // alasan lain
    expect(res.changes[0]).toMatchObject({ change: "UPDATED_SELISIH", reason: "STATUS_BUKAN_SETTLEMENT" });
    expect(await matchOf("SIM-0001")).toMatchObject({ status: "SELISIH", reasonCode: "STATUS_BUKAN_SETTLEMENT", batchId: res.batch.id });
    expect(await audits("integration.settlement.status-changed")).toHaveLength(0); // SELISIH → SELISIH bukan pembalikan keputusan
    expect(await audits("integration.settlement.mismatch")).toHaveLength(3); // a.csv (baru), b2.csv (nominal laporan berubah), c.csv (alasan lain); b.csv tidak menulis apa pun
  });
});

// ───────────────────────────── Baris kembar, tak dikenal, ambigu ─────────────────────────────

describe("baris kembar, order id yang sama di dua pembayaran, dan baris tak dikenal", () => {
  it("baris kembar di berkas yang sama (isi DAN tanggal sama): hanya yang pertama dihitung (DUPLIKAT); isi sama bertanggal BERBEDA = bukti lain (R7-E1, tinjauan tahap 2); satu pembayaran dicocokkan sekali, satu audit", async () => {
    await web("SIM-0001", {}, "sim-trx-0001");
    const res = await imp(csv(line("SIM-0001", "sim-trx-0001", "1004440"), line("SIM-0001", "sim-trx-0001", "1004440", "settlement", { date: "2027-02-03 03:00:00" }), line("SIM-0001", "sim-trx-0001", "1004440")));
    expect(res.rows.map((r) => r.outcome)).toEqual(["COCOK", "COCOK", "DUPLIKAT"]);
    expect(res.counts).toMatchObject({ rows: 3, matched: 1, duplicate: 1, mismatch: 0 });
    expect(await audits("integration.settlement.matched")).toHaveLength(1);
    expect(res.rows[2]!.detail).toContain("kembar dari baris 2");
  });

  it("order id sama pada dua pembayaran web: tanpa id transaksi → AMBIGU (tidak dicocokkan); dengan id transaksi → dicocokkan ke yang tepat", async () => {
    const a = await web("DUP-1", {}, "trx-a");
    const b = await web("DUP-1", {}, "trx-b");
    const no = await imp("Order ID,Gross Amount\nDUP-1,1004440");
    expect(no.rows.map((r) => r.outcome)).toEqual(["AMBIGU"]);
    expect(no.counts).toMatchObject({ ambiguous: 1, matched: 0 });
    expect((await prisma.integrationSettlementMatch.findMany({ where: { midtransOrderId: "DUP-1" } })).map((m) => m.status)).toEqual(["BELUM_DICOCOKKAN", "BELUM_DICOCOKKAN"]);
    const yes = await imp("Order ID,Transaction ID,Gross Amount\nDUP-1,trx-b,1004440");
    expect(yes.rows.map((r) => [r.outcome, r.paymentId])).toEqual([["COCOK", b.paymentId]]);
    expect((await prisma.integrationSettlementMatch.findUniqueOrThrow({ where: { paymentId: a.paymentId } })).status).toBe("BELUM_DICOCOKKAN");
  });

  it("baris tak dikenal = informasi (bukan galat): berkas tetap diimpor dan tidak ada pembayaran yang berubah", async () => {
    await web("SIM-0001", {}, "sim-trx-0001");
    const res = await imp(csv(line("TIDAK-ADA", "x", "1000"), line("TIDAK-ADA-2", "y", "2000")));
    expect(res.counts).toMatchObject({ rows: 2, unknown: 2, matched: 0, mismatch: 0, errors: 0 });
    expect((await matchOf("SIM-0001")).status).toBe("BELUM_DICOCOKKAN");
    expect(await audits("integration.settlement.matched")).toHaveLength(0);
    expect(await audits("integration.settlement.import")).toHaveLength(1);
  });

  it("pembayaran yang BARU sampai ke FMS sesudah berkas diimpor tidak dicocokkan ulang otomatis (batasan terdokumentasi, kontrak §8.11 butir 10); laporan lain yang memuatnya mencocokkannya", async () => {
    const same = csv(line("SIM-LATE", "late-trx", "1004440"));
    expect((await imp(same, "hari-1.csv")).rows.map((r) => r.outcome)).toEqual(["TAK_DIKENAL"]);
    await web("SIM-LATE", {}, "late-trx"); // baru dikirim web (mis. antrean outbox tertunda) setelah laporan hari-1 diimpor
    expect((await matchOf("SIM-LATE")).status).toBe("BELUM_DICOCOKKAN");
    expect(await err(imp(same, "hari-1-lagi.csv"))).toMatchObject({ extra: { reason: "FILE_ALREADY_IMPORTED" } }); // berkas yang sama tidak diproses ulang
    const wider = await imp(`${same}\n${line("SIM-LAIN", "lain-trx", "1000")}`, "hari-1-dan-2.csv"); // laporan berikutnya (cakupan lebih luas) memuatnya
    expect(wider.rows.map((r) => r.outcome)).toEqual(["COCOK", "TAK_DIKENAL"]);
    expect((await matchOf("SIM-LATE")).status).toBe("COCOK");
  });

  it("pencarian order id tepat (huruf besar/kecil dibedakan): 'sim-0001' tidak cocok dengan 'SIM-0001'", async () => {
    await web("SIM-0001", {}, "sim-trx-0001");
    const res = await imp(csv(line("sim-0001", "sim-trx-0001", "1004440")));
    expect(res.rows.map((r) => r.outcome)).toEqual(["TAK_DIKENAL"]);
  });
});

// ───────────────────────────── Berkas rusak ─────────────────────────────

describe("berkas rusak: baris galat dilaporkan tanpa menghentikan impor; header tak dikenal/semua baris rusak = ditolak tanpa mencatat berkas", () => {
  it("satu baris rusak + dua baris sah → diimpor; errorCount 1; rincian galat tersimpan di berkas (dengan nomor baris)", async () => {
    await web("SIM-0001", {}, "sim-trx-0001");
    const res = await imp(csv(line("SIM-0001", "sim-trx-0001", "1004440"), line("SIM-RUSAK", "t", "abc"), line("SIM-9", "t9", "1.000")));
    expect(res.counts).toMatchObject({ rows: 2, errors: 1, matched: 1, unknown: 1 });
    expect(res.issues).toEqual([{ row: 3, severity: "ERROR", message: 'Format nominal tidak dikenali: "abc"' }]);
    const b = await prisma.integrationSettlementBatch.findUniqueOrThrow({ where: { id: res.batch.id } });
    expect(b.errorCount).toBe(1);
    expect(b.errors).toEqual(res.issues);
  });

  it("header tak dikenal → 422 HEADER_NOT_RECOGNIZED dengan judul yang terbaca; tidak ada berkas tercatat", async () => {
    const e = await err(imp("Foo,Bar\n1,2"));
    expect(e).toMatchObject({ code: "VALIDATION", extra: { reason: "HEADER_NOT_RECOGNIZED", headers: ["Foo", "Bar"] } });
    expect(await batchCount()).toBe(0);
  });

  it("semua baris rusak → 422 NO_VALID_ROWS; berkas TIDAK tercatat (hash tidak 'terbakar'), jadi versi yang diperbaiki dapat diimpor", async () => {
    await web("SIM-0001", {}, "sim-trx-0001");
    const bad = csv(line("SIM-0001", "sim-trx-0001", "abc"));
    const e = await err(imp(bad));
    expect(e).toMatchObject({ code: "VALIDATION", extra: { reason: "NO_VALID_ROWS" } });
    expect(await batchCount()).toBe(0);
    expect((await imp(csv(line("SIM-0001", "sim-trx-0001", "1004440")))).counts.matched).toBe(1);
  });

  it("berkas pada batas maksimum (5.000 baris) diproses utuh dalam satu transaksi; satu baris lebih → ditolak sebelum menyentuh basis data", async () => {
    await web("SIM-0001", {}, "sim-trx-0001");
    const many = (n: number) => csv(line("SIM-0001", "sim-trx-0001", "1004440"), ...Array.from({ length: n - 1 }, (_, i) => line(`NONE-${i}`, `t${i}`, "1000")));
    const t0 = Date.now();
    const res = await imp(many(5000), "besar.csv");
    expect(res.counts).toMatchObject({ rows: 5000, matched: 1, unknown: 4999, errors: 0 });
    expect(await prisma.integrationSettlementRow.count()).toBe(5000);
    expect(Date.now() - t0).toBeLessThan(25_000);
    expect(await err(imp(many(5001), "terlalu-besar.csv"))).toMatchObject({ code: "VALIDATION", extra: { reason: "TOO_MANY_ROWS" } });
    expect(await batchCount()).toBe(1);
  });

  it("masukan salah bentuk: nama berkas kosong, teks kosong, teks bukan string, terlalu besar → 422 per kolom", async () => {
    for (const body of [{ fileName: "", text: "x" }, { fileName: "a.csv", text: "" }, { fileName: "a.csv" }, { text: "x" }, { fileName: "a.csv", text: 5 }, { fileName: "a.csv", text: "a".repeat(1_000_001) }]) {
      const e = await err(importSettlementCsv(fx.admin, body));
      expect(e, JSON.stringify(body).slice(0, 60)).toMatchObject({ code: "VALIDATION" });
    }
    expect(await batchCount()).toBe(0);
  });

  it("injeksi rumus: order id/status berawalan = + - @ disimpan dengan tanda petik di depan (aman dibuka di spreadsheet); tidak menjadi galat", async () => {
    const res = await imp(csv(line("=cmd|' /C calc'!A0", "@x", "1000", "+cmd"), line("SIM-OK", "t", "=1+1")));
    expect(res.counts).toMatchObject({ rows: 1, errors: 1, unknown: 1 });
    const row = await prisma.integrationSettlementRow.findFirstOrThrow();
    expect(row).toMatchObject({ midtransOrderId: "'=cmd|' /C calc'!A0", midtransTransactionId: "'@x", statusText: "'+cmd", outcome: "TAK_DIKENAL" });
    expect(res.rows[0]!.midtransOrderId.startsWith("'")).toBe(true);
    expect(res.issues[0]!.message).toContain(`"'=1+1"`);
    const stored = await prisma.integrationSettlementRow.findMany({ select: { midtransOrderId: true, midtransTransactionId: true, statusText: true, paymentType: true, fraudStatusText: true } });
    for (const r of stored) for (const v of Object.values(r)) if (typeof v === "string") expect(v).not.toMatch(/^[=+\-@\t\r]/);
  });
});

// ───────────────────────────── Pratinjau ─────────────────────────────

describe("pratinjau: apa yang AKAN terjadi, tanpa menulis apa pun", () => {
  it("angka sama dengan hasil impor; tidak ada berkas/baris/status/audit baru; menandai berkas yang sudah pernah diimpor", async () => {
    await threePayments();
    const auditBefore = await prisma.auditLog.count();
    const pv = await previewSettlementImport(fx.finance, { fileName: "p.csv", text: fixture(FIXTURE_EN) });
    expect(pv.alreadyImported).toBeNull();
    expect(pv.counts).toEqual({ rows: 3, errors: 0, matched: 1, mismatch: 1, changed: 0, unknown: 1, alreadyMatched: 0, duplicate: 0, ambiguous: 0 });
    expect(pv.changes.map((c) => c.to).sort()).toEqual(["COCOK", "SELISIH"]);
    expect(await batchCount()).toBe(0);
    expect(await prisma.integrationSettlementRow.count()).toBe(0);
    expect((await matchRows()).every((r) => r.s === "BELUM_DICOCOKKAN")).toBe(true);
    expect(await prisma.auditLog.count()).toBe(auditBefore);

    const real = await imp(fixture(FIXTURE_EN));
    expect(real.counts).toEqual(pv.counts);
    const again = await previewSettlementImport(fx.admin, { fileName: "p.csv", text: fixture(FIXTURE_EN) });
    expect(again.alreadyImported).toMatchObject({ batchId: real.batch.id, importedByName: fx.admin.name });
  });

  it("pratinjau menolak berkas yang tak sah seperti impor (header tak dikenal)", async () => {
    expect(await err(previewSettlementImport(fx.admin, { fileName: "p.csv", text: "Foo,Bar\n1,2" }))).toMatchObject({ code: "VALIDATION", extra: { reason: "HEADER_NOT_RECOGNIZED" } });
  });
});

// ───────────────────────────── Baris yang belum ada (pembayaran lama) ─────────────────────────────

describe("pembayaran web yang barisnya belum ada: dibuatkan aman-ulang; impor tidak melewatkannya", () => {
  it("baris dihapus (meniru pembayaran sebelum fitur) → ringkasan menyebut missingRows; impor membuatnya lalu mencocokkannya; backfill aman diulang", async () => {
    await web("SIM-0001", {}, "sim-trx-0001");
    await prisma.$executeRawUnsafe(`DELETE FROM integration_settlement_matches`);
    expect((await listSettlementMatches(fx.admin, {})).summary).toMatchObject({ total: 0, missingRows: 1 });
    const res = await imp(csv(line("SIM-0001", "sim-trx-0001", "1004440")));
    expect(res.counts).toMatchObject({ matched: 1, unknown: 0 });
    expect((await matchRows()).map((r) => r.s)).toEqual(["COCOK"]);
    expect(await backfillSettlementMatches(prisma)).toEqual({ created: 0, skipped: [] });
    expect((await listSettlementMatches(fx.admin, {})).summary.missingRows).toBe(0);
  });

  it("backfill: membuat BELUM_DICOCOKKAN dari externalMeta; melewati (dan melaporkan) pembayaran yang externalMeta-nya tidak lengkap; tidak menyentuh baris yang ada", async () => {
    const a = await web("SIM-0001", {}, "sim-trx-0001");
    const b = await web("SIM-0002", {}, "sim-trx-0002");
    await imp(csv(line("SIM-0001", "sim-trx-0001", "1004440")));
    await prisma.$executeRawUnsafe(`DELETE FROM integration_settlement_matches WHERE "paymentId" = '${b.paymentId}'`);
    await prisma.$executeRawUnsafe(`ALTER TABLE payments DISABLE TRIGGER USER`);
    try { await prisma.$executeRawUnsafe(`UPDATE payments SET "externalMeta" = '{"midtrans":{"orderId":"X"}}'::jsonb WHERE id = '${b.paymentId}'`); }
    finally { await prisma.$executeRawUnsafe(`ALTER TABLE payments ENABLE TRIGGER USER`); }
    expect(await backfillSettlementMatches(prisma)).toEqual({ created: 0, skipped: [b.paymentId] });
    expect((await prisma.integrationSettlementMatch.findUniqueOrThrow({ where: { paymentId: a.paymentId } })).status).toBe("COCOK");
  });
});

// ───────────────────────────── Pagar basis data ─────────────────────────────

describe("pagar di basis data (bukan hanya layanan)", () => {
  async function seeded() {
    await web("SIM-0001", {}, "sim-trx-0001");
    return imp(csv(line("SIM-0001", "sim-trx-0001", "1004440"), line("X", "x", "1")), "uji.csv");
  }

  it("berkas & barisnya append-only: UPDATE/DELETE ditolak trigger", async () => {
    const res = await seeded();
    for (const sql of [
      `UPDATE integration_settlement_batches SET "fileName" = 'ubah'`, `DELETE FROM integration_settlement_batches`,
      `UPDATE integration_settlement_rows SET "grossAmount" = 1`, `DELETE FROM integration_settlement_rows`,
    ]) await expect(prisma.$executeRawUnsafe(sql), sql).rejects.toThrow(/append-only/);
    expect((await prisma.integrationSettlementBatch.findUniqueOrThrow({ where: { id: res.batch.id } })).fileName).toBe("uji.csv");
  });

  it("sha256 unik dan harus heksa 64 huruf kecil", async () => {
    const res = await seeded();
    const base = { fileName: "x", rowCount: 0, errorCount: 0, matchedCount: 0, mismatchCount: 0, changedCount: 0, unknownCount: 0, alreadyMatchedCount: 0, duplicateCount: 0, ambiguousCount: 0, mapping: {}, errors: [], importedById: fx.admin.userId };
    await expect(prisma.integrationSettlementBatch.create({ data: { ...base, fileSha256: res.batch.fileSha256 } })).rejects.toMatchObject({ code: "P2002" });
    for (const bad of ["abc", "G".repeat(64), "A".repeat(64)]) await expect(prisma.integrationSettlementBatch.create({ data: { ...base, fileSha256: bad } })).rejects.toThrow(/sha256_hex/);
    await expect(prisma.integrationSettlementBatch.create({ data: { ...base, fileSha256: "a".repeat(64), rowCount: -1 } })).rejects.toThrow(/counts/);
  });

  it("bentuk status ↔ kolom dijaga CHECK: COCOK tanpa waktu/berkas, SELISIH tanpa alasan, BELUM berbukti, alasan di luar katalog → ditolak", async () => {
    const res = await seeded();
    const w = await web("SIM-0002", {}, "sim-trx-0002");
    const upd = (set: string) => prisma.$executeRawUnsafe(`UPDATE integration_settlement_matches SET ${set} WHERE "paymentId" = '${w.paymentId}'`);
    await expect(upd(`status = 'COCOK'`)).rejects.toThrow(/status_shape/);
    await expect(upd(`status = 'COCOK', "matchedAt" = now()`)).rejects.toThrow(/status_shape/); // tanpa berkas
    await expect(upd(`status = 'SELISIH', "batchId" = '${res.batch.id}'`)).rejects.toThrow(/status_shape/); // tanpa alasan
    await expect(upd(`status = 'SELISIH', "batchId" = '${res.batch.id}', "reasonCode" = 'NGAWUR'`)).rejects.toThrow(/reason_known/);
    await expect(upd(`"reasonCode" = 'NOMINAL_BERBEDA'`)).rejects.toThrow(/status_shape/); // BELUM tidak boleh membawa alasan
    await expect(upd(`status = 'COCOK', "matchedAt" = now(), "batchId" = '${res.batch.id}', "reasonCode" = 'NOMINAL_BERBEDA'`)).rejects.toThrow(/status_shape/);
    await upd(`status = 'SELISIH', "batchId" = '${res.batch.id}', "reasonCode" = 'NOMINAL_BERBEDA'`); // bentuk yang sah lolos
    expect((await matchOf("SIM-0002")).status).toBe("SELISIH");
  });

  it("baris laporan: hasil yang menunjuk pembayaran wajib bermatchId; TAK_DIKENAL/AMBIGU tidak boleh; nomor baris unik per berkas", async () => {
    const res = await seeded();
    const base = { batchId: res.batch.id, midtransOrderId: "Z", grossAmount: 1n };
    await expect(prisma.integrationSettlementRow.create({ data: { ...base, rowNo: 50, outcome: "COCOK" } })).rejects.toThrow(/outcome_match/);
    const m = await matchOf("SIM-0001");
    await expect(prisma.integrationSettlementRow.create({ data: { ...base, rowNo: 51, outcome: "TAK_DIKENAL", matchId: m.id } })).rejects.toThrow(/outcome_match/);
    await expect(prisma.integrationSettlementRow.create({ data: { ...base, rowNo: 2, outcome: "DUPLIKAT" } })).rejects.toMatchObject({ code: "P2002" });
    await prisma.integrationSettlementRow.create({ data: { ...base, rowNo: 52, outcome: "DUPLIKAT" } });
  });

  it("pembayaran yang punya baris pencocokan tidak dapat dihapus (RESTRICT); satu baris per pembayaran (unik)", async () => {
    const w = await web("SIM-0001", {}, "sim-trx-0001");
    await expect(prisma.integrationSettlementMatch.create({ data: { paymentId: w.paymentId, externalId: "x", midtransOrderId: "y", midtransTransactionId: "z", expectedAmount: 1n } })).rejects.toMatchObject({ code: "P2002" });
    await prisma.$executeRawUnsafe(`ALTER TABLE payments DISABLE TRIGGER USER`);
    try { await expect(prisma.$executeRawUnsafe(`DELETE FROM payments WHERE id = '${w.paymentId}'`)).rejects.toThrow(/foreign key|violates/i); }
    finally { await prisma.$executeRawUnsafe(`ALTER TABLE payments ENABLE TRIGGER USER`); }
  });
});

// ───────────────────────────── Daftar, umur, izin, route ─────────────────────────────

describe("daftar pembayaran web & ringkasan; izin; route", () => {
  it("ringkasan & umur: 'belum dicocokkan > 2 hari' dihitung dari tanggal bayar (WIB); filter status/staleOnly/q; DTO berisi nominal & alasan", async () => {
    const old = await web("SIM-OLD", { payment: { paidAt: `${D(5)}T10:00:00+07:00` } }, "trx-old");
    const fresh = await web("SIM-NEW", { payment: { paidAt: `${D(1)}T10:00:00+07:00` } }, "trx-new");
    const edge = await web("SIM-EDGE", { payment: { paidAt: `${D(2)}T10:00:00+07:00` } }, "trx-edge"); // tepat 2 hari: BELUM terlambat (batasnya "lebih dari 2")
    await imp(csv(line("SIM-NEW", "trx-new", "1004440"), line("SIM-EDGE", "trx-edge", "5")));
    const all = await listSettlementMatches(fx.finance, {});
    expect(all.summary).toEqual({ total: 3, belumDicocokkan: 1, cocok: 1, selisih: 1, belumLebihDari2Hari: 1, staleDays: 2, selisihBelumDitinjau: 1, belumLebihDari2HariBelumDitinjau: 1, missingRows: 0 }); // R7-E8: tanpa catatan tinjauan, yang belum ditinjau = semuanya
    expect(all.items.map((i) => [i.midtransOrderId, i.status, i.stale, i.ageDays])).toEqual([["SIM-OLD", "BELUM_DICOCOKKAN", true, 5], ["SIM-EDGE", "SELISIH", false, 2], ["SIM-NEW", "COCOK", false, 1]]);
    expect((await listSettlementMatches(fx.finance, { staleOnly: "1" })).items.map((i) => i.paymentId)).toEqual([old.paymentId]);
    expect((await listSettlementMatches(fx.finance, { status: "SELISIH" })).items[0]).toMatchObject({
      paymentId: edge.paymentId, expectedAmount: 1_004_440, amount: 1_000_000, reportAmount: 5, reason: "NOMINAL_BERBEDA", reasonLabel: "Nominal berbeda", customerName: "Budi Santoso",
    });
    expect((await listSettlementMatches(fx.finance, { q: "trx-new" })).items.map((i) => i.paymentId)).toEqual([fresh.paymentId]);
    expect((await listSettlementMatches(fx.finance, { q: "tidak-ada" })).filtered).toBe(0);
    expect(await err(listSettlementMatches(fx.finance, { status: "LUNAS" }))).toMatchObject({ code: "VALIDATION" });
  });

  it("izin: Finance Manager (cadangan, #117) dan Administrator (pelaksana) boleh mengimpor; Staf FORBIDDEN untuk semua aksi dan tidak ada yang tersimpan", async () => {
    await web("SIM-0001", {}, "sim-trx-0001");
    for (const a of [fx.staff, fx.staff2]) {
      for (const run of [
        () => importSettlementCsv(a, { fileName: "a.csv", text: fixture(FIXTURE_EN) }), () => previewSettlementImport(a, { fileName: "a.csv", text: fixture(FIXTURE_EN) }),
        () => listSettlementMatches(a, {}), () => listSettlementBatches(a, {}), () => getSettlementBatch(a, "6f1c1f0e-5b1a-4e8e-8f58-0a3a6a2c9b11", {}),
      ]) expect(await err(run())).toMatchObject({ code: "FORBIDDEN" });
    }
    expect(await batchCount()).toBe(0);
    const byFinance = await imp(csv(line("SIM-0001", "sim-trx-0001", "1004440")), "elva.csv", fx.finance);
    expect(byFinance.batch.importedByName).toBe(fx.finance.name);
    const a = await audits("integration.settlement.matched");
    expect(a[0]).toMatchObject({ actorId: fx.finance.userId, actorRole: "FINANCE" });
  });

  it("riwayat berkas & rincian: daftar terbaru dulu, halaman, filter hasil baris; id tak sah/tak ada → 404", async () => {
    await threePayments();
    const one = await imp(fixture(FIXTURE_EN), "pertama.csv");
    const two = await imp(csv(line("SIM-0003", "sim-trx-0003", "1004440")), "kedua.csv");
    const list = await listSettlementBatches(fx.admin, {});
    expect(list).toMatchObject({ total: 2, page: 1, pageSize: 20 });
    expect(list.items.map((b) => b.fileName)).toEqual(["kedua.csv", "pertama.csv"]);
    const detail = await getSettlementBatch(fx.admin, one.batch.id, { outcome: "SELISIH" });
    expect(detail.batch).toMatchObject({ id: one.batch.id, fileName: "pertama.csv", importedByName: fx.admin.name });
    expect(detail.filtered).toBe(1);
    expect(detail.rows).toEqual([expect.objectContaining({ rowNo: 3, midtransOrderId: "SIM-0002", outcome: "SELISIH", grossAmount: 3_240_000 })]);
    expect((await getSettlementBatch(fx.admin, two.batch.id, {})).rows).toHaveLength(1);
    expect(await err(getSettlementBatch(fx.admin, "bukan-uuid", {}))).toMatchObject({ code: "NOT_FOUND" });
    expect(await err(getSettlementBatch(fx.admin, "6f1c1f0e-5b1a-4e8e-8f58-0a3a6a2c9b11", {}))).toMatchObject({ code: "NOT_FOUND" });
    expect(await err(getSettlementBatch(fx.admin, one.batch.id, { outcome: "NGAWUR" }))).toMatchObject({ code: "VALIDATION" });
  });

  describe("route manusia (/api/integration/settlement/**)", () => {
    const json = async (res: Response) => (await res.json()) as { data?: Record<string, unknown>; error?: { code: string; message: string; reason?: string } };
    const same = { "sec-fetch-site": "same-origin", "content-type": "application/json" };
    const postReq = (p: string, body: unknown, headers: Record<string, string> = same) => new Request(`http://app.test/api/integration/settlement/${p}`, { method: "POST", headers, body: JSON.stringify(body) });
    const getReq = (p: string, qs = "") => new Request(`http://app.test/api/integration/settlement/${p}${qs}`);

    it("alur lengkap lewat route: pratinjau → impor (201) → impor ulang (409 + reason) → riwayat → rincian → daftar", async () => {
      await threePayments();
      session.user = fx.finance;
      const pv = await json(await PREVIEW_ROUTE(postReq("preview", { fileName: "r.csv", text: fixture(FIXTURE_EN) })));
      expect(pv.data).toMatchObject({ alreadyImported: null, counts: { matched: 1, mismatch: 1, unknown: 1 } });
      const created = await IMPORT_ROUTE(postReq("imports", { fileName: "r.csv", text: fixture(FIXTURE_EN) }));
      expect(created.status).toBe(201);
      const batch = (await json(created)).data!.batch as { id: string };
      const dup = await IMPORT_ROUTE(postReq("imports", { fileName: "r2.csv", text: fixture(FIXTURE_EN) }));
      expect(dup.status).toBe(409);
      expect((await json(dup)).error).toMatchObject({ code: "CONFLICT", reason: "FILE_ALREADY_IMPORTED" });
      expect((await json(await BATCHES_ROUTE(getReq("imports", "?page=1")))).data).toMatchObject({ total: 1, items: [{ id: batch.id }] });
      const detail = await json(await BATCH_ROUTE(getReq(`imports/${batch.id}`, "?outcome=TAK_DIKENAL"), { params: Promise.resolve({ id: batch.id }) }));
      expect(detail.data).toMatchObject({ filtered: 1, rows: [{ midtransOrderId: "SIM-9999", outcome: "TAK_DIKENAL" }] });
      const list = await json(await MATCHES_ROUTE(getReq("matches", "?status=SELISIH")));
      expect(list.data).toMatchObject({ filtered: 1, summary: { total: 3, cocok: 1, selisih: 1, belumDicocokkan: 1 } });
    });

    it("Staf 403; asal tidak sama (CSRF) 403; tipe konten salah 400; badan JSON rusak 400; galat bentuk 422", async () => {
      session.user = fx.staff;
      expect((await PREVIEW_ROUTE(postReq("preview", { fileName: "r.csv", text: fixture(FIXTURE_EN) }))).status).toBe(403);
      expect((await IMPORT_ROUTE(postReq("imports", { fileName: "r.csv", text: fixture(FIXTURE_EN) }))).status).toBe(403);
      expect((await MATCHES_ROUTE(getReq("matches"))).status).toBe(403);
      expect((await BATCHES_ROUTE(getReq("imports"))).status).toBe(403);
      session.user = fx.admin;
      expect((await IMPORT_ROUTE(postReq("imports", { fileName: "r.csv", text: "x" }, { origin: "http://jahat.example", host: "app.test", "content-type": "application/json" }))).status).toBe(403);
      expect((await IMPORT_ROUTE(postReq("imports", { fileName: "r.csv", text: "x" }, { "sec-fetch-site": "same-origin", "content-type": "text/plain" }))).status).toBe(400);
      expect((await IMPORT_ROUTE(new Request("http://app.test/api/integration/settlement/imports", { method: "POST", headers: same, body: "{rusak" }))).status).toBe(400);
      const bad = await IMPORT_ROUTE(postReq("imports", { fileName: "r.csv", text: "Foo,Bar\n1,2" }));
      expect(bad.status).toBe(422);
      expect((await json(bad)).error).toMatchObject({ code: "VALIDATION", reason: "HEADER_NOT_RECOGNIZED" });
      expect(await batchCount()).toBe(0);
    });
  });
});
