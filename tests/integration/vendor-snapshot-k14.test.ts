import { randomUUID } from "node:crypto";
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { prisma } from "@/server/db";
import { resetDb, seedFixtures, type Fixtures } from "../helpers/db";
import type { Actor } from "@/server/actor";
import { AppError } from "@/server/errors";
import { errorResponse } from "@/server/http";
import {
  approveVendorBill, cancelVendorBill, createVendor, createVendorBill, getVendorBill, listVendorBills, listVendors, rejectVendorBill, updateVendor,
} from "@/server/services/vendor-bills";
import { loadAccrualGl, runAccrualStatement } from "@/server/services/accrual-ledger";

/**
 * K-14 (keputusan #81, temuan B-15): nama & NPWP pemasok DISALIN ke tagihan saat disetujui (trigger), sehingga tagihan disetujui & laporan utang usaha
 * tidak berubah bila data pemasok diedit; nama/NPWP pemasok bertagihan disetujui hanya dapat diubah Finance Manager/Administrator.
 */
const S = "2027-01-01";
let fx: Fixtures;
let tick = 0;
const c = (code: string) => fx.coa[code]!;
const setDay = (day: string) => vi.setSystemTime(new Date(Date.parse(`${day}T05:00:00.000Z`) + (tick++) * 1000));
const err = async (p: Promise<unknown>) => (await p.then(() => null, (e: unknown) => e)) as AppError | null;
let fileN = 0;
const proof = async (a: Actor) => (await prisma.storedFile.create({
  data: { kind: "EXPENSE_PROOF", originalName: `bukti-${++fileN}.pdf`, mimeType: "application/pdf", size: 3, sha256: randomUUID(), data: Buffer.from("pdf"), uploadedById: a.userId },
})).id;
const bill = async (actor: Actor, vendorId: string, no: string, amount = 2_000_000) =>
  createVendorBill(actor, { vendorId, billNumber: no, billDate: "2027-01-10", description: "Honor asesor", vatAmount: 0, lines: [{ accountId: c("5-1100"), amount }], proofFileId: await proof(actor) });
const vendorBody = (o: Record<string, unknown> = {}) => ({ name: "CV Mitra Lama", npwp: "01.234.567.8-901.000", phone: "081234567890", ...o });
const row = (id: string) => prisma.vendorBill.findUniqueOrThrow({ where: { id }, select: { vendorNameSnapshot: true, vendorNpwpSnapshot: true, approvedAt: true } });

beforeEach(async () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  setDay("2027-01-12");
  await resetDb();
  fx = await seedFixtures({ finance: true, openingDate: "2027-01-01" });
  await prisma.companySettings.update({ where: { id: 1 }, data: { accrualStartDate: new Date(`${S}T00:00:00.000Z`) } });
});
afterEach(() => { vi.useRealTimers(); });
afterAll(async () => { await prisma.$disconnect(); });

describe("K-14 salinan nama/NPWP pemasok di tagihan", () => {
  it("diisi saat disetujui (Staf → FM, FM langsung berlaku); PENDING/ditolak tetap kosong; batal setelah disetujui mempertahankan salinan", async () => {
    const v = await createVendor(fx.finance, vendorBody());
    const pending = await bill(fx.staff, v.id, "TG-1");
    expect(await row(pending.id)).toMatchObject({ vendorNameSnapshot: null, vendorNpwpSnapshot: null, approvedAt: null });
    await approveVendorBill(fx.finance, pending.id);
    expect(await row(pending.id)).toMatchObject({ vendorNameSnapshot: "CV Mitra Lama", vendorNpwpSnapshot: "01.234.567.8-901.000" });
    const direct = await bill(fx.finance, v.id, "TG-2"); // FM: langsung berlaku
    expect((await row(direct.id)).vendorNameSnapshot).toBe("CV Mitra Lama");
    const rejected = await bill(fx.staff, v.id, "TG-3");
    await rejectVendorBill(fx.finance, rejected.id, { reason: "Nomor tagihan salah" });
    expect((await row(rejected.id)).vendorNameSnapshot).toBeNull();
    await cancelVendorBill(fx.finance, direct.id, { reason: "Tagihan dobel dari pemasok" });
    expect((await row(direct.id)).vendorNameSnapshot).toBe("CV Mitra Lama");
    const audit = await prisma.auditLog.findFirstOrThrow({ where: { action: "vendorbill.approve", entityId: pending.id } });
    expect(audit.after).toMatchObject({ vendorName: "CV Mitra Lama", vendorNpwp: "01.234.567.8-901.000" });
  });

  it("FM mengganti nama/NPWP: tagihan disetujui, pencarian nama lama, dan laporan utang usaha tetap memakai salinan; tagihan PENDING memakai nama baru", async () => {
    const v = await createVendor(fx.finance, vendorBody());
    const approved = await bill(fx.staff, v.id, "TG-1");
    await approveVendorBill(fx.finance, approved.id);
    const pending = await bill(fx.staff, v.id, "TG-2");
    await updateVendor(fx.finance, v.id, vendorBody({ name: "PT Mitra Baru", npwp: "09.876.543.2-109.000" }));
    expect(await getVendorBill(fx.finance, approved.id)).toMatchObject({ vendorName: "CV Mitra Lama", vendorNpwp: "01.234.567.8-901.000" });
    expect(await getVendorBill(fx.finance, pending.id)).toMatchObject({ vendorName: "PT Mitra Baru", vendorNpwp: "09.876.543.2-109.000" });
    expect((await listVendorBills(fx.finance, { q: "Mitra Lama" })).items.map((b) => b.id)).toEqual([approved.id]);
    const gl = await loadAccrualGl("2027-01-31");
    expect(gl.bills.get(approved.id)?.vendorName).toBe("CV Mitra Lama");
    const payables = await runAccrualStatement(fx.finance, "payables", { from: S, to: "2027-01-31", compare: "none" });
    expect(JSON.stringify(payables.rows)).toContain("CV Mitra Lama");
    await approveVendorBill(fx.finance, pending.id); // disetujui SETELAH perubahan → salinan nama baru
    expect((await row(pending.id)).vendorNameSnapshot).toBe("PT Mitra Baru");
  });
});

