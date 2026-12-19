import { beforeEach, describe, expect, it, vi } from "vitest";

// Sesi pengguna untuk uji route (requireApiUser dibaca dari modul auth/current).
const session = vi.hoisted(() => ({ user: null as unknown }));
vi.mock("@/server/auth/current", () => ({ requireApiUser: async () => session.user }));

import { prisma } from "@/server/db";
import { resetDb, seedFixtures, type Fixtures } from "../helpers/db";
import { createCustomer, getCustomer, listCustomers, searchCustomers, setCustomerActive, updateCustomer } from "@/server/services/customers";
import { searchAll } from "@/server/services/search";
import { GET as listRoute } from "@/app/api/customers/route";
import { normalizeName } from "@/lib/validation/common";
import { AppError } from "@/server/errors";

/**
 * Pelanggan asal web (peserta dari web utama): kunci (externalSource="web-utama", externalRef=email). Dua peserta bernama sama dengan email berbeda
 * adalah dua orang; aturan keras nama+kota hanya berlaku untuk pelanggan MANUAL (indeks unik parsial `customers_identity_manual_key`).
 */
let fx: Fixtures;
const err = async (p: Promise<unknown>) => (await p.then(() => null, (e: unknown) => e)) as AppError;

beforeEach(async () => {
  await resetDb();
  fx = await seedFixtures({ finance: true });
  session.user = { ...fx.finance, sessionId: "s", mustChangePassword: false, mfaEnrollmentRequired: false, twoFactorEnabled: false };
});

/** Pelanggan asal web, dibuat seperti yang akan dilakukan integrasi (tanpa createCustomer). */
const web = (email: string, name = "Budi Santoso", extra: Record<string, unknown> = {}) =>
  prisma.customer.create({
    data: { name, normalizedName: normalizeName(name), cityKey: "", email, externalSource: "web-utama", externalRef: email, createdById: fx.admin.userId, ...extra },
  });
const manual = (name: string, cityKey = "", extra: Record<string, unknown> = {}) =>
  prisma.customer.create({ data: { name, normalizedName: normalizeName(name), cityKey, city: cityKey || null, createdById: fx.admin.userId, ...extra } });

describe("skema: keunikan pelanggan asal web vs manual", () => {
  it("dua pelanggan web bernama sama dengan email berbeda → keduanya tersimpan", async () => {
    await web("budi.a@example.com");
    await web("budi.b@example.com");
    expect(await prisma.customer.count({ where: { externalSource: "web-utama", normalizedName: "budi santoso" } })).toBe(2);
  });

  it("email (sumber, ref) sama ditolak; sumber lain dengan ref yang sama diperbolehkan", async () => {
    await web("budi@example.com");
    await expect(web("budi@example.com", "Nama Lain")).rejects.toMatchObject({ code: "P2002" });
    await expect(prisma.customer.create({
      data: { name: "Budi Lain", normalizedName: "budi lain", cityKey: "", externalSource: "sumber-lain", externalRef: "budi@example.com", createdById: fx.admin.userId },
    })).resolves.toBeTruthy();
  });

  it("pelanggan MANUAL dengan nama+kota sama ditolak di DB (indeks parsial), juga untuk kota kosong", async () => {
    await manual("PT Alpha", "sleman");
    await expect(manual("PT Alpha", "sleman")).rejects.toMatchObject({ code: "P2002" });
    await manual("PT Alpha", "");
    await expect(manual("PT Alpha", "")).rejects.toMatchObject({ code: "P2002" });
    await manual("PT Alpha", "bantul"); // kota lain tetap boleh
  });

  it("pelanggan web bernama sama dengan pelanggan manual (kota sama/kosong) diperbolehkan, urutan apa pun", async () => {
    await manual("Budi Santoso");
    await expect(web("budi@example.com")).resolves.toBeTruthy(); // web setelah manual
    await web("budi2@example.com", "PT Gamma");
    await expect(manual("PT Gamma")).resolves.toBeTruthy(); // manual setelah web
    // dan manual tetap tidak bisa kembar
    await expect(manual("Budi Santoso")).rejects.toMatchObject({ code: "P2002" });
  });

  it("CHECK pasangan: hanya sumber, hanya ref, atau kosong/spasi → ditolak; keduanya NULL atau keduanya terisi → diterima", async () => {
    const base = { name: "X Pair", normalizedName: "x pair", cityKey: "", createdById: "" };
    base.createdById = fx.admin.userId;
    const mk = (n: string, d: Record<string, unknown>) => prisma.customer.create({ data: { ...base, name: n, normalizedName: n.toLowerCase(), ...d } });
    await expect(mk("p1", { externalSource: "web-utama" })).rejects.toThrow(/customers_external_pair/);
    await expect(mk("p2", { externalRef: "a@b.id" })).rejects.toThrow(/customers_external_pair/);
    await expect(mk("p3", { externalSource: "  ", externalRef: "  " })).rejects.toThrow(/customers_external_pair/);
    await expect(mk("p4", { externalSource: "web-utama", externalRef: "" })).rejects.toThrow(/customers_external_pair/);
    await expect(mk("p5", {})).resolves.toBeTruthy();
    await expect(mk("p6", { externalSource: "web-utama", externalRef: "p6@b.id" })).resolves.toBeTruthy();
  });

  it("trigger: asal eksternal pelanggan tidak boleh diubah/dikosongkan setelah terisi; kolom lain bebas; baris manual boleh diisi sekali", async () => {
    const w = await web("budi@example.com");
    await expect(prisma.customer.update({ where: { id: w.id }, data: { externalRef: "lain@example.com" } })).rejects.toThrow(/tidak boleh diubah setelah terisi/);
    await expect(prisma.customer.update({ where: { id: w.id }, data: { externalSource: "sumber-lain" } })).rejects.toThrow(/tidak boleh diubah setelah terisi/);
    await expect(prisma.customer.update({ where: { id: w.id }, data: { externalSource: null, externalRef: null } })).rejects.toThrow(/tidak boleh diubah setelah terisi/);
    await expect(prisma.customer.update({ where: { id: w.id }, data: { city: "Bandung", phone: "08123456789" } })).resolves.toBeTruthy();
    expect(await prisma.customer.findUniqueOrThrow({ where: { id: w.id } })).toMatchObject({ externalSource: "web-utama", externalRef: "budi@example.com", city: "Bandung" });
    // baris manual (NULL/NULL) boleh diberi asal sekali; sesudah itu terkunci
    const m = await manual("PT Manual Ditautkan");
    await prisma.customer.update({ where: { id: m.id }, data: { externalSource: "web-utama", externalRef: "m@example.com" } });
    await expect(prisma.customer.update({ where: { id: m.id }, data: { externalRef: "n@example.com" } })).rejects.toThrow(/tidak boleh diubah setelah terisi/);
  });
});

