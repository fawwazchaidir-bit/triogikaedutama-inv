import { readFileSync } from "node:fs";
import path from "node:path";
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { prisma } from "@/server/db";
import { resetDb } from "../helpers/db";
import { settlementWorld, type SettlementWorld } from "../helpers/settlement";

/**
 * R7-E6 (audit ulang PR #7, P7R-5): skrip pra-deploy hanya-baca `scripts/sql/pra-deploy-produk-web.sql` mendaftar produk berkode `WEB-<angka>` yang BUKAN buatan integrasi
 * (daftar itu wajib KOSONG sebelum go-live; produk lama bentrok akan "diambil alih" integrasi: nama dan harga default ditimpa). Pembeda "buatan integrasi" = audit `product.create`
 * oleh pengguna sistem kredensial (`actorEmail` `api:<keyId>`). Di sini skrip dijalankan terhadap basis data uji dengan data nyata: produk manual `WEB-17` muncul, produk `WEB-18`
 * yang dibuat integrasi sungguhan (route mesin bertanda tangan) tidak muncul, produk lain (bukan `WEB-<angka>`) tidak muncul, dan basis data bersih menghasilkan daftar kosong.
 */
const script = readFileSync(path.resolve(__dirname, "../../scripts/sql/pra-deploy-produk-web.sql"), "utf8");
/** Pernyataan SQL dari skrip: baris komentar (`--`) dan perintah psql (`\echo`) dibuang, dipecah di `;`. */
const statements = script.split("\n").filter((l) => !l.startsWith("\\") && !l.trimStart().startsWith("--")).join("\n").split(";").map((x) => x.trim()).filter(Boolean);
const selects = statements.filter((x) => /^SELECT\b/i.test(x));

type Row = { kode: string; nama: string; harga_default: bigint; aktif: boolean; dibuat: Date; baris_invoice: bigint };
type Summary = { buatan_integrasi: bigint; bukan_buatan_integrasi: bigint };
/** Bagian 1 (daftar yang harus kosong) dan bagian 2 (ringkasan) dari skrip. */
const listRows = () => prisma.$queryRawUnsafe<Row[]>(selects[0]!);
const summary = async (): Promise<[number, number]> => {
  const s = (await prisma.$queryRawUnsafe<Summary[]>(selects[1]!))[0]!;
  return [Number(s.buatan_integrasi), Number(s.bukan_buatan_integrasi)];
};
const manual = (code: string, name = `Produk ${code}`, price = 1_500_000n) =>
  prisma.product.create({ data: { code, name, descriptionTemplate: "{name}", unit: "Pax", defaultPrice: price } });

let world: SettlementWorld;
beforeEach(async () => {
  await resetDb();
  world = await settlementWorld();
});
afterAll(async () => { await prisma.$disconnect(); });

describe("skrip pra-deploy produk WEB-<angka> hanya berisi pernyataan baca", () => {
  it("setiap pernyataan = SELECT, atau pembungkus transaksi READ ONLY (BEGIN TRANSACTION READ ONLY … ROLLBACK); tanpa INSERT/UPDATE/DELETE/DDL/GRANT/COPY", () => {
    expect(statements.length).toBeGreaterThanOrEqual(4);
    expect(statements[0]).toMatch(/^BEGIN TRANSACTION READ ONLY$/i);
    expect(statements.at(-1)).toMatch(/^ROLLBACK$/i);
    for (const st of statements.slice(1, -1)) expect(st, st.slice(0, 60)).toMatch(/^SELECT\b/i);
    expect(selects).toHaveLength(2);
    // kata kunci penulisan diperiksa pada pernyataan tanpa komentar dan tanpa literal string (mis. 'product.create' bukan perintah CREATE)
    const code = statements.join(";\n").replace(/'(?:[^']|'')*'/g, "''");
    expect(code).not.toMatch(/\b(INSERT|UPDATE|DELETE|ALTER|DROP|TRUNCATE|CREATE|GRANT|REVOKE|COPY|CALL|DO|VACUUM|REINDEX)\b/i);
  });

  it("dijalankan terhadap DB uji tanpa mengubah data apa pun (jumlah produk, audit, dan produk tetap)", async () => {
    await manual("WEB-17");
    const before = { products: await prisma.product.count(), audits: await prisma.auditLog.count() };
    await listRows(); await summary();
    expect({ products: await prisma.product.count(), audits: await prisma.auditLog.count() }).toEqual(before);
  });
});

