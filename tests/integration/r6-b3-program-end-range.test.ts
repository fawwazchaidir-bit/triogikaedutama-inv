import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { prisma } from "@/server/db";
import { resetDb, seedFixtures, type Fixtures } from "../helpers/db";
import { errorResponse } from "@/server/http";
import { listInvoices, listInvoicesForExport } from "@/server/services/invoices";

/**
 * R6-B3 (audit PR #6 A-10): saringan "program berakhir" dibatasi ≤ 92 hari (rentang lebar → 422 VALIDATION, bukan 500/beban kueri besar), dan
 * indeks parsial `revenue_recognition_plans_program_end_idx` (programEnd WHERE recognition = 'PROGRAM') terpasang lewat migrasi aditif.
 */
let fx: Fixtures;
beforeEach(async () => { await resetDb(); fx = await seedFixtures({ finance: true, openingDate: "2026-01-01" }); });
afterAll(async () => { await prisma.$disconnect(); });
const asApi = async (p: Promise<unknown>) => {
  const e = await p.then(() => null, (x: unknown) => x);
  expect(e, "harus ditolak").not.toBeNull();
  const res = errorResponse(e);
  return { status: res.status, body: (await res.json()) as { error: { code: string; fieldErrors?: Record<string, string> } } };
};

describe("R6-B3 rentang saringan program berakhir", () => {
  it("≤ 92 hari diterima (termasuk tepat 92); 93 hari / setahun → 422 VALIDATION fieldErrors.programEndTo — daftar & ekspor", async () => {
    await expect(listInvoices(fx.finance, { programEndFrom: "2027-01-01", programEndTo: "2027-04-03" })).resolves.toBeTruthy(); // 92 hari
    for (const to of ["2027-04-04", "2027-12-31"]) {
      const r = await asApi(listInvoices(fx.finance, { programEndFrom: "2027-01-01", programEndTo: to }));
      expect([r.status, r.body.error.code]).toEqual([422, "VALIDATION"]);
      expect(r.body.error.fieldErrors?.programEndTo).toMatch(/Maksimal 92 hari/);
    }
    expect((await asApi(listInvoicesForExport(fx.finance, { programEndFrom: "2020-01-01", programEndTo: "2030-12-31" }))).status).toBe(422);
  });

  it("tanggal yang tidak ada di kalender (30 Feb, 29 Feb tahun bukan kabisat) → 422 per kolom, bukan 500 — daftar & ekspor", async () => {
    const a = await asApi(listInvoices(fx.finance, { programEndFrom: "2027-02-30", programEndTo: "2027-03-15" }));
    expect([a.status, a.body.error.code, a.body.error.fieldErrors?.programEndFrom]).toEqual([422, "VALIDATION", "Tanggal tidak ada di kalender"]);
    const b = await asApi(listInvoicesForExport(fx.finance, { programEndFrom: "2027-02-01", programEndTo: "2027-02-29" }));
    expect([b.status, b.body.error.fieldErrors?.programEndTo]).toEqual([422, "Tanggal tidak ada di kalender"]);
  });

  it("indeks parsial programEnd untuk baris PROGRAM terpasang", async () => {
    const rows = await prisma.$queryRawUnsafe<{ indexdef: string }[]>(`SELECT indexdef FROM pg_indexes WHERE indexname = 'revenue_recognition_plans_program_end_idx'`);
    expect(rows).toHaveLength(1);
    expect(rows[0]!.indexdef).toMatch(/\("programEnd"\) WHERE \(recognition = 'PROGRAM'::"RevenueRecognition"\)/);
  });
});
