import { afterAll, beforeEach, describe, expect, it } from "vitest";

import { prisma } from "@/server/db";
import { resetDb, seedFixtures, demiChefInput, type Fixtures } from "../helpers/db";
import { createProduct, updateProduct } from "@/server/services/products";
import { createDraft } from "@/server/services/invoices";
import type { Actor } from "@/server/actor";
import type { AppError } from "@/server/errors";
import { EL_CODE_LOCKED_MESSAGE, EL_RESERVED_MESSAGE, isElProductCode, normalizeElCode } from "@/lib/integration/el-product";
import { RESERVED_CODE_MESSAGE } from "@/lib/integration/web-product";

/**
 * LMS-F3 (#131, #133; kontrak LMS→FMS v2 F-3): produk e-learning `EL-[program]-[level]` dibuat Finance (bukan integrasi) dan awalan `EL-` dicadangkan:
 *   • membuat / mengganti kode menjadi `EL-…` / mengubah produk `EL-` → hanya Administrator & Finance Manager (`integration:exceptions`); Staf ditolak 403;
 *   • kode `EL-` yang sudah dipakai baris invoice tidak dapat diganti siapa pun (422); yang belum dipakai boleh diganti Administrator/Finance Manager;
 *   • aturan `WEB-` (R7-C7(b)) tidak berubah.
 */
let fx: Fixtures;
const err = async (p: Promise<unknown>) => (await p.then(() => null, (e: unknown) => e)) as AppError;
async function ok<T>(p: Promise<T>): Promise<T> {
  const r = await p.then((v) => ({ v, e: null as unknown }), (e: unknown) => ({ v: null as T | null, e }));
  expect(r.e === null ? null : `${(r.e as Error).message}`, "panggilan ini seharusnya berhasil").toBeNull();
  return r.v as T;
}
const body = (code: string, over: Record<string, unknown> = {}) => ({
  code, name: "E-Learning Professional Trainer ToT Level 4", category: "E-Learning", descriptionTemplate: "{name}", unit: "Akses", defaultPrice: 299_000, taxConfigId: null, isActive: true, ...over,
});
const audits = (action: string) => prisma.auditLog.findMany({ where: { action, entityType: "Product" } });

beforeEach(async () => {
  await resetDb();
  fx = await seedFixtures({ finance: true });
});
afterAll(async () => { await prisma.$disconnect(); });

describe("LMS-F3: fungsi murni awalan EL-", () => {
  it("mengenali awalan tanpa membedakan huruf/spasi tepi; menormalkan kode LMS", () => {
    for (const c of ["EL-PTOT-L4", "el-ptot-l4", " El-X ", "EL-"]) expect(isElProductCode(c), c).toBe(true);
    for (const c of ["EL", "ELX-1", "XEL-1", "E-L-1", "DEMI-CHEF", "WEB-17"]) expect(isElProductCode(c), c).toBe(false);
    expect(normalizeElCode(" el-ptot-l4 ")).toBe("EL-PTOT-L4");
  });
});

describe("LMS-F3: hanya Administrator/Finance Manager yang membuat produk EL-", () => {
  it("Finance Manager dan Administrator membuat EL-…; tersimpan huruf besar dan diaudit", async () => {
    const a = await ok(createProduct(fx.finance, body("el-ptot-l4")));
    const b = await ok(createProduct(fx.admin, body("EL-DEMICHEF-L3")));
    expect([a.code, b.code]).toEqual(["EL-PTOT-L4", "EL-DEMICHEF-L3"]);
    expect(a.systemManaged).toBe(false); // bukan buatan integrasi
    expect(await audits("product.create")).toHaveLength(2);
  });

  it("Staf ditolak 403 (pesan pencadangan), tidak ada baris maupun audit", async () => {
    const before = await prisma.product.count();
    for (const code of ["EL-PTOT-L4", "el-x", " EL-Y "]) {
      const e = await err(createProduct(fx.staff, body(code)));
      expect(e, code).toMatchObject({ status: 403, code: "FORBIDDEN", message: EL_RESERVED_MESSAGE });
    }
    expect(await prisma.product.count()).toBe(before);
    expect(await audits("product.create")).toHaveLength(0);
  });

  it("jawaban Staf sama ada atau tidaknya produk EL- itu (tidak membocorkan keberadaan)", async () => {
    const first = await err(createProduct(fx.staff, body("EL-PTOT-L4")));
    await ok(createProduct(fx.finance, body("EL-PTOT-L4")));
    const second = await err(createProduct(fx.staff, body("EL-PTOT-L4")));
    expect(second).toMatchObject({ status: first.status, message: first.message });
  });

  it("kode mirip yang bukan awalan EL- tetap boleh dibuat Staf (ELEARN-1, XEL-1)", async () => {
    for (const code of ["ELEARN-1", "XEL-1"]) expect((await ok(createProduct(fx.staff, body(code)))).code).toBe(code);
  });
});

