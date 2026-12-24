import { randomUUID } from "node:crypto";
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Tx } from "@/server/db";

/**
 * Sela uji: `afterIssue` dijalankan DI DALAM transaksi pemrosesan web, tepat sesudah `issueInvoiceTx` sukses (rencana pengakuan seq 1 sudah dibuat, status ISSUED) —
 * tempat menyuntikkan SQL yang memicu pagar basis data SUNGGUHAN (bukan galat tiruan): galat Postgres asli menjalar lewat Prisma ke `translateKnownError`.
 */
const hooks = vi.hoisted(() => ({ afterIssue: null as null | ((tx: Tx, invoiceId: string) => Promise<void>) }));
vi.mock("@/server/services/invoices", async (importOriginal) => {
  const m = await importOriginal<typeof import("@/server/services/invoices")>();
  return {
    ...m,
    issueInvoiceTx: async (...a: Parameters<typeof m.issueInvoiceTx>) => {
      const r = await m.issueInvoiceTx(...a);
      await hooks.afterIssue?.(a[0], a[2]);
      return r;
    },
  };
});

import { prisma } from "@/server/db";
import { resetDb, seedFixtures, demiChefInput, type Fixtures } from "../helpers/db";
import type { MachineCreds } from "../helpers/machine";
import { GO_LIVE, OPENING, TODAY, D, addDays, extIdOf, makeCallers, next, payloadAhead as payload } from "../helpers/participant-payload";
import { setAccrualStart } from "../helpers/accrual-era";
import { createApiClient } from "@/server/services/integration-clients";
import { markClearing } from "../helpers/clearing";
import { createDraft } from "@/server/services/invoices";
import { reprocessIntegrationException } from "@/server/services/integration-exceptions";
import { translateKnownError } from "@/server/services/participant-payments";
import { exceptionReasonOf } from "@/server/services/integration-events";
import { EXCEPTION_REASON_IDS } from "@/lib/integration/exception-reasons";
import { AppError } from "@/server/errors";

/**
 * R7-B2 (§3 butir 1): pesan trigger BARU/akrual dari main yang dapat tersentuh jalur POST pembayaran peserta diterjemahkan ke alasan katalog terdekat (4xx stabil, masuk kotak
 * Pengecualian), bukan 5xx yang diulang web tanpa akhir. Teks diambil dari basis data NYATA (migrasi main), dipicu lewat SQL sungguhan:
 *   • C-04 "Rencana pengakuan pertama harus berlaku sejak tanggal invoice (…)"       (20261217000000_p2_db_guards)
 *   • "Urutan rencana pengakuan harus …, bukan …"                                   (20261207000000, 20261217000000)
 *   • "Rencana pengakuan pendapatan hanya untuk invoice terbit (status …)"           (20261207000000, 20261217000000)
 *   • "Rencana pengakuan pendapatan (seq 1) tidak dibuat/tidak sama dengan periode baris …" (pagar COMMIT, 20261207000000)
 * Pagar yang TIDAK diterjemahkan (bagan akun B-16, tagihan pemasok K-14, nota kredit C-03/C-04) dibuktikan tak tersentuh jalur POST: tabelnya tidak ditulis.
 */
const S_AKRUAL = D(45);
let fx: Fixtures;
let midtransAcct: string;
let creds: MachineCreds & { id: string; systemUserId: string | null };
const { post } = makeCallers(() => creds);
const eventsOf = (extId: string) => prisma.integrationEvent.findMany({ where: { externalId: extId } });
const err = async (p: Promise<unknown>) => (await p.then(() => null, (e: unknown) => e));

const counts = async () => ({
  customers: await prisma.customer.count({ where: { externalSource: "web-utama" } }),
  products: await prisma.product.count({ where: { code: { startsWith: "WEB-" } } }),
  invoices: await prisma.invoice.count(),
  items: await prisma.invoiceItem.count(),
  payments: await prisma.payment.count(),
  plans: await prisma.revenueRecognitionPlan.count(),
  nextNumber: (await prisma.invoiceNumberSequence.findUniqueOrThrow({ where: { scopeKey: "ALL" } })).nextValue,
});

