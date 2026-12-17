import { randomUUID } from "node:crypto";
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { prisma } from "@/server/db";
import { resetDb, seedFixtures, demiChefInput, type Fixtures } from "../helpers/db";
import { createDraft, issueInvoice } from "@/server/services/invoices";
import { createCreditNote } from "@/server/services/credit-notes";

/**
 * P2 (migrasi 20261217000000_p2_db_guards):
 *  C-02 — trigger rencana pengakuan mengambil books_lock (bersama) PALING AWAL, sebelum mengunci baris invoice & accrual_opening.
 *  C-04 — rencana seq 1 wajib berlaku sejak tanggal invoice; alasan nota kredit manual ≥ 5 karakter (NK dari refund dikecualikan).
 */
const S = "2027-01-01";
let fx: Fixtures;
const sql = (q: string) => prisma.$executeRawUnsafe(q);
const sqlErr = async (q: string) => ((await sql(q).then(() => null, (e: Error) => e)) as Error | null)?.message ?? "";
// Baris tanpa periode program (invoice < S): `null` eksplisit agar helper mode konfigurasi produksi (TEST_ACCRUAL_START) tidak mengisinya.
const NO_PERIOD = () => ({ productId: fx.productId, description: "Diklat", quantity: 1, unit: "Pax", unitPrice: 2_000_000, discount: 0, taxConfigId: null, programStart: null, programEnd: null });
const setDay = (day: string) => vi.setSystemTime(new Date(`${day}T05:00:00.000Z`));

beforeEach(async () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  setDay("2026-11-10");
  await resetDb();
  fx = await seedFixtures({ finance: true, openingDate: "2026-09-01" });
  await prisma.companySettings.update({ where: { id: 1 }, data: { accrualStartDate: new Date(`${S}T00:00:00.000Z`) } });
});
afterEach(() => { vi.useRealTimers(); });
afterAll(async () => { await prisma.$disconnect(); });

describe("C-02 urutan kunci trigger rencana pengakuan", () => {
  it("books_lock diambil sebelum FOR UPDATE baris invoice dan sebelum accrual_opening_frozen; sisa badan fungsi tetap (pengecualian WP-09)", async () => {
    const def = (await prisma.$queryRawUnsafe<{ def: string }[]>(`SELECT pg_get_functiondef('trg_revenue_recognition_plans_check'::regproc) AS def`))[0]!.def;
    const lock = def.indexOf("pg_advisory_xact_lock_shared(hashtext('books_lock'))");
    expect(lock).toBeGreaterThan(0);
    expect(lock).toBeLessThan(def.indexOf("FOR UPDATE OF i"));
    expect(lock).toBeLessThan(def.indexOf("accrual_opening_frozen("));
    for (const keep of ["WP-09 keputusan 7", "WP-09 keputusan 6", "Urutan rencana pengakuan harus", "Buku akrual belum diaktifkan"]) expect(def).toContain(keep);
  });

  it("INSERT rencana lewat SQL langsung memegang books_lock (ShareLock advisory) di dalam transaksinya", async () => {
    const inv = await issueInvoice(fx.finance, (await createDraft(fx.finance, demiChefInput(fx, { invoiceDate: "2026-11-10", lines: [NO_PERIOD()] }))).id);
    const item = (await prisma.invoiceItem.findFirstOrThrow({ where: { invoiceId: inv.id } })).id;
    const held = await prisma.$transaction(async (tx) => {
      const before = await tx.$queryRawUnsafe<{ n: bigint }[]>(`SELECT count(*) AS n FROM pg_locks WHERE locktype = 'advisory' AND mode = 'ShareLock' AND pid = pg_backend_pid() AND objid = (hashtext('books_lock')::bigint & 4294967295)::oid`);
      await tx.$executeRawUnsafe(`INSERT INTO revenue_recognition_plans (id, "invoiceItemId", seq, recognition, "programStart", "programEnd", "effectiveFrom", reason, "createdById")
        VALUES ('${randomUUID()}', '${item}', 1, 'PROGRAM', '2026-11-20', '2026-11-25', '2026-11-10', NULL, '${fx.finance.userId}')`);
      const after = await tx.$queryRawUnsafe<{ n: bigint }[]>(`SELECT count(*) AS n FROM pg_locks WHERE locktype = 'advisory' AND mode = 'ShareLock' AND pid = pg_backend_pid() AND objid = (hashtext('books_lock')::bigint & 4294967295)::oid`);
      return [Number(before[0]!.n), Number(after[0]!.n)];
    });
    expect(held).toEqual([0, 1]);
  });
});

