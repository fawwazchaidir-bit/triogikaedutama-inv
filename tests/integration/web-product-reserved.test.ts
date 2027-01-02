import { afterAll, beforeEach, describe, expect, it } from "vitest";

import { prisma } from "@/server/db";
import { resetDb, seedFixtures, type Fixtures } from "../helpers/db";
import type { MachineCreds } from "../helpers/machine";
import { D, GO_LIVE, OPENING, makeCallers, orderOf, payloadAhead as payload } from "../helpers/participant-payload";
import { setAccrualStart } from "../helpers/accrual-era";
import { reprocessIntegrationException } from "@/server/services/integration-exceptions";
import { createApiClient } from "@/server/services/integration-clients";
import { markClearing } from "../helpers/clearing";
import { createProduct, listProducts, updateProduct } from "@/server/services/products";
import type { Actor } from "@/server/actor";
import type { AppError } from "@/server/errors";
import { RESERVED_CODE_MESSAGE, WEB_CODE_LOCKED_MESSAGE, isReservedProductCode, isWebOriginProductCode, webProductCode } from "@/lib/integration/web-product";

/**
 * R7-C7(b) (audit P7-6): awalan kode `WEB-` DICADANGKAN untuk produk yang dibuat integrasi web utama. Manusia (Administrator, Finance Manager, Staf) tidak dapat membuat produk
 * berawalan itu atau mengganti kode produk menjadi berawalan itu, dan tidak dapat mengganti kode produk asal web (`WEB-<angka>`). Yang TETAP hidup: integrasi membuat
 * `WEB-<id>`, dan Administrator/Finance Manager tetap dapat mengubah atribut produk web — terutama "diakui saat terbit" (WI-1, #115) — selama kodenya tidak berubah.
 */
let fx: Fixtures;
let creds: MachineCreds & { id: string; systemUserId: string | null };
const { post } = makeCallers(() => creds);
const err = async (p: Promise<unknown>) => (await p.then(() => null, (e: unknown) => e)) as AppError;
/** Panggilan yang HARUS berhasil; bila ditolak, gagal sebagai kegagalan ASSERTION (bukan galat tak terduga) agar uji mutasi menghitungnya mati. */
async function ok<T>(p: Promise<T>): Promise<T> {
  const r = await p.then((v) => ({ v, e: null as unknown }), (e: unknown) => ({ v: null as T | null, e }));
  expect(r.e === null ? null : `${(r.e as Error).message}`, "panggilan ini seharusnya berhasil").toBeNull();
  return r.v as T;
}

/** Isian produk sah (bentuk form Produk). */
const body = (code: string, over: Record<string, unknown> = {}) => ({
  code, name: "Produk uji", category: null, descriptionTemplate: "{name}", unit: "Pax", defaultPrice: 1_000_000, taxConfigId: null, isActive: true, ...over,
});
const bodyOf = (p: { code: string; name: string; category: string | null; descriptionTemplate: string; unit: string; defaultPrice: bigint; isActive: boolean; revenueRecognition: string }, over: Record<string, unknown> = {}) => body(p.code, {
  name: p.name, category: p.category, descriptionTemplate: p.descriptionTemplate, unit: p.unit, defaultPrice: Number(p.defaultPrice), isActive: p.isActive, ...over,
});
const productCount = () => prisma.product.count();
const audits = (action: string) => prisma.auditLog.findMany({ where: { action, entityType: "Product" } });

