import { randomUUID } from "node:crypto";
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { prisma } from "@/server/db";
import { demiChefInput, resetDb, seedFixtures, type Fixtures } from "../helpers/db";
import { createDraft, issueInvoice } from "@/server/services/invoices";
import { createCreditNote, deleteCreditNote } from "@/server/services/credit-notes";
import { cancelPendingEntry, createEntry } from "@/server/services/cash-entries";
import { readFileSync } from "node:fs";
import type { AppError } from "@/server/errors";

/**
 * P2 C-03 (keputusan #93): idempotensi nota kredit — `requestKey` wajib lewat API; ID sama + isi sama → draft yang sama; isi beda / pengguna lain /
 * dua invoice serentak → 409 REQUEST_KEY_MISMATCH; draft dihapus → jejak (request_tombstones scope CREDIT_NOTE) → kirim ulang 409 REQUEST_CANCELLED.
 */
let fx: Fixtures;
const setDay = (day: string) => vi.setSystemTime(new Date(`${day}T05:00:00.000Z`));
const err = async (p: Promise<unknown>) => (await p.then(() => null, (e: unknown) => e)) as AppError | null;
const sqlErr = async (q: string) => ((await prisma.$executeRawUnsafe(q).then(() => null, (e: Error) => e)) as Error | null)?.message ?? "";
let inv1 = "", inv2 = "";
const invoice = async () => {
  const base = demiChefInput(fx, { invoiceDate: "2027-01-05" });
  return (await issueInvoice(fx.finance, (await createDraft(fx.finance, { ...base, lines: [{ ...base.lines[0]!, programStart: "2027-01-20", programEnd: "2027-02-18" }] })).id)).id;
};
beforeEach(async () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  setDay("2027-01-05");
  await resetDb();
  fx = await seedFixtures({ finance: true, openingDate: "2026-01-01" });
  await prisma.companySettings.update({ where: { id: 1 }, data: { accrualStartDate: new Date("2027-01-01T00:00:00.000Z") } });
  inv1 = await invoice(); inv2 = await invoice();
  setDay("2027-01-12");
});
afterEach(() => { vi.useRealTimers(); });
afterAll(async () => { await prisma.$disconnect(); });
const body = (invoiceId: string, requestKey?: string, amount = 100_000) => ({ invoiceId, creditNoteDate: "2027-01-12", amount, reason: "Potongan harga uji idempotensi", ...(requestKey ? { requestKey } : {}) });

describe("C-03 idempotensi nota kredit", () => {
  it("route POST /api/credit-notes mewajibkan requestKey (sumber kode route)", async () => {
    const src = readFileSync(`${process.cwd()}/src/app/api/credit-notes/route.ts`, "utf8");
    expect(src).toMatch(/requestKey: "Wajib"/);
  });

  it("ID sama + isi sama → draft yang sama; isi berbeda / pengguna lain → REQUEST_KEY_MISMATCH", async () => {
    const key = randomUUID();
    const a = await createCreditNote(fx.staff, body(inv1, key));
    const b = await createCreditNote(fx.staff, body(inv1, key));
    expect(b).toMatchObject({ id: a.id, replayed: true });
    expect((await err(createCreditNote(fx.staff, body(inv1, key, 200_000))))?.extra).toMatchObject({ reason: "REQUEST_KEY_MISMATCH" });
    expect((await err(createCreditNote(fx.finance, body(inv1, key))))?.extra).toMatchObject({ reason: "REQUEST_KEY_MISMATCH" });
    expect(await prisma.creditNote.count()).toBe(1);
  });

  it("ID sama serentak untuk dua invoice berbeda → tepat satu draft, yang lain REQUEST_KEY_MISMATCH (bukan galat unik generik)", async () => {
    const key = randomUUID();
    const res = await Promise.allSettled([createCreditNote(fx.staff, body(inv1, key)), createCreditNote(fx.staff, body(inv2, key))]);
    expect(res.filter((r) => r.status === "fulfilled")).toHaveLength(1);
    const rej = res.find((r) => r.status === "rejected") as PromiseRejectedResult;
    expect((rej.reason as AppError).extra).toMatchObject({ reason: "REQUEST_KEY_MISMATCH" });
    expect(await prisma.creditNote.count()).toBe(1);
  });

  it("draft dihapus → kirim ulang ID yang sama: REQUEST_CANCELLED tanpa draft baru; isi beda → MISMATCH; SQL langsung ditolak trigger", async () => {
    const key = randomUUID();
    const d = await createCreditNote(fx.staff, body(inv1, key));
    await deleteCreditNote(fx.staff, d.id);
    expect(await prisma.requestTombstone.findUnique({ where: { requestKey: key } })).toMatchObject({ scope: "CREDIT_NOTE", outcome: "CANCELLED", actorId: fx.staff.userId });
    const again = await err(createCreditNote(fx.staff, body(inv1, key)));
    expect([again?.code, again?.extra]).toEqual(["CONFLICT", { reason: "REQUEST_CANCELLED" }]);
    expect((await err(createCreditNote(fx.staff, body(inv1, key, 999))))?.extra).toMatchObject({ reason: "REQUEST_KEY_MISMATCH" });
    expect(await prisma.creditNote.count()).toBe(0);
    expect(await sqlErr(`INSERT INTO credit_notes (id, "invoiceId", "creditNoteDate", amount, "vatAmount", reason, status, "createdById", "updatedAt", "requestKey")
      VALUES (gen_random_uuid(), '${inv1}', '2027-01-12', 1000, 0, 'langsung lewat SQL', 'DRAFT', '${fx.staff.userId}', now(), '${key}')`)).toMatch(/23505|sudah dipakai untuk pengajuan yang dibatalkan/); // trigger (unique_violation)
  });

  it("review P2: draft staf dihapus FM → kirim ulang oleh staf = REQUEST_CANCELLED (jejak milik pembuat); alasan emoji dihitung per karakter", async () => {
    const key = randomUUID();
    const d = await createCreditNote(fx.staff, body(inv1, key));
    await deleteCreditNote(fx.finance, d.id);
    expect((await prisma.requestTombstone.findUniqueOrThrow({ where: { requestKey: key } })).actorId).toBe(fx.staff.userId);
    expect((await err(createCreditNote(fx.staff, body(inv1, key))))?.extra).toMatchObject({ reason: "REQUEST_CANCELLED" });
    const emoji = await err(createCreditNote(fx.staff, { ...body(inv1, randomUUID()), reason: "👍👍👍" }));
    expect([emoji?.code, emoji?.fieldErrors?.reason]).toEqual(["VALIDATION", "Alasan nota kredit wajib diisi (minimal 5 karakter)"]);
    expect((await createCreditNote(fx.staff, { ...body(inv1, randomUUID()), reason: "👍👍👍👍👍" })).reason).toBe("👍👍👍👍👍");
  });

  it("regresi: jejak entri kas (scope CASH_ENTRY) tetap berlaku", async () => {
    const key = randomUUID();
    const e = await createEntry(fx.staff, { requestKey: key, entryDate: "2027-01-12", cashAccountId: fx.bankAcctId, counterAccountId: fx.coa["6-1300"]!, direction: "OUT", amount: 50_000, description: "Uji jejak kas" }, { requireKey: true });
    await cancelPendingEntry(fx.staff, e.id);
    expect(await prisma.requestTombstone.findUnique({ where: { requestKey: key } })).toMatchObject({ scope: "CASH_ENTRY" });
  });
});
