import { randomUUID } from "node:crypto";
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { prisma } from "@/server/db";
import { demiChefInput, resetDb, seedFixtures, type Fixtures } from "../helpers/db";
import type { Actor } from "@/server/actor";
import type { AppError } from "@/server/errors";
import { createDraft, issueInvoice } from "@/server/services/invoices";
import { createCreditNote, deleteCreditNote } from "@/server/services/credit-notes";
import { cancelPendingEntry, createEntry, getEntryByRequestKey } from "@/server/services/cash-entries";
import { createVendor, createVendorBill, payVendorBill } from "@/server/services/vendor-bills";

/**
 * R6-A4 (A-05): jejak ID permintaan (`request_tombstones`) disaring menurut cakupan. Jejak draft nota kredit yang dihapus (scope CREDIT_NOTE)
 * TIDAK membuat entri kas / bayar tagihan dengan ID yang sama ditolak sebagai "pengajuan sudah dibatalkan" (REQUEST_CANCELLED) — ID itu sudah
 * dipakai dokumen lain → REQUEST_KEY_MISMATCH (kunci primer jejak tunggal per ID, sehingga ID yang sama tidak dapat dipakai ulang lintas dokumen).
 * Sebaliknya juga: jejak entri kas yang dibatalkan tidak membuat nota kredit ditolak sebagai "draft sudah dihapus".
 */
let fx: Fixtures;
const setDay = (day: string) => vi.setSystemTime(new Date(`${day}T05:00:00.000Z`));
const err = async (p: Promise<unknown>) => (await p.then(() => null, (e: unknown) => e)) as AppError | null;
let fileN = 0;
const proof = async (a: Actor) => (await prisma.storedFile.create({
  data: { kind: "EXPENSE_PROOF", originalName: `bukti-${++fileN}.pdf`, mimeType: "application/pdf", size: 3, sha256: randomUUID(), data: Buffer.from("pdf"), uploadedById: a.userId },
})).id;
let inv = "";
beforeEach(async () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  setDay("2027-01-05");
  await resetDb();
  fx = await seedFixtures({ finance: true, openingDate: "2026-01-01" });
  await prisma.companySettings.update({ where: { id: 1 }, data: { accrualStartDate: new Date("2027-01-01T00:00:00.000Z") } });
  const base = demiChefInput(fx, { invoiceDate: "2027-01-05" });
  inv = (await issueInvoice(fx.finance, (await createDraft(fx.finance, { ...base, lines: [{ ...base.lines[0]!, programStart: "2027-01-20", programEnd: "2027-02-18" }] })).id)).id;
  setDay("2027-01-12");
});
afterEach(() => { vi.useRealTimers(); });
afterAll(async () => { await prisma.$disconnect(); });

/** ID permintaan yang sudah menjadi jejak draft nota kredit yang dihapus (scope CREDIT_NOTE), milik `fx.staff`. */
async function creditNoteTombstone() {
  const key = randomUUID();
  const d = await createCreditNote(fx.staff, { invoiceId: inv, creditNoteDate: "2027-01-12", amount: 100_000, reason: "Potongan harga uji cakupan", requestKey: key });
  await deleteCreditNote(fx.staff, d.id);
  expect(await prisma.requestTombstone.findUnique({ where: { requestKey: key } })).toMatchObject({ scope: "CREDIT_NOTE", actorId: fx.staff.userId });
  return key;
}