beforeEach(async () => {
  await resetDb();
  fx = await seedFixtures({ finance: true, openingDate: OPENING });
  const coa = await prisma.coaAccount.create({ data: { code: "1-1210", name: "Midtrans (dalam penyelesaian)", type: "ASET", manualEntry: false } });
  const acct = (await prisma.cashAccount.create({
    data: { name: "Midtrans (dalam penyelesaian)", kind: "BANK", coaAccountId: coa.id, openingBalance: 0n, openingDate: new Date(`${OPENING}T00:00:00.000Z`) },
  })).id;
  await markClearing(fx.admin, acct);
  const { client, secret } = await createApiClient(fx.admin, {
    name: "Web utama — pembayaran peserta", scopes: ["participant-payments:write", "participant-payments:read"], receivingCashAccountId: acct, goLiveDate: GO_LIVE, rateLimitPerMinute: 3000,
  });
  const row = await prisma.apiClient.findUniqueOrThrow({ where: { id: client.id } });
  creds = { keyId: client.keyId, secret, id: client.id, systemUserId: row.systemUserId };
});
afterAll(async () => { await prisma.$disconnect(); });

/** Produk WEB-17 asli: dibuat oleh jalur integrasi sungguhan (route mesin bertanda tangan). */
async function webProduct17() {
  const p = payload();
  const r = await post(p);
  expect(r.status, JSON.stringify(r.body)).toBe(201);
  expect(orderOf(p)).toBeTruthy();
  return prisma.product.findUniqueOrThrow({ where: { code: "WEB-17" } });
}

describe("R7-C7(b): fungsi murni kode dicadangkan", () => {
  it("awalan WEB- (tanpa membedakan huruf/spasi tepi) dicadangkan; penanda asal web = WEB-<bilangan bulat positif>; yang mirip tetapi bukan awalan itu bebas", () => {
    for (const c of ["WEB-1", "web-999", " Web-17 ", "WEB-DEV", "WEB-", "WEB-0"]) expect(isReservedProductCode(c), c).toBe(true);
    for (const c of ["WEB", "WEBINAR-1", "XWEB-1", "DEMI-CHEF", "W-EB-1", "WEB1"]) expect(isReservedProductCode(c), c).toBe(false);
    for (const c of ["WEB-1", "WEB-17", "WEB-123456"]) expect(isWebOriginProductCode(c), c).toBe(true);
    for (const c of ["WEB-0", "WEB-01", "WEB-DEV", "WEB-", "WEB-1A", "web-17", "WEB--1", "WEB-1.5"]) expect(isWebOriginProductCode(c), c).toBe(false);
    expect(webProductCode(17)).toBe("WEB-17");
  });
});

describe("R7-C7(b): manusia tidak dapat MEMBUAT produk berawalan WEB-", () => {
  it("Staf, Finance Manager, dan Administrator ditolak 422 (fieldErrors.code) untuk WEB-999 dalam bentuk apa pun; tidak ada baris produk dan tidak ada audit", async () => {
    for (const actor of [fx.staff, fx.finance, fx.admin] as Actor[]) {
      for (const code of ["WEB-999", "web-999", "Web-1", "WEB-DEV", "WEB-17"]) {
        const e = await err(createProduct(actor, body(code)));
        expect(e, `${actor.role} ${code}`).toMatchObject({ status: 422, code: "VALIDATION" });
        expect(e.fieldErrors).toEqual({ code: RESERVED_CODE_MESSAGE });
        expect(e.message).toBe(RESERVED_CODE_MESSAGE);
      }
    }
    expect(await productCount()).toBe(1); // hanya produk fixture
    expect(await audits("product.create")).toHaveLength(0);
  });

  it("jawabannya SAMA ada atau tidaknya produk WEB-17 (tidak membocorkan keberadaan; bukan 409 'Kode sudah dipakai')", async () => {
    const before = await err(createProduct(fx.staff, body("WEB-17")));
    await webProduct17();
    const after = await err(createProduct(fx.staff, body("WEB-17")));
    expect(after).toMatchObject({ status: 422, code: "VALIDATION", message: before.message });
    expect(after.message).not.toMatch(/sudah dipakai/);
  });

  it("kode yang mirip tetapi bukan awalan WEB- tetap dapat dibuat (WEBINAR-1, XWEB-1, WEB1)", async () => {
    for (const code of ["WEBINAR-1", "XWEB-1", "WEB1"]) {
      expect((await ok(createProduct(fx.staff, body(code)))).code).toBe(code);
    }
  });
});