beforeEach(async () => {
  hooks.afterIssue = null;
  await resetDb();
  fx = await seedFixtures({ finance: true, openingDate: OPENING });
  await setAccrualStart(S_AKRUAL);
  const coa = await prisma.coaAccount.create({ data: { code: "1-1210", name: "Midtrans (dalam penyelesaian)", type: "ASET", manualEntry: false } });
  midtransAcct = (await prisma.cashAccount.create({
    data: { name: "Midtrans (dalam penyelesaian)", kind: "BANK", coaAccountId: coa.id, openingBalance: 0n, openingDate: new Date(`${OPENING}T00:00:00.000Z`) },
  })).id;
  await markClearing(fx.admin, midtransAcct);
  const { client, secret } = await createApiClient(fx.admin, {
    name: "Web utama — pembayaran peserta", scopes: ["participant-payments:write", "participant-payments:read"], receivingCashAccountId: midtransAcct, goLiveDate: GO_LIVE,
  });
  creds = { keyId: client.keyId, secret, id: client.id, systemUserId: (await prisma.apiClient.findUniqueOrThrow({ where: { id: client.id } })).systemUserId };
});
afterEach(() => { hooks.afterIssue = null; });
afterAll(async () => { await prisma.$disconnect(); });

/** SQL sisip rencana pengakuan mentah untuk baris invoice `item` (tanpa lewat service). */
const insertPlan = (tx: Tx, item: string, seq: number, effectiveFrom: string) => tx.$executeRawUnsafe(
  `INSERT INTO revenue_recognition_plans (id, "invoiceItemId", seq, recognition, "programStart", "programEnd", "effectiveFrom", reason, "createdById")
   VALUES ('${randomUUID()}', '${item}', ${seq}, 'PROGRAM', '2030-01-01', '2030-01-05', '${effectiveFrom}', 'uji pagar', '${fx.finance.userId}')`,
);
const firstItemOf = async (tx: Tx, invoiceId: string) => (await tx.invoiceItem.findFirstOrThrow({ where: { invoiceId }, orderBy: { lineNo: "asc" } })).id;
const invoiceDateOf = async (tx: Tx, invoiceId: string) => (await tx.invoice.findUniqueOrThrow({ where: { id: invoiceId } })).invoiceDate.toISOString().slice(0, 10);

/** Skenario pemicu: tiap entri menyuntikkan SQL yang ditolak pagar NYATA; `message` = potongan teks yang harus ada di galat Postgres asli. */
const SCENARIOS: { name: string; message: RegExp; inject: (tx: Tx, invoiceId: string) => Promise<unknown> }[] = [
  {
    name: "C-04 rencana pertama berlaku bukan sejak tanggal invoice",
    message: /Rencana pengakuan pertama harus berlaku sejak tanggal invoice \(\d{4}-\d{2}-\d{2}\)/,
    inject: async (tx, id) => insertPlan(tx, await firstItemOf(tx, id), 1, addDays(await invoiceDateOf(tx, id), 1)),
  },
  {
    name: "urutan rencana salah (seq 5 padahal berikutnya 2)",
    message: /Urutan rencana pengakuan harus 2, bukan 5/,
    inject: async (tx, id) => insertPlan(tx, await firstItemOf(tx, id), 5, TODAY),
  },
  {
    name: "rencana untuk invoice yang belum terbit (draft)",
    message: /Rencana pengakuan pendapatan hanya untuk invoice terbit \(status DRAFT\)/,
    inject: async (tx) => {
      const draft = await tx.invoice.findFirstOrThrow({ where: { status: "DRAFT" }, include: { items: true } });
      return insertPlan(tx, draft.items[0]!.id, 1, TODAY);
    },
  },
  {
    name: "rencana seq 1 tidak sama dengan periode baris (pagar COMMIT)",
    message: /Rencana pengakuan pendapatan \(seq 1\) tidak dibuat\/tidak sama dengan periode baris 1 saat invoice diterbitkan/,
    // baris invoice terbit diubah di bawah pagar (trigger dimatikan sementara DI DALAM transaksi ini, dinyalakan lagi sebelum COMMIT): hanya pagar COMMIT yang menangkapnya
    inject: async (tx, id) => {
      await tx.$executeRawUnsafe(`ALTER TABLE invoice_items DISABLE TRIGGER USER`);
      await tx.$executeRawUnsafe(`UPDATE invoice_items SET "programEnd" = "programEnd" + 1 WHERE "invoiceId" = '${id}'`);
      await tx.$executeRawUnsafe(`ALTER TABLE invoice_items ENABLE TRIGGER USER`);
    },
  },
];