describe("R6-A4 jejak ID permintaan disaring menurut cakupan", () => {
  it("entri kas dengan ID jejak nota kredit → bukan REQUEST_CANCELLED (MISMATCH: ID milik dokumen lain), tanpa entri tercatat", async () => {
    const key = await creditNoteTombstone();
    const e = await err(createEntry(fx.staff, { requestKey: key, entryDate: "2027-01-12", cashAccountId: fx.bankAcctId, counterAccountId: fx.coa["6-1300"]!, direction: "OUT", amount: 50_000, description: "Uji cakupan jejak" }, { requireKey: true }));
    expect([e?.code, e?.extra]).toEqual(["CONFLICT", { reason: "REQUEST_KEY_MISMATCH" }]);
    expect(await prisma.cashEntry.count({ where: { requestKey: key } })).toBe(0);
    // pemulihan status ID (halaman dimuat ulang) tidak menyebut jejak nota kredit sebagai "pengajuan kas dibatalkan"
    expect(await getEntryByRequestKey(fx.staff, key)).toBeNull();
    // ID baru tetap dapat dicatat seperti biasa
    expect((await createEntry(fx.staff, { requestKey: randomUUID(), entryDate: "2027-01-12", cashAccountId: fx.bankAcctId, counterAccountId: fx.coa["6-1300"]!, direction: "OUT", amount: 50_000, description: "Uji cakupan jejak" }, { requireKey: true })).id).toBeTruthy();
  });

  it("jejak cakupan lain TANPA hash isi (kolom requestHash boleh kosong) → tetap MISMATCH; sebelum R6-A4 menjadi REQUEST_CANCELLED", async () => {
    const key = randomUUID();
    await prisma.requestTombstone.create({ data: { requestKey: key, scope: "CREDIT_NOTE", actorId: fx.staff.userId, requestHash: null, outcome: "CANCELLED", summary: "Draft nota kredit dihapus (uji)" } });
    const e = await err(createEntry(fx.staff, { requestKey: key, entryDate: "2027-01-12", cashAccountId: fx.bankAcctId, counterAccountId: fx.coa["6-1300"]!, direction: "OUT", amount: 50_000, description: "Uji cakupan jejak" }, { requireKey: true }));
    expect(e?.extra).toEqual({ reason: "REQUEST_KEY_MISMATCH" });
    const key2 = randomUUID();
    await prisma.requestTombstone.create({ data: { requestKey: key2, scope: "CASH_ENTRY", actorId: fx.staff.userId, requestHash: null, outcome: "CANCELLED", summary: "Pengajuan kas dibatalkan (uji)" } });
    expect((await err(createCreditNote(fx.staff, { invoiceId: inv, creditNoteDate: "2027-01-12", amount: 100_000, reason: "Potongan harga uji cakupan", requestKey: key2 })))?.extra).toEqual({ reason: "REQUEST_KEY_MISMATCH" });
  });

  it("bayar tagihan pemasok dengan ID jejak nota kredit → MISMATCH, bukan REQUEST_CANCELLED", async () => {
    const key = await creditNoteTombstone();
    const vendor = (await createVendor(fx.finance, { name: "CV Cakupan Jejak" })).id;
    const bill = await createVendorBill(fx.finance, {
      requestKey: randomUUID(), vendorId: vendor, billNumber: "INV-JEJAK-1", billDate: "2027-01-10", dueDate: "2027-02-09", description: "Honor asesor",
      vatAmount: 0, lines: [{ accountId: fx.coa["5-1100"]!, amount: 500_000 }],
    }, { requireKey: true });
    const e = await err(payVendorBill(fx.staff, bill.id, {
      requestKey: key, entryDate: "2027-01-12", cashAccountId: fx.bankAcctId, counterAccountId: fx.coa["5-1100"]!, amount: 500_000, description: "Bayar honor", reference: "TRF-JEJAK", proofFileId: await proof(fx.staff),
    }, { requireKey: true }));
    expect([e?.code, e?.extra]).toEqual(["CONFLICT", { reason: "REQUEST_KEY_MISMATCH" }]);
    // review R6-A: jejak cakupan lain TANPA hash (hanya saringan cakupan yang membedakan) — sebelum R6-A4 menjadi REQUEST_CANCELLED
    const bare = randomUUID();
    await prisma.requestTombstone.create({ data: { requestKey: bare, scope: "CREDIT_NOTE", actorId: fx.staff.userId, requestHash: null, outcome: "CANCELLED", summary: "Draft nota kredit dihapus (uji)" } });
    const e2 = await err(payVendorBill(fx.staff, bill.id, {
      requestKey: bare, entryDate: "2027-01-12", cashAccountId: fx.bankAcctId, counterAccountId: fx.coa["5-1100"]!, amount: 500_000, description: "Bayar honor", reference: "TRF-JEJAK2", proofFileId: await proof(fx.staff),
    }, { requireKey: true }));
    expect(e2?.extra).toEqual({ reason: "REQUEST_KEY_MISMATCH" });
  });

  it("sebaliknya: nota kredit dengan ID jejak entri kas yang dibatalkan → MISMATCH, bukan 'draft sudah dihapus'", async () => {
    const key = randomUUID();
    const entry = await createEntry(fx.staff, { requestKey: key, entryDate: "2027-01-12", cashAccountId: fx.bankAcctId, counterAccountId: fx.coa["6-1300"]!, direction: "OUT", amount: 50_000, description: "Uji jejak kas" }, { requireKey: true });
    await cancelPendingEntry(fx.staff, entry.id);
    const e = await err(createCreditNote(fx.staff, { invoiceId: inv, creditNoteDate: "2027-01-12", amount: 100_000, reason: "Potongan harga uji cakupan", requestKey: key }));
    expect([e?.code, e?.extra]).toEqual(["CONFLICT", { reason: "REQUEST_KEY_MISMATCH" }]);
  });

  it("regresi: jejak dengan cakupan sendiri tetap REQUEST_CANCELLED (entri kas & nota kredit)", async () => {
    const key = randomUUID();
    const body = { requestKey: key, entryDate: "2027-01-12", cashAccountId: fx.bankAcctId, counterAccountId: fx.coa["6-1300"]!, direction: "OUT" as const, amount: 50_000, description: "Uji jejak kas" };
    await cancelPendingEntry(fx.staff, (await createEntry(fx.staff, body, { requireKey: true })).id);
    expect((await err(createEntry(fx.staff, body, { requireKey: true })))?.extra).toEqual({ reason: "REQUEST_CANCELLED" });
    const cn = await creditNoteTombstone();
    expect((await err(createCreditNote(fx.staff, { invoiceId: inv, creditNoteDate: "2027-01-12", amount: 100_000, reason: "Potongan harga uji cakupan", requestKey: cn })))?.extra).toEqual({ reason: "REQUEST_CANCELLED" });
  });
});