describe("R7-C7(b): manusia tidak dapat MENGGANTI kode menjadi WEB-* atau mengganti kode produk web", () => {
  it("mengganti kode produk lain menjadi WEB-5 / WEB-17 / WEB-DEV ditolak; baris, nama, dan audit tidak berubah", async () => {
    const p = await ok(createProduct(fx.staff, body("LAIN-1")));
    const before = await prisma.product.findUniqueOrThrow({ where: { id: p.id } });
    for (const actor of [fx.staff, fx.finance, fx.admin] as Actor[]) {
      for (const code of ["WEB-5", "web-5", "WEB-17", "WEB-DEV"]) {
        const e = await err(updateProduct(actor, p.id, body(code, { name: "Nama diubah" })));
        expect(e, `${actor.role} ${code}`).toMatchObject({ status: 422, code: "VALIDATION", fieldErrors: { code: RESERVED_CODE_MESSAGE } });
      }
    }
    expect(await prisma.product.findUniqueOrThrow({ where: { id: p.id } })).toEqual(before);
    expect(await audits("product.update")).toHaveLength(0);
  });

  it("kode produk asal web (WEB-17) tidak dapat diganti, ke kode biasa maupun ke WEB-18; tidak ada perubahan lain yang ikut tersimpan", async () => {
    const web = await webProduct17();
    const snapshot = await prisma.product.findUniqueOrThrow({ where: { id: web.id } });
    for (const actor of [fx.staff, fx.finance, fx.admin] as Actor[]) {
      const toPlain = await err(updateProduct(actor, web.id, bodyOf(web, { code: "BIASA-17", name: "Dinamai ulang" })));
      expect(toPlain, actor.role).toMatchObject({ status: 422, code: "VALIDATION", fieldErrors: { code: WEB_CODE_LOCKED_MESSAGE } });
      const toWeb = await err(updateProduct(actor, web.id, bodyOf(web, { code: "WEB-18" })));
      expect(toWeb, actor.role).toMatchObject({ status: 422, code: "VALIDATION", fieldErrors: { code: RESERVED_CODE_MESSAGE } });
    }
    expect(await prisma.product.findUniqueOrThrow({ where: { id: web.id } })).toEqual(snapshot);
    expect(await prisma.product.findUnique({ where: { code: "WEB-18" } })).toBeNull();
    expect(await prisma.product.findUnique({ where: { code: "BIASA-17" } })).toBeNull();
  });

  it("produk lama berawalan WEB- yang BUKAN buatan integrasi (mis. WEB-DEV) tidak terkunci: atribut dan kodenya (ke kode biasa) tetap dapat diubah; DTO tidak menandainya systemManaged", async () => {
    const legacy = await prisma.product.create({ data: { code: "WEB-DEV", name: "Pengembangan Web", descriptionTemplate: "{name}", unit: "Pax", defaultPrice: 500_000n } });
    const same = await ok(updateProduct(fx.staff, legacy.id, bodyOf(legacy, { name: "Pengembangan Web Lanjut" })));
    expect(same).toMatchObject({ code: "WEB-DEV", name: "Pengembangan Web Lanjut", systemManaged: false });
    const renamed = await ok(updateProduct(fx.staff, legacy.id, bodyOf(legacy, { code: "DEV-WEB" })));
    expect(renamed).toMatchObject({ code: "DEV-WEB", systemManaged: false });
  });
});