describe("layanan: cek duplikat keras hanya terhadap pelanggan manual (D3)", () => {
  it("pelanggan manual bernama sama dengan peserta web TIDAK ditolak keras: hanya peringatan lunak yang dapat dikonfirmasi", async () => {
    const w = await web("budi@example.com");
    const e = await err(createCustomer(fx.finance, { name: "Budi Santoso" }));
    expect(e.code).toBe("CONFLICT");
    expect(e.extra?.needsConfirmation).toBe(true); // lunak (bukan 'sudah ada' yang keras)
    expect((e.extra?.duplicates as { id: string }[]).map((d) => d.id)).toEqual([w.id]);
    const ok = await createCustomer(fx.finance, { name: "Budi Santoso", confirmDistinct: true });
    expect(ok).toMatchObject({ name: "Budi Santoso", source: "manual" });
    expect(await prisma.customer.count({ where: { normalizedName: "budi santoso" } })).toBe(2);
  });

  it("pelanggan manual kembar tetap DITOLAK KERAS (tak dapat ditimpa confirmDistinct) — walau ada banyak peserta web bernama sama", async () => {
    const m = await createCustomer(fx.finance, { name: "Budi Santoso" });
    for (let i = 0; i < 7; i++) await web(`peserta${i}@example.com`); // lebih banyak daripada batas daftar duplikat (5)
    const e = await err(createCustomer(fx.finance, { name: "budi santoso", confirmDistinct: true }));
    expect(e.code).toBe("CONFLICT");
    expect(e.extra?.needsConfirmation).toBeUndefined();
    expect((e.extra?.duplicates as { id: string }[]).map((d) => d.id)).toEqual([m.id]);
    expect(await prisma.customer.count({ where: { externalSource: null, normalizedName: "budi santoso" } })).toBe(1);
  });

  it("daftar peringatan lunak mendahulukan pelanggan manual, sehingga tidak terdorong keluar oleh banyak peserta web", async () => {
    // nama manual "PT Budi Santoso" tersaring ke identitas yang sama tetapi terurut SETELAH "Budi Santoso" menurut abjad: urutan abjad saja akan mengusirnya
    const m = await createCustomer(fx.finance, { name: "PT Budi Santoso", city: "Sleman" });
    for (let i = 0; i < 7; i++) await web(`peserta${i}@example.com`);
    const e = await err(createCustomer(fx.finance, { name: "Budi Santoso", city: "Bantul" }));
    expect(e.extra?.needsConfirmation).toBe(true);
    const dups = e.extra?.duplicates as { id: string }[];
    expect(dups).toHaveLength(5);
    expect(dups[0]!.id).toBe(m.id);
  });

  it("updateCustomer: baris web dikecualikan dari cek keras; baris manual tetap diperiksa keras", async () => {
    const m = await createCustomer(fx.finance, { name: "PT Delta", city: "Sleman" });
    const w = await web("delta@example.com", "Delta Peserta");
    // baris web diubah menjadi identitas yang SAMA dengan pelanggan manual (nama+kota): tidak ada penolakan keras
    const upd = await updateCustomer(fx.finance, w.id, { name: "PT Delta", city: "Sleman", confirmDistinct: true });
    expect(upd).toMatchObject({ name: "PT Delta", source: "web" });
    // pelanggan manual lain yang dibuat sama dengan m tetap keras
    const other = await createCustomer(fx.finance, { name: "PT Epsilon", city: "Sleman" });
    const e = await err(updateCustomer(fx.finance, other.id, { name: "PT Delta", city: "Sleman", confirmDistinct: true }));
    expect(e.code).toBe("CONFLICT");
    expect(e.extra?.needsConfirmation).toBeUndefined();
    expect((e.extra?.duplicates as { id: string }[]).map((d) => d.id)).toEqual([m.id]);
    // dan manual tidak bentrok dengan web yang berbagi identitas: tetap hanya peringatan lunak
    await web("delta2@example.com", "Delta Peserta");
    const soft = await err(updateCustomer(fx.finance, other.id, { name: "Delta Peserta" }));
    expect(soft.extra?.needsConfirmation).toBe(true);
  });

  it("pelanggan asal web dapat diarsipkan dan diaktifkan kembali lewat layanan yang ada", async () => {
    const w = await web("budi@example.com");
    expect((await setCustomerActive(fx.finance, w.id, false)).isActive).toBe(false);
    expect((await setCustomerActive(fx.finance, w.id, true)).source).toBe("web");
  });
});