describe("LMS-F3: mengubah produk EL-", () => {
  it("Staf tidak dapat mengubah atribut apa pun produk EL- (harga, nama, arsip) dan tidak dapat mengganti kode lain menjadi EL-", async () => {
    const el = await ok(createProduct(fx.finance, body("EL-PTOT-L4")));
    const snap = await prisma.product.findUniqueOrThrow({ where: { id: el.id } });
    for (const over of [{ defaultPrice: 1 }, { name: "Diganti staf" }, { isActive: false }]) {
      expect(await err(updateProduct(fx.staff, el.id, body("EL-PTOT-L4", over)))).toMatchObject({ status: 403, message: EL_RESERVED_MESSAGE });
    }
    expect(await err(updateProduct(fx.staff, el.id, body("BIASA-1")))).toMatchObject({ status: 403 });
    const plain = await ok(createProduct(fx.staff, body("BIASA-2")));
    expect(await err(updateProduct(fx.staff, plain.id, body("EL-BARU-1")))).toMatchObject({ status: 403 });
    expect(await prisma.product.findUniqueOrThrow({ where: { id: el.id } })).toEqual(snap);
    expect(await prisma.product.findUnique({ where: { code: "EL-BARU-1" } })).toBeNull();
  });

  it("Finance Manager mengubah harga/nama/arsip produk EL- dan mengganti kode EL- yang BELUM dipakai invoice", async () => {
    const el = await ok(createProduct(fx.finance, body("EL-PTOT-L4")));
    expect((await ok(updateProduct(fx.finance, el.id, body("EL-PTOT-L4", { defaultPrice: 349_000 })))).defaultPrice).toBe(349_000);
    expect((await ok(updateProduct(fx.admin, el.id, body("EL-PTOT-L5")))).code).toBe("EL-PTOT-L5");
    expect((await ok(updateProduct(fx.finance, el.id, body("PTOT-L5-LAMA")))).code).toBe("PTOT-L5-LAMA");
  });

  it("kode EL- yang sudah dipakai baris invoice (draft pun) tidak dapat diganti siapa pun; atribut lain tetap dapat diubah", async () => {
    const el = await ok(createProduct(fx.finance, body("EL-PTOT-L4")));
    const input = demiChefInput(fx);
    await createDraft(fx.finance, { ...input, lines: [{ ...input.lines[0], productId: el.id }] });
    for (const actor of [fx.finance, fx.admin] as Actor[]) {
      for (const code of ["EL-PTOT-L9", "BIASA-9"]) {
        expect(await err(updateProduct(actor, el.id, body(code))), `${actor.role} ${code}`).toMatchObject({ status: 422, fieldErrors: { code: EL_CODE_LOCKED_MESSAGE } });
      }
    }
    expect((await prisma.product.findUniqueOrThrow({ where: { id: el.id } })).code).toBe("EL-PTOT-L4");
    expect((await ok(updateProduct(fx.finance, el.id, body("EL-PTOT-L4", { name: "Nama baru" })))).name).toBe("Nama baru");
  });

  it("aturan WEB- tidak berubah: Administrator pun tidak dapat mengganti kode EL- menjadi WEB-", async () => {
    const el = await ok(createProduct(fx.admin, body("EL-PTOT-L4")));
    expect(await err(updateProduct(fx.admin, el.id, body("WEB-17")))).toMatchObject({ status: 422, fieldErrors: { code: RESERVED_CODE_MESSAGE } });
  });
});