describe("R7-C7(b): alur WI-1 (#115) dan integrasi tetap hidup", () => {
  it("integrasi tetap membuat WEB-<id> (audit product.create atas nama pengguna sistem kredensial); produk itu bertanda systemManaged di DTO", async () => {
    const web = await webProduct17();
    expect(web).toMatchObject({ code: "WEB-17", category: "Web Utama", revenueRecognition: "PROGRAM" });
    const created = await audits("product.create");
    const mine = created.filter((a) => a.entityId === web.id);
    expect(mine).toHaveLength(1);
    expect(mine[0]!.actorId).toBe(creds.systemUserId);
    const list = (await listProducts(fx.finance, { status: "all" })).items;
    expect(list.find((p) => p.code === "WEB-17")).toMatchObject({ systemManaged: true });
    expect(list.filter((p) => p.code !== "WEB-17").every((p) => p.systemManaged === false)).toBe(true);
  });

  it("Administrator DAN Finance Manager tetap dapat menandai WEB-17 'diakui saat terbit' (kode tak berubah) dan mengubah nama/harga/aktif; Staf ditolak (izin akuntansi), bukan karena kode", async () => {
    const web = await webProduct17();
    const asFinance = await ok(updateProduct(fx.finance, web.id, bodyOf(web, { revenueRecognition: "AT_ISSUE" })));
    expect(asFinance).toMatchObject({ code: "WEB-17", revenueRecognition: "AT_ISSUE", systemManaged: true });
    const asAdmin = await ok(updateProduct(fx.admin, web.id, bodyOf(web, { revenueRecognition: "PROGRAM", name: "Nama diubah admin", defaultPrice: 4_000_000, isActive: false })));
    expect(asAdmin).toMatchObject({ code: "WEB-17", revenueRecognition: "PROGRAM", name: "Nama diubah admin", defaultPrice: 4_000_000, isActive: false });
    const staff = await err(updateProduct(fx.staff, web.id, bodyOf(web, { revenueRecognition: "AT_ISSUE" })));
    expect(staff).toMatchObject({ status: 403, code: "FORBIDDEN" });
    expect(staff.fieldErrors ?? {}).not.toHaveProperty("code");
    expect((await prisma.product.findUniqueOrThrow({ where: { id: web.id } })).revenueRecognition).toBe("PROGRAM");
    // Staf tetap dapat mengubah atribut non-akuntansi tanpa menyentuh kode
    expect(await ok(updateProduct(fx.staff, web.id, bodyOf(web, { name: "Nama oleh staf" })))).toMatchObject({ code: "WEB-17", name: "Nama oleh staf" });
  });

  it("alur WI-1 (#115) ujung ke ujung: era akrual, pesanan TANPA jadwal ditolak PROGRAM_PERIOD_REQUIRED (produk WEB-17 tetap ada); Administrator menandainya 'diakui saat terbit' lewat layanan Produk; Proses ulang berhasil tanpa periode", async () => {
    await setAccrualStart(D(45));
    const q = payload({ registration: { program: { scheduleStart: null, scheduleEnd: null } } });
    const rejected = await post(q);
    expect(rejected.status, JSON.stringify(rejected.body)).toBe(422);
    expect(rejected.body.error?.reason).toBe("PROGRAM_PERIOD_REQUIRED");
    const web = await prisma.product.findUniqueOrThrow({ where: { code: "WEB-17" } }); // ditahan di luar transaksi yang di-rollback
    expect(web.revenueRecognition).toBe("PROGRAM");
    expect(await ok(updateProduct(fx.admin, web.id, bodyOf(web, { revenueRecognition: "AT_ISSUE" })))).toMatchObject({ code: "WEB-17", revenueRecognition: "AT_ISSUE", systemManaged: true });
    const ev = await prisma.integrationEvent.findFirstOrThrow({ where: { orderId: orderOf(q) } });
    const res = await ok(reprocessIntegrationException(fx.finance, ev.id, {}));
    expect(res.exception).toMatchObject({ status: "RESOLVED", resolution: "PROCESSED" });
    const item = await prisma.invoiceItem.findFirstOrThrow({ where: { invoice: { externalRef: orderOf(q) } } });
    expect(item).toMatchObject({ recognition: "AT_ISSUE", programStart: null, programEnd: null });
  });
});
