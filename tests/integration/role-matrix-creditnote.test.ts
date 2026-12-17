import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { prisma } from "@/server/db";
import { demiChefInput, resetDb, seedFixtures, type Fixtures } from "../helpers/db";
import type { Actor } from "@/server/actor";
import { createDraft, issueInvoice } from "@/server/services/invoices";
import {
  cancelCreditNote, createCreditNote, getCreditNote, getInvoiceCreditSummary, issueCreditNote, listCreditNotes, recallCreditNote, returnCreditNote,
  submitCreditNote, updateCreditNote,
} from "@/server/services/credit-notes";
import { loadCreditNoteDocument } from "@/server/pdf/credit-note-document";
import { ROLE_PERMISSIONS, type Permission } from "@/lib/permissions";
import type { AppError } from "@/server/errors";

/**
 * P2 C-15 — MATRIKS PERAN × AKSI NOTA KREDIT (tingkat service), pelengkap role-matrix.test.ts (file lama tidak diubah).
 * "Diizinkan" = TIDAK ditolak FORBIDDEN. Staf: membuat/mengubah/mengajukan nota kredit sendiri (creditnote:submit); menyetujui & menerbitkan,
 * mengembalikan, dan membatalkan = Finance Manager/Administrator (creditnote:approve). Melihat & PDF: bagian dari invoice (invoice:view; PDF terbit
 * invoice:pdf, PDF draft/menunggu invoice:preview_draft).
 */
let fx: Fixtures;
let tick = 0;
const setDay = (day: string) => vi.setSystemTime(new Date(Date.parse(`${day}T05:00:00.000Z`) + (tick++) * 1000));
const err = async (p: Promise<unknown>) => (await p.then(() => null, (e: unknown) => e)) as AppError | null;
let invoiceId = "";
beforeEach(async () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  setDay("2027-01-05");
  await resetDb();
  fx = await seedFixtures({ finance: true, openingDate: "2026-01-01" });
  await prisma.companySettings.update({ where: { id: 1 }, data: { accrualStartDate: new Date("2027-01-01T00:00:00.000Z") } });
  const base = demiChefInput(fx, { invoiceDate: "2027-01-05" });
  invoiceId = (await issueInvoice(fx.finance, (await createDraft(fx.finance, { ...base, lines: [{ ...base.lines[0]!, programStart: "2027-01-20", programEnd: "2027-02-18" }] })).id)).id;
  setDay("2027-01-12");
});
afterEach(() => { vi.useRealTimers(); });
afterAll(async () => { await prisma.$disconnect(); });

const body = (amount = 100_000) => ({ invoiceId, creditNoteDate: "2027-01-12", amount, reason: "Potongan harga uji matriks peran" });
const draftBy = (a: Actor) => createCreditNote(a, body());
const submittedBy = async (a: Actor) => submitCreditNote(a, (await draftBy(a)).id);
const issued = async () => issueCreditNote(fx.finance, (await submittedBy(fx.staff2)).id);
type Who = "admin" | "finance" | "staff";
const ALL: Who[] = ["admin", "finance", "staff"], FIN: Who[] = ["admin", "finance"];
const CASES: { name: string; run: (a: Actor) => Promise<unknown>; allow: Who[] }[] = [
  { name: "buat draft nota kredit", run: (a) => draftBy(a), allow: ALL },
  { name: "ubah draft sendiri", run: async (a) => updateCreditNote(a, (await draftBy(a)).id, body(120_000)), allow: ALL },
  { name: "ajukan draft sendiri", run: (a) => submittedBy(a), allow: ALL },
  { name: "tarik ajuan sendiri", run: async (a) => recallCreditNote(a, (await submittedBy(a)).id), allow: ALL },
  { name: "setujui & terbitkan ajuan staf lain", run: async (a) => issueCreditNote(a, (await submittedBy(fx.staff2)).id), allow: FIN },
  { name: "kembalikan ajuan staf lain", run: async (a) => returnCreditNote(a, (await submittedBy(fx.staff2)).id, { reason: "Nilai perlu dicek ulang" }), allow: FIN },
  { name: "batalkan nota kredit terbit", run: async (a) => cancelCreditNote(a, (await issued()).id, { reason: "Salah nilai, diterbitkan ulang" }), allow: FIN },
  { name: "lihat daftar & rincian nota kredit", run: async (a) => { await listCreditNotes(a); return getCreditNote(a, (await issued()).id); }, allow: ALL },
  { name: "ringkasan nota kredit per invoice", run: (a) => getInvoiceCreditSummary(a, invoiceId), allow: ALL },
  { name: "PDF nota kredit terbit", run: async (a) => loadCreditNoteDocument(a, (await issued()).id), allow: ALL },
  { name: "PDF draft nota kredit sendiri", run: async (a) => loadCreditNoteDocument(a, (await draftBy(a)).id), allow: ALL },
];

describe("matriks peran × aksi nota kredit", () => {
  for (const c of CASES) {
    it(c.name, async () => {
      for (const who of ["admin", "finance", "staff"] as Who[]) {
        const e = await err(c.run(fx[who]));
        expect(e?.code === "FORBIDDEN" ? "ditolak" : "diizinkan", `${c.name} oleh ${who}: ${e?.message ?? ""}`).toBe(c.allow.includes(who) ? "diizinkan" : "ditolak");
      }
    });
  }
});

describe("penegakan berbasis izin, bukan nama peran", () => {
  const without = async (p: Permission, fn: () => Promise<void>) => {
    const set = ROLE_PERMISSIONS.STAFF as unknown as Set<Permission>;
    const had = set.has(p);
    set.delete(p);
    try { await fn(); } finally { if (had) set.add(p); }
  };
  it("tanpa creditnote:submit staf tidak dapat membuat draft", async () => {
    await without("creditnote:submit", async () => { expect((await err(draftBy(fx.staff)))?.code).toBe("FORBIDDEN"); });
    expect((await err(draftBy(fx.staff)))?.code).not.toBe("FORBIDDEN");
  });
  it("tanpa invoice:preview_draft: PDF draft ditolak, PDF terbit tetap boleh (invoice:pdf)", async () => {
    const d = await draftBy(fx.staff);
    const i = await issued();
    await without("invoice:preview_draft", async () => {
      expect((await err(loadCreditNoteDocument(fx.staff, d.id)))?.code).toBe("FORBIDDEN");
      expect((await err(loadCreditNoteDocument(fx.staff, i.id)))?.code).not.toBe("FORBIDDEN");
    });
  });
});