describe("hasil skrip terhadap data nyata", () => {
  it("DB bersih (fixture + akun penampung + kredensial, tanpa produk WEB-) → daftar KOSONG dan ringkasan 0/0", async () => {
    expect(await listRows()).toEqual([]);
    expect(await summary()).toEqual([0, 0]);
  });

  it("produk WEB-17 buatan manual MUNCUL; WEB-18 buatan integrasi (pesanan web nyata) TIDAK; produk bukan WEB-<angka> tidak muncul; ringkasan membedakan asalnya", async () => {
    await manual("WEB-17", "Program lama buatan manusia", 2_000_000n);
    // produk lain yang bukan bentrokan: kode lain, awalan WEB- tetapi bukan angka murni, huruf kecil, berawalan lain
    for (const code of ["PRG-17", "WEB-ABC", "WEB-17A", "WEB-", "XWEB-17", "web-17", "WEB17"]) await manual(code);
    // WEB-18 dibuat INTEGRASI lewat pembayaran web yang sungguhan (route mesin bertanda tangan)
    await world.web("MID-E6-18", { registration: { program: { id: 18, title: "Program Delapan Belas" } } });
    const w18 = await prisma.product.findUniqueOrThrow({ where: { code: "WEB-18" } });
    expect(w18.name).toBe("Program Delapan Belas");
    // pembeda yang dipakai skrip memang ada: audit product.create oleh pengguna sistem (email api:<keyId>)
    const audit = await prisma.auditLog.findFirstOrThrow({ where: { action: "product.create", entityType: "Product", entityId: w18.id } });
    expect(audit.actorEmail).toMatch(/^api:fmsk_/);

    const rows = await listRows();
    expect(rows.map((r) => r.kode)).toEqual(["WEB-17"]);
    expect(rows[0]).toMatchObject({ kode: "WEB-17", nama: "Program lama buatan manusia", harga_default: 2_000_000n, aktif: true });
    expect(Number(rows[0]!.baris_invoice)).toBe(0);
    expect(await summary()).toEqual([1, 1]);
  });

  it("pengambilalihan (P7R-5): WEB-17 lama + pesanan web program 17 → nama dan harga ditimpa, invoice web memakainya, dan produk TETAP terdaftar (baris_invoice = 1); setelah kodenya diganti daftar kosong", async () => {
    await manual("WEB-17", "Program lama buatan manusia", 2_000_000n);
    await world.web("MID-E6-17"); // payload bawaan: program 17 "Training of Trainers BNSP", harga 3.500.000
    const taken = await prisma.product.findUniqueOrThrow({ where: { code: "WEB-17" } });
    expect(taken).toMatchObject({ name: "Training of Trainers BNSP", defaultPrice: 3_500_000n }); // ditimpa integrasi — inilah yang dicegah langkah pra-deploy
    expect(await prisma.invoiceItem.count({ where: { productId: taken.id } })).toBe(1);
    // tidak ada audit product.create oleh integrasi untuk produk ini (ia dibuat manusia), jadi tetap terdaftar
    const rows = await listRows();
    expect(rows.map((r) => [r.kode, Number(r.baris_invoice)])).toEqual([["WEB-17", 1]]);
    expect(await summary()).toEqual([0, 1]);
    // perbaikan yang diminta panduan: kode produk lama diganti (sebelum deploy) → daftar kosong
    await prisma.product.update({ where: { id: taken.id }, data: { code: "PRG-17" } });
    expect(await listRows()).toEqual([]);
    expect(await summary()).toEqual([0, 0]);
  });

  it("beberapa produk manual tercantum semuanya; produk nonaktif tetap tercantum (tetap dapat diambil alih)", async () => {
    await manual("WEB-9"); await manual("WEB-101");
    await prisma.product.update({ where: { code: "WEB-9" }, data: { isActive: false, archivedAt: new Date() } });
    const rows = await listRows();
    expect(rows.map((r) => [r.kode, r.aktif]).sort()).toEqual([["WEB-101", true], ["WEB-9", false]]);
  });
});