describe("K-14 hak mengubah nama/NPWP pemasok", () => {
  it("Staf: kontak boleh; nama atau NPWP saja ditolak bila ada tagihan disetujui (termasuk yang kemudian dibatalkan); pemasok tanpa tagihan disetujui boleh", async () => {
    const v = await createVendor(fx.staff, vendorBody());
    const pending = await bill(fx.staff, v.id, "TG-1");
    expect(await err(updateVendor(fx.staff, v.id, vendorBody({ name: "CV Mitra Lama Jaya" })))).toBeNull(); // belum ada yang disetujui
    await approveVendorBill(fx.finance, pending.id);
    expect(await err(updateVendor(fx.staff, v.id, vendorBody({ name: "CV Mitra Lama Jaya", phone: "081234567891" })))).toBeNull(); // kontak saja
    const byName = await err(updateVendor(fx.staff, v.id, vendorBody({ name: "CV Lain" })));
    expect([byName?.code, byName?.message]).toEqual(["FORBIDDEN", "Nama/NPWP pemasok ini hanya dapat diubah Finance Manager/Administrator karena sudah memiliki 1 tagihan disetujui; kontak, alamat, dan catatan tetap dapat Anda ubah."]);
    expect((await err(updateVendor(fx.staff, v.id, vendorBody({ name: "CV Mitra Lama Jaya", npwp: "01.234.567.8-901.001" }))))?.code).toBe("FORBIDDEN");
    await cancelVendorBill(fx.finance, pending.id, { reason: "Tagihan salah kirim" });
    expect((await err(updateVendor(fx.staff, v.id, vendorBody({ name: "CV Lain" }))))?.code).toBe("FORBIDDEN");
    expect(await err(updateVendor(fx.finance, v.id, vendorBody({ name: "CV Lain" })))).toBeNull();
    expect(await err(updateVendor(fx.admin, v.id, vendorBody({ name: "CV Lain Lagi" })))).toBeNull();
    const list = await listVendors(fx.staff, { q: "CV Lain" });
    expect(list.items[0]).toMatchObject({ hasApprovedBills: true });
  });
});

describe("K-14 pagar database", () => {
  it("salinan tidak dapat diubah, tidak boleh diisi sebelum disetujui, dan salinan palsu saat persetujuan ditimpa", async () => {
    const v = await createVendor(fx.finance, vendorBody());
    const a = await bill(fx.finance, v.id, "TG-1");
    const p = await bill(fx.staff, v.id, "TG-2");
    const sql = async (q: string) => { const e = await prisma.$executeRawUnsafe(q).then(() => null, (x: unknown) => x); expect(e, q).not.toBeNull(); return errorResponse(e); };
    const r1 = await sql(`UPDATE vendor_bills SET status = 'CANCELLED', "cancelledAt" = now(), "cancelledById" = '${fx.finance.userId}', "cancelDate" = '2027-01-12', "cancelReason" = 'uji salinan', "vendorNameSnapshot" = 'Palsu' WHERE id = '${a.id}'`);
    expect([r1.status, ((await r1.json()) as { error: { message: string } }).error.message]).toEqual([409, "Tagihan pemasok: salinan nama/NPWP pemasok tidak dapat diubah"]);
    const r2 = await sql(`UPDATE vendor_bills SET "vendorNameSnapshot" = 'Palsu' WHERE id = '${p.id}'`);
    expect(r2.status).toBe(409);
    await prisma.$executeRawUnsafe(`UPDATE vendor_bills SET status = 'APPROVED', "approvedById" = '${fx.finance.userId}', "approvedAt" = now(), "vendorNameSnapshot" = 'Palsu' WHERE id = '${p.id}'`);
    expect((await row(p.id)).vendorNameSnapshot).toBe("CV Mitra Lama");
    const nulls = await prisma.$queryRawUnsafe<{ n: bigint }[]>(`SELECT count(*) AS n FROM vendor_bills WHERE ("approvedAt" IS NULL) <> ("vendorNameSnapshot" IS NULL)`);
    expect(Number(nulls[0]!.n)).toBe(0);
  });
});