describe("pesan trigger NYATA dari basis data (SQL langsung) → translateKnownError", () => {
  it.each(SCENARIOS.slice(0, 3))("$name: galat Postgres asli diterjemahkan ke 422 PROGRAM_PERIOD_REQUIRED yang tercatat sebagai pengecualian", async (sc) => {
    // invoice terbit era akrual berperiode (rencana seq 1 ada) + satu draft untuk skenario "belum terbit"
    const r = await post(payload());
    expect(r.status, JSON.stringify(r.body)).toBe(201);
    await createDraft(fx.finance, demiChefInput(fx, { invoiceDate: TODAY, paymentTermDays: 30 }));
    const inv = await prisma.invoice.findFirstOrThrow({ where: { status: "ISSUED" } });
    const e = await err(prisma.$transaction((tx) => sc.inject(tx, inv.id)));
    expect(e, "pagar harus menolak").not.toBeNull();
    expect(String((e as Error).message)).toMatch(sc.message);
    const t = translateKnownError(e);
    expect(t).toBeInstanceOf(AppError);
    expect(t).toMatchObject({ code: "VALIDATION", status: 422, extra: { reason: "PROGRAM_PERIOD_REQUIRED" } });
    expect(exceptionReasonOf(t)).toBe("PROGRAM_PERIOD_REQUIRED");
    expect(EXCEPTION_REASON_IDS).toContain("PROGRAM_PERIOD_REQUIRED"); // alasan yang SUDAH ada di katalog — tidak ada alasan baru
    expect(t!.message).toMatch(sc.message);
  });
});

describe("jalur POST nyata: pagar rencana pengakuan menolak di tengah transaksi → 422 (bukan 5xx), rollback total, masuk kotak, Proses ulang pulih", () => {
  it.each(SCENARIOS)("$name", async (sc) => {
    expect((await post(payload())).status).toBe(201); // membuat produk WEB-17 + pelanggan (agar rollback terukur)
    await createDraft(fx.finance, demiChefInput(fx, { invoiceDate: TODAY, paymentTermDays: 30 })); // bahan skenario 'belum terbit'
    const p = payload({ registration: { participant: { email: "siti@example.com", name: "Siti" } } });
    const before = await counts();
    hooks.afterIssue = async (tx, id) => { hooks.afterIssue = null; await sc.inject(tx, id); };
    const r = await post(p);
    expect(r.status, JSON.stringify(r.body)).toBe(422);
    expect(r.body.error).toMatchObject({ code: "VALIDATION", reason: "PROGRAM_PERIOD_REQUIRED" });
    expect(r.body.error?.message).toMatch(sc.message);
    expect(r.body.error?.fieldErrors?.["registration.program.scheduleStart"]).toBeTruthy();
    expect(await counts()).toEqual(before); // tak ada pelanggan, invoice, rencana, pembayaran, ataupun nomor terpakai
    const [ev] = await eventsOf(extIdOf(p));
    expect(ev).toMatchObject({ status: "OPEN", reason: "PROGRAM_PERIOD_REQUIRED", attempts: 1 });
    expect(ev!.message).toMatch(sc.message);

    // penyebab sementara hilang → Proses ulang mencatat dan menutup pengecualian (fixableInFms = true)
    const out = await reprocessIntegrationException(fx.finance, ev!.id, {});
    expect(out.alreadyRecorded).toBe(false);
    expect((await eventsOf(extIdOf(p)))[0]).toMatchObject({ status: "RESOLVED", resolution: "PROCESSED" });
    expect((await counts()).invoices).toBe(before.invoices + 1);
  });

  it("pembayaran lanjutan (event kedua pada invoice yang ada) tidak membuat rencana → pagar rencana tidak pernah menyentuhnya", async () => {
    const p = payload();
    expect((await post(p)).status).toBe(201);
    const plans = await prisma.revenueRecognitionPlan.count();
    hooks.afterIssue = async () => { throw new Error("issueInvoiceTx tidak boleh dipanggil untuk event kedua"); };
    const r = await post(next(p, { payment: { amount: 500_000, serviceFee: 0, grossAmount: 500_000 } }));
    expect(r.status, JSON.stringify(r.body)).toBe(201);
    expect(await prisma.revenueRecognitionPlan.count()).toBe(plans);
  });
});