describe("layanan: autocomplete, daftar, dan pencarian global (D3)", () => {
  it("searchCustomers (autocomplete invoice) mengecualikan pelanggan asal web, termasuk yang aktif dan cocok nama", async () => {
    await web("budi@example.com", "Budi Santoso");
    const m = await manual("Budi Manual");
    expect((await searchCustomers(fx.staff, "budi")).map((c) => c.id)).toEqual([m.id]);
    expect(await searchCustomers(fx.staff, "")).not.toContainEqual(expect.objectContaining({ source: "web" }));
  });

  it("listCustomers: bawaan = manual; source=web hanya web; source=all keduanya; filter status & pencarian tetap berlaku", async () => {
    const m = await manual("Budi Manual");
    const w1 = await web("budi1@example.com", "Budi Satu");
    const w2 = await web("budi2@example.com", "Budi Dua", { isActive: false, archivedAt: new Date() });
    const ids = async (q: Parameters<typeof listCustomers>[1]) => (await listCustomers(fx.finance, q)).items.map((c) => c.id).sort();
    expect(await ids({ q: "budi" })).toEqual([m.id]);
    expect(await ids({ q: "budi", source: "manual" })).toEqual([m.id]);
    expect(await ids({ q: "budi", source: "web" })).toEqual([w1.id]);
    expect(await ids({ q: "budi", source: "web", status: "archived" })).toEqual([w2.id]);
    expect(await ids({ q: "budi", source: "all", status: "all" })).toEqual([m.id, w1.id, w2.id].sort());
    expect(await ids({ q: "budi1@example", source: "web" })).toEqual([w1.id]); // cari lewat email
    const all = await listCustomers(fx.finance, { source: "all", status: "all" });
    expect(all.total).toBe(3 + 1); // + pelanggan fixture "CV Bima Satria Jaya"
    expect(all.items.find((c) => c.id === w1.id)?.source).toBe("web");
    expect(all.items.find((c) => c.id === m.id)?.source).toBe("manual");
  });

  it("DTO membawa source: manual untuk pelanggan biasa, web untuk asal web (getCustomer, createCustomer)", async () => {
    const w = await web("budi@example.com");
    expect((await getCustomer(fx.finance, w.id)).source).toBe("web");
    expect((await getCustomer(fx.finance, fx.customerId)).source).toBe("manual");
    expect((await createCustomer(fx.finance, { name: "PT Baru Sekali" })).source).toBe("manual");
  });

  it("pencarian global tetap menyertakan pelanggan asal web (berbeda dengan autocomplete invoice)", async () => {
    const w = await web("global@example.com", "Peserta Global");
    const r = await searchAll(fx.finance, { q: "global" });
    expect(r.customers?.items.map((c) => c.id)).toEqual([w.id]);
    expect(await searchCustomers(fx.finance, "global")).toHaveLength(0);
  });
});

describe("route /api/customers meneruskan parameter source", () => {
  const get = async (qs: string) => {
    const res = await listRoute(new Request(`http://app.test/api/customers${qs}`));
    return { status: res.status, body: (await res.json()) as { data?: { items: { id: string; source: string }[]; total: number }; error?: { code: string } } };
  };

  it("tanpa parameter → manual; source=web → web; source=all → keduanya; nilai asing → 422", async () => {
    const w = await web("budi@example.com");
    const r0 = await get("");
    expect(r0.status).toBe(200);
    expect(r0.body.data!.items.map((c) => c.id)).toEqual([fx.customerId]);
    expect((await get("?source=web")).body.data!.items.map((c) => c.id)).toEqual([w.id]);
    expect((await get("?source=all")).body.data!.items.map((c) => c.id).sort()).toEqual([fx.customerId, w.id].sort());
    expect((await get("?source=semua")).status).toBe(422);
  });
});
