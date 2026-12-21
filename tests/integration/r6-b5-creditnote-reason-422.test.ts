import { randomUUID } from "node:crypto";
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { prisma } from "@/server/db";
import { demiChefInput, resetDb, seedFixtures, type Fixtures } from "../helpers/db";
import { errorResponse } from "@/server/http";
import { createDraft, issueInvoice } from "@/server/services/invoices";
import { createCreditNote, submitCreditNote } from "@/server/services/credit-notes";

/**
 * R6-B5 (audit PR #6 A-12): CHECK `credit_notes_reason_min5` / `credit_notes_cancel_reason_min5` (C-04) dibuat NOT VALID — baris lama yang melanggar
 * tetap ada. Mengubah baris itu melanggar CHECK; galatnya kini dipetakan ke 422 per kolom (`reason` / `cancelReason`), bukan 500.
 * Baris lama dibuat dengan melepas CHECK sementara (hanya di DB test), lalu CHECK dipasang lagi NOT VALID — persis keadaan data lama di produksi.
 */
let fx: Fixtures;
const sql = (q: string) => prisma.$executeRawUnsafe(q);
const asApi = async (p: Promise<unknown>) => {
  const e = await p.then(() => null, (x: unknown) => x);
  expect(e, "harus ditolak").not.toBeNull();
  const res = errorResponse(e);
  return { status: res.status, body: (await res.json()) as { error: { code: string; message: string; fieldErrors?: Record<string, string> } } };
};
/** Jalankan `body` dengan CHECK alasan dilepas, lalu pasang lagi NOT VALID (baris yang melanggar tetap ada). */
async function withoutReasonChecks(body: () => Promise<unknown>) {
  await sql(`ALTER TABLE credit_notes DROP CONSTRAINT credit_notes_reason_min5, DROP CONSTRAINT credit_notes_cancel_reason_min5`);
  try { await body(); } finally {
    await sql(`ALTER TABLE credit_notes ADD CONSTRAINT credit_notes_reason_min5 CHECK ("refundPaymentId" IS NOT NULL OR length(btrim("reason")) >= 5) NOT VALID`);
    await sql(`ALTER TABLE credit_notes ADD CONSTRAINT credit_notes_cancel_reason_min5 CHECK ("refundPaymentId" IS NOT NULL OR "cancelReason" IS NULL OR length(btrim("cancelReason")) >= 5) NOT VALID`);
  }
}

beforeEach(async () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date("2027-01-12T05:00:00.000Z"));
  await resetDb();
  fx = await seedFixtures({ finance: true, openingDate: "2026-01-01" });
  await prisma.companySettings.update({ where: { id: 1 }, data: { accrualStartDate: new Date("2027-01-01T00:00:00.000Z") } });
});
afterEach(async () => {
  vi.useRealTimers();
  // Pulihkan keadaan DB test: hapus baris lama yang melanggar lalu VALIDATE (keadaan normal setelah migrasi C-04 pada data bersih) —
  // test lain (p2-c02-c04-db-guards) memeriksa constraint tervalidasi.
  await resetDb();
  await sql(`ALTER TABLE credit_notes VALIDATE CONSTRAINT credit_notes_reason_min5`);
  await sql(`ALTER TABLE credit_notes VALIDATE CONSTRAINT credit_notes_cancel_reason_min5`);
});
afterAll(async () => { await prisma.$disconnect(); });

describe("R6-B5 CHECK alasan nota kredit → 422 per kolom", () => {
  it("draft lama beralasan < 5 karakter → ajukan: 422 VALIDATION fieldErrors.reason (bukan 500)", async () => {
    const base = demiChefInput(fx, { invoiceDate: "2027-01-05" });
    const inv = await issueInvoice(fx.finance, (await createDraft(fx.finance, { ...base, lines: [{ ...base.lines[0]!, programStart: "2027-01-20", programEnd: "2027-02-18" }] })).id);
    const d = await createCreditNote(fx.staff, { invoiceId: inv.id, creditNoteDate: "2027-01-12", amount: 100_000, reason: "Potongan harga uji B5", requestKey: randomUUID() });
    await withoutReasonChecks(() => sql(`UPDATE credit_notes SET reason = 'ok' WHERE id = '${d.id}'`));
    const r = await asApi(submitCreditNote(fx.staff, d.id));
    expect(r.status).toBe(422);
    expect(r.body.error.code).toBe("VALIDATION");
    expect(r.body.error.fieldErrors?.reason).toMatch(/minimal 5 karakter/);
  });

  it("baris dengan alasan pembatalan < 5 karakter yang diubah → 422 fieldErrors.cancelReason", async () => {
    const base = demiChefInput(fx, { invoiceDate: "2027-01-05" });
    const inv = await issueInvoice(fx.finance, (await createDraft(fx.finance, { ...base, lines: [{ ...base.lines[0]!, programStart: "2027-01-20", programEnd: "2027-02-18" }] })).id);
    const d = await createCreditNote(fx.staff, { invoiceId: inv.id, creditNoteDate: "2027-01-12", amount: 100_000, reason: "Potongan harga uji B5", requestKey: randomUUID() });
    // pesan Postgres asli untuk pelanggaran CHECK cancelReason (UPDATE langsung; trigger nota kredit tidak menyentuh kolom ini pada draft)
    const r = await asApi(sql(`UPDATE credit_notes SET "cancelReason" = 'x' WHERE id = '${d.id}'`));
    expect(r.status).toBe(422);
    expect(r.body.error.fieldErrors?.cancelReason).toMatch(/minimal 5 karakter/);
  });
});