describe("jangkauan: jalur POST tidak menulis tabel yang pagarnya sengaja TIDAK diterjemahkan (bagan akun B-16, kas, pemasok K-14, nota kredit C-03/C-04, periode)", () => {
  /** Sidik jari baris: jumlah baris + daftar xmin (xmin berubah pada INSERT/UPDATE; jumlah pada DELETE). SELECT … FOR SHARE tidak mengubah xmin. */
  const fingerprint = async (table: string) => {
    const [row] = await prisma.$queryRawUnsafe<{ n: number; x: string }[]>(`SELECT count(*)::int AS n, COALESCE(string_agg(xmin::text, ',' ORDER BY xmin::text::bigint), '') AS x FROM "${table}"`);
    return `${row!.n}|${row!.x}`;
  };
  const NOT_WRITTEN = [
    "coa_accounts", "cash_accounts", "company_settings", "tax_configurations", "vendors", "vendor_bills", "vendor_bill_lines", "vendor_bill_payments", "credit_notes",
    "credit_note_number_sequences", "request_tombstones", "accrual_journals", "accrual_journal_lines", "accrual_templates", "prepaid_schedules", "accrual_openings",
    "accounting_periods", "accounting_period_accrual_snapshots", "journal_entries", "journal_lines", "cash_entries", "cash_transfers", "bank_accounts",
  ];
  const WRITTEN = ["customers", "products", "invoices", "invoice_items", "revenue_recognition_plans", "payments", "invoice_number_sequences", "audit_logs", "integration_events"];

  it("alur lengkap era akrual (DP → DP kedua → penuh pesanan lain → penolakan bisnis): tabel pagar-tak-diterjemahkan TIDAK berubah; tabel inti berubah", async () => {
    const snap = async (tables: string[]) => Object.fromEntries(await Promise.all(tables.map(async (t) => [t, await fingerprint(t)] as const)));
    const untouchedBefore = await snap(NOT_WRITTEN);
    const writtenBefore = await snap(WRITTEN);
    const a = payload();
    expect((await post(a)).status).toBe(201);
    expect((await post(next(a, { payment: { amount: 500_000, serviceFee: 0, grossAmount: 500_000 } }))).status).toBe(201);
    const b = payload({ registration: { participant: { email: "siti@example.com", name: "Siti" } }, payment: { kind: "penuh", amount: 3_250_000, serviceFee: 0, grossAmount: 3_250_000 } });
    expect((await post(b)).status).toBe(201);
    expect((await post(next(a, { payment: { amount: 9_000_000, serviceFee: 0, grossAmount: 9_000_000 } }))).status).toBe(422); // OVERPAYMENT → kotak Pengecualian
    expect(await snap(NOT_WRITTEN)).toEqual(untouchedBefore);
    const writtenAfter = await snap(WRITTEN);
    for (const t of WRITTEN) expect(writtenAfter[t], `${t} harus berubah (kontrol: sidik jari memang mendeteksi tulisan)`).not.toBe(writtenBefore[t]);
  });
});
