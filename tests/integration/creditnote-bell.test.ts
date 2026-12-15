import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { prisma } from "@/server/db";
import { demiChefInput, resetDb, seedFixtures, type Fixtures } from "../helpers/db";
import { createDraft, issueInvoice } from "@/server/services/invoices";
import { createCreditNote, issueCreditNote, returnCreditNote, submitCreditNote } from "@/server/services/credit-notes";
import { getNotifications } from "@/server/services/notifications";
import type { Actor } from "@/server/actor";

/**
 * P0-5 (audit B-12): lonceng `creditnote-submitted` — pola sama dengan `bill-pending`: hanya pemegang `creditnote:approve`, nota kredit yang
 * diajukan pengguna itu sendiri IKUT dihitung (keputusan #87; awalnya tidak, pola bill-pending), label "nota kredit menunggu persetujuan", href /credit-notes?status=SUBMITTED, tone amber.
 */
let fx: Fixtures;
let tick = 0;
const setDay = (day: string) => vi.setSystemTime(new Date(Date.parse(`${day}T05:00:00.000Z`) + (tick++) * 1000));
const bell = async (a: Actor) => (await getNotifications(a)).find((n) => n.id === "creditnote-submitted") ?? null;

beforeEach(async () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  setDay("2027-01-05");
  await resetDb();
  fx = await seedFixtures({ finance: true, openingDate: "2026-01-01" });
  await prisma.companySettings.update({ where: { id: 1 }, data: { accrualStartDate: new Date("2027-01-01T00:00:00.000Z") } });
});
afterEach(() => { vi.useRealTimers(); });
afterAll(async () => { await prisma.$disconnect(); });

describe("lonceng nota kredit menunggu persetujuan", () => {
  it("staf mengajukan → lonceng FM +1, staf tidak; FM juga melihat ajuannya sendiri (#87); terbit/dikembalikan → turun", async () => {
    const base = demiChefInput(fx, { invoiceDate: "2027-01-05" });
    const inv = await issueInvoice(fx.finance, (await createDraft(fx.finance, { ...base, lines: [{ ...base.lines[0]!, programStart: "2027-01-20", programEnd: "2027-02-18" }] })).id);
    const draft = (a: Actor, amount: number) => createCreditNote(a, { invoiceId: inv.id, creditNoteDate: "2027-01-12", amount, reason: "Potongan harga 1 peserta tidak hadir" });
    setDay("2027-01-12");
    expect(await bell(fx.finance)).toBeNull();
    const s1 = await submitCreditNote(fx.staff, (await draft(fx.staff, 100_000)).id);
    expect(await bell(fx.finance)).toEqual({ id: "creditnote-submitted", label: "nota kredit menunggu persetujuan", count: 1, href: "/credit-notes?status=SUBMITTED", tone: "amber" });
    expect(await bell(fx.admin)).toMatchObject({ count: 1 });
    expect(await bell(fx.staff)).toBeNull();
    const s2 = await submitCreditNote(fx.staff, (await draft(fx.staff, 50_000)).id);
    expect(await bell(fx.finance)).toMatchObject({ count: 2 });
    // Keputusan #87: FM yang mengajukan nota kreditnya sendiri JUGA melihatnya di lonceng (nota kredit tidak mensyaratkan maker ≠ checker)
    const own = await submitCreditNote(fx.finance, (await draft(fx.finance, 10_000)).id);
    expect(await bell(fx.finance)).toMatchObject({ count: 3 });
    expect(await bell(fx.admin)).toMatchObject({ count: 3 });
    // terbit → turun; dikembalikan → turun
    await issueCreditNote(fx.finance, s1.id);
    expect(await bell(fx.finance)).toMatchObject({ count: 2 });
    await returnCreditNote(fx.finance, s2.id, { reason: "Lengkapi alasan potongan" });
    expect(await bell(fx.finance)).toMatchObject({ count: 1 });
    await issueCreditNote(fx.finance, own.id);
    expect(await bell(fx.finance)).toBeNull();
    expect(await bell(fx.admin)).toBeNull();
  });
});
