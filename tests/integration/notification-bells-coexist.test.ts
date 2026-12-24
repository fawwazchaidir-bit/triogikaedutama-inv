import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { prisma } from "@/server/db";
import { demiChefInput, resetDb, seedFixtures, type Fixtures } from "../helpers/db";
import { createDraft, issueInvoice } from "@/server/services/invoices";
import { createApiClient } from "@/server/services/integration-clients";
import { getNotifications } from "@/server/services/notifications";
import { NOTIFICATION_CATEGORIES, categoriesForRole, categoryById, rolesWithPermission } from "@/lib/notification-catalog";
import { ROLE_PERMISSIONS } from "@/lib/permissions";

/**
 * R7-B2 (INSTRUKSI §3 butir 5): dua lonceng dari dua PR hidup berdampingan di `getNotifications` — "program-ending" (PR #6, keputusan #95, izin `revenue:reschedule`)
 * dan "integration-exceptions" (PR #7, izin `integration:exceptions`). Test lonceng masing-masing ada di `wp11-program-ending-bell.test.ts` (main) dan
 * `ui-dashboard-search.test.ts` (integrasi); test ini memastikan KEDUANYA muncul bersamaan tanpa saling menghapus/mengubah hitungan, serta katalog push konsisten.
 */
let fx: Fixtures;
let tick = 0;
const setDay = (day: string) => vi.setSystemTime(new Date(Date.parse(`${day}T05:00:00.000Z`) + (tick++) * 1000));

beforeEach(async () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  setDay("2027-01-05");
  await resetDb();
  fx = await seedFixtures({ finance: true, openingDate: "2026-01-01" });
  await prisma.companySettings.update({ where: { id: 1 }, data: { accrualStartDate: new Date("2027-01-01T00:00:00.000Z") } });
});
afterEach(() => { vi.useRealTimers(); });
afterAll(async () => { await prisma.$disconnect(); });

const openException = async (n: number) => {
  const { client } = await createApiClient(fx.admin, { name: `Web uji ${n}`, scopes: ["participant-payments:write"] });
  return prisma.integrationEvent.create({
    data: { clientId: client.id, externalId: `midtrans:bell-${n}`, orderId: `00000000-0000-4000-8000-0000000000${String(n).padStart(2, "0")}`, status: "OPEN", reason: "BOOKS_CLOSED", message: "Buku sudah ditutup", requestBody: {} },
  });
};

describe("lonceng program-ending (main) dan integration-exceptions (integrasi) berdampingan", () => {
  it("Finance Manager dan Administrator melihat KEDUANYA dengan isi masing-masing; Staf tidak melihat salah satunya; hitungan tidak saling memengaruhi", async () => {
    const base = demiChefInput(fx, { invoiceDate: "2027-01-05" });
    // program berakhir 31 Jan 2027 (bulan terlama yang belum ditutup buku akrualnya) dengan DPP 2.000.000 ≥ batas Rp500.000
    await issueInvoice(fx.finance, (await createDraft(fx.finance, { ...base, lines: [{ ...base.lines[0]!, quantity: 1, unitPrice: 2_000_000, programStart: "2027-01-10", programEnd: "2027-01-31" }] })).id);
    await openException(1); await openException(2); await openException(3);
    setDay("2027-01-20");

    for (const actor of [fx.finance, fx.admin]) {
      const bells = await getNotifications(actor);
      const ids = bells.map((b) => b.id);
      expect(new Set(ids).size, "id lonceng unik").toBe(ids.length);
      expect(ids).toEqual(expect.arrayContaining(["program-ending", "integration-exceptions"]));
      expect(bells.find((b) => b.id === "program-ending")).toMatchObject({ count: 1, tone: "blue", href: "/invoices?programEndFrom=2027-01-01&programEndTo=2027-01-31", detail: expect.stringContaining("2.000.000") });
      expect(bells.find((b) => b.id === "integration-exceptions")).toMatchObject({ count: 3, tone: "red", href: "/integration-exceptions?status=OPEN" });
    }
    for (const actor of [fx.staff, fx.staff2]) {
      const ids = (await getNotifications(actor)).map((b) => b.id);
      expect(ids).not.toContain("program-ending");
      expect(ids).not.toContain("integration-exceptions");
    }

    // menutup pengecualian tidak menghapus lonceng program; sebaliknya program yang tidak lagi berakhir bulan itu tidak menghapus pengecualian
    await prisma.integrationEvent.updateMany({ where: { status: "OPEN" }, data: { status: "RESOLVED", resolvedAt: new Date(), resolution: "PROCESSED" } });
    const afterResolve = (await getNotifications(fx.finance)).map((b) => b.id);
    expect(afterResolve).toContain("program-ending");
    expect(afterResolve).not.toContain("integration-exceptions");
  });

  it("tanpa pekerjaan di salah satunya, yang lain tetap tampil sendiri", async () => {
    await openException(1);
    expect((await getNotifications(fx.finance)).map((b) => b.id)).toEqual(["integration-exceptions"]);
  });
});

describe("katalog push (notification-catalog) konsisten dengan izin dan lonceng", () => {
  it("id kategori unik; tiap izin kategori dipegang minimal satu peran; kategori integrasi hanya untuk peran ber-izin integration:exceptions (Administrator + Finance Manager)", () => {
    const ids = NOTIFICATION_CATEGORIES.map((c) => c.id);
    expect(new Set(ids).size).toBe(ids.length);
    for (const c of NOTIFICATION_CATEGORIES) expect(rolesWithPermission(c.permission).length, c.id).toBeGreaterThan(0);
    expect(categoryById("integration.exception")).toMatchObject({ permission: "integration:exceptions" });
    expect(rolesWithPermission("integration:exceptions").sort()).toEqual(["ADMIN", "FINANCE"]);
    expect(categoriesForRole("STAFF").map((c) => c.id)).not.toContain("integration.exception");
    for (const role of ["ADMIN", "FINANCE"] as const) expect(categoriesForRole(role).map((c) => c.id), role).toContain("integration.exception");
    // izin lonceng program (revenue:reschedule) dan pengecualian (integration:exceptions) dipegang peran yang sama
    expect(rolesWithPermission("revenue:reschedule").sort()).toEqual(rolesWithPermission("integration:exceptions").sort());
    expect(Object.keys(ROLE_PERMISSIONS).sort()).toEqual(["ADMIN", "FINANCE", "STAFF"]);
  });
});