describe("C-04 pagar database", () => {
  it("rencana seq 1 dengan effectiveFrom ≠ tanggal invoice ditolak; = tanggal invoice diterima", async () => {
    const inv = await issueInvoice(fx.finance, (await createDraft(fx.finance, demiChefInput(fx, { invoiceDate: "2026-11-10", lines: [NO_PERIOD()] }))).id); // < S, tanpa periode → tanpa rencana
    const item = (await prisma.invoiceItem.findFirstOrThrow({ where: { invoiceId: inv.id } })).id;
    expect(await prisma.revenueRecognitionPlan.count({ where: { invoiceItemId: item } })).toBe(0);
    const ins = (eff: string) => sql(`INSERT INTO revenue_recognition_plans (id, "invoiceItemId", seq, recognition, "programStart", "programEnd", "effectiveFrom", reason, "createdById")
      VALUES ('${randomUUID()}', '${item}', 1, 'PROGRAM', '2026-11-20', '2026-11-25', '${eff}', NULL, '${fx.finance.userId}')`);
    expect((await ins("2026-11-11").then(() => "", (e: Error) => e.message))).toMatch(/Rencana pengakuan pertama harus berlaku sejak tanggal invoice \(2026-11-10\)/);
    await ins("2026-11-10");
    expect(await prisma.revenueRecognitionPlan.count({ where: { invoiceItemId: item } })).toBe(1);
  });

  it("alasan nota kredit manual < 5 karakter ditolak DB (juga alasan batal); service tetap lolos; constraint tervalidasi", async () => {
    setDay("2027-01-10");
    const inv = await issueInvoice(fx.finance, (await createDraft(fx.finance, demiChefInput(fx, {
      invoiceDate: "2027-01-10", lines: [{ productId: fx.productId, description: "Diklat", quantity: 1, unit: "Pax", unitPrice: 2_000_000, discount: 0, taxConfigId: null, programStart: "2027-01-10", programEnd: "2027-01-10" }],
    }))).id);
    const insert = (reason: string) => sql(`INSERT INTO credit_notes (id, "invoiceId", "creditNoteDate", amount, "vatAmount", reason, status, "createdById", "updatedAt")
      VALUES (gen_random_uuid(), '${inv.id}', '2027-01-10', 1000, 0, '${reason}', 'DRAFT', '${fx.finance.userId}', now())`);
    expect(await insert("abc ").then(() => "", (e: Error) => e.message)).toMatch(/credit_notes_reason_min5/);
    await insert("abcde");
    const nk = await createCreditNote(fx.finance, { invoiceId: inv.id, creditNoteDate: "2027-01-10", amount: 100_000, reason: "Potongan harga uji C-04", requestKey: randomUUID() });
    expect(await sqlErr(`UPDATE credit_notes SET "cancelReason" = 'x' WHERE id = '${nk.id}'`)).toMatch(/credit_notes_cancel_reason_min5|tidak diizinkan|tidak boleh/);
    const v = await prisma.$queryRawUnsafe<{ conname: string; convalidated: boolean }[]>(`SELECT conname, convalidated FROM pg_constraint WHERE conname IN ('credit_notes_reason_min5','credit_notes_cancel_reason_min5') ORDER BY conname`);
    expect(v).toEqual([{ conname: "credit_notes_cancel_reason_min5", convalidated: true }, { conname: "credit_notes_reason_min5", convalidated: true }]);
  });
});
