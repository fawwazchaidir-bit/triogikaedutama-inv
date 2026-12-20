import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { prisma } from "@/server/db";
import { demiChefInput, resetDb, seedFixtures, type Fixtures } from "../helpers/db";
import { createDraft, issueInvoice } from "@/server/services/invoices";
import { checkRunningAccrualBook, monthEndsThrough } from "@/server/services/accrual-integrity";
import { todayIso } from "@/lib/format";

/**
 * P0-4 (audit B-05): `db:reconcile` butir 12 menjalankan invarian buku akrual BERJALAN — buku disusun sekali sampai hari ini, I-1…I-6 diperiksa
 * pada setiap akhir bulan S … bulan berjalan + hari ini; I-1/I-2/I-3/I-6 = galat (kode keluar ≠ 0), I-4/I-5 = peringatan.
 * S sintetis = 1 Okt 2026; proses reconcile memakai jam nyata (Desember 2026).
 */
const S = "2026-10-01";
let fx: Fixtures;
let tick = 0;
const c = (code: string) => fx.coa[code]!;
const setDay = (day: string) => vi.setSystemTime(new Date(Date.parse(`${day}T05:00:00.000Z`) + (tick++) * 1000));
const reconcile = () => {
  try { return { code: 0, text: execFileSync("npx", ["tsx", "--conditions=react-server", "scripts/reconcile.ts"], { cwd: process.cwd(), env: { ...process.env, DATABASE_URL: process.env.TEST_DATABASE_URL }, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }) }; }
  catch (x) { const y = x as { status?: number; stdout?: string; stderr?: string }; return { code: y.status ?? 99, text: `${y.stdout ?? ""}${y.stderr ?? ""}` }; }
};
/** Jurnal manual kas mentah dengan pagar journal_* dimatikan DI DALAM transaksi (dinyalakan lagi sebelum commit). */
async function rawJournal(date: string, dr: string, cr: string, amount: number) {
  const id = randomUUID();
  await prisma.$transaction(async (tx) => {
    await tx.$executeRawUnsafe(`ALTER TABLE journal_entries DISABLE TRIGGER USER`);
    await tx.$executeRawUnsafe(`ALTER TABLE journal_lines DISABLE TRIGGER USER`);
    await tx.$executeRawUnsafe(`INSERT INTO journal_entries (id,kind,"entryType","journalDate",description,"createdById") VALUES ('${id}','GENERAL','ENTRY','${date}','Uji rusak','${fx.finance.userId}')`);
    await tx.$executeRawUnsafe(`INSERT INTO journal_lines (id,"journalId","lineNo","accountId",debit,credit) VALUES (gen_random_uuid(),'${id}',1,'${c(dr)}',${amount},0), (gen_random_uuid(),'${id}',2,'${c(cr)}',0,${amount})`);
    await tx.$executeRawUnsafe(`ALTER TABLE journal_lines ENABLE TRIGGER USER`);
    await tx.$executeRawUnsafe(`ALTER TABLE journal_entries ENABLE TRIGGER USER`);
  });
}

beforeEach(async () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  setDay("2026-10-05");
  await resetDb();
  fx = await seedFixtures({ finance: true, openingDate: "2026-09-01" });
  await prisma.companySettings.update({ where: { id: 1 }, data: { accrualStartDate: new Date(`${S}T00:00:00.000Z`) } });
});
afterEach(() => { vi.useRealTimers(); });
afterAll(async () => { await prisma.$disconnect(); });

describe("monthEndsThrough", () => {
  it("akhir bulan S … bulan berjalan + hari ini", () => {
    expect(monthEndsThrough("2027-01-01", "2027-03-15")).toEqual(["2027-01-31", "2027-02-28", "2027-03-15"]);
    expect(monthEndsThrough("2027-01-01", "2027-01-31")).toEqual(["2027-01-31"]);
    expect(monthEndsThrough("2026-10-01", "2027-01-02")).toEqual(["2026-10-31", "2026-11-30", "2026-12-31", "2027-01-02"]);
    expect(monthEndsThrough("2027-01-01", "2027-01-01")).toEqual(["2027-01-01"]);
  });
});

describe("db:reconcile butir 12: invarian buku akrual berjalan", () => {
  it("buku bersih → butir 12 bersih; jurnal 1-1300 / 2-1100 ≥ S disisipkan tanpa trigger → I-3 & I-6 dilaporkan, kode keluar 1", async () => {
    await issueInvoice(fx.finance, (await createDraft(fx.finance, demiChefInput(fx, {
      invoiceDate: "2026-10-05", paymentTermDays: 30,
      lines: [{ productId: fx.productId, description: "Diklat Oktober", quantity: 1, unit: "Pax", unitPrice: 3_000_000, discount: 0, taxConfigId: null, programStart: "2026-10-16", programEnd: "2026-11-14" }],
    }))).id);
    vi.useRealTimers();
    const today = todayIso("Asia/Jakarta");
    const direct = (await checkRunningAccrualBook())!;
    expect(direct).toMatchObject({ asOf: today, startDate: S, diagnostics: [], errors: [], warnings: [], r10aLeaks: [] });
    expect(direct.dates).toEqual(monthEndsThrough(S, today));
    const clean = reconcile();
    expect(clean.code, clean.text).toBe(0);
    expect(clean.text).toMatch(new RegExp(`Buku akrual berjalan per ${today}: ${direct.dates.length} tanggal diperiksa .* 0 diagnostik galat, 0 galat invarian, 0 peringatan`));

    await rawJournal("2026-11-10", "1-1300", "4-2100", 500_000);
    await rawJournal("2026-11-12", "6-1600", "2-1100", 200_000);
    const after = (await checkRunningAccrualBook())!;
    expect([...new Set(after.errors.map((v) => v.code))].sort()).toEqual(["I-3", "I-6"]);
    expect(after.errors.every((v) => v.date >= "2026-11-30")).toBe(true); // sebelum jurnal rusak: bersih
    expect(after.diagnostics).toEqual([]);
    const dirty = reconcile();
    expect(dirty.code).toBe(1);
    expect(dirty.text).toMatch(/\[buku akrual berjalan: invarian I-3 gagal\] 2026-11-30: piutang 1-1300: buku 3500000 ≠ sub-buku invoice 3000000/);
    expect(dirty.text).toMatch(/\[buku akrual berjalan: invarian I-6 gagal\] 2026-11-30: utang usaha 2-1100: buku 200000 ≠ sub-buku tagihan 0/);
    expect(dirty.text).not.toMatch(/invarian I-\d gagal\] 2026-10-31/);
  }, 120_000);

  it("buku akrual belum aktif / hari ini < S → butir 12 dilewati", async () => {
    vi.useRealTimers();
    await prisma.companySettings.update({ where: { id: 1 }, data: { accrualStartDate: null } });
    expect(await checkRunningAccrualBook()).toBeNull();
    await prisma.companySettings.update({ where: { id: 1 }, data: { accrualStartDate: new Date("2099-01-01T00:00:00.000Z") } });
    expect(await checkRunningAccrualBook()).toBeNull();
  });
});

describe("PA-2 (audit P0, P-02): butir 12 tidak boleh diam", () => {
  it("S kosong / hari ini < S → baris 'dilewati' dengan alasannya tercetak, kode keluar 0", async () => {
    vi.useRealTimers();
    await prisma.companySettings.update({ where: { id: 1 }, data: { accrualStartDate: null } });
    const a = reconcile();
    expect(a.code, a.text).toBe(0);
    expect(a.text).toMatch(/12\. Buku akrual berjalan: dilewati — tanggal mulai buku akrual belum diisi/);
    await prisma.companySettings.update({ where: { id: 1 }, data: { accrualStartDate: new Date("2099-01-01T00:00:00.000Z") } });
    const b = reconcile();
    expect(b.code, b.text).toBe(0);
    expect(b.text).toMatch(/12\. Buku akrual berjalan: dilewati — hari ini \(\d{4}-\d{2}-\d{2}\) sebelum tanggal mulai buku akrual \(2099-01-01\)/);
  }, 120_000);

  // Merusak 2-1310 hanya mungkin lewat jurnal kas mentah, yang juga (benar) ditangkap butir 7b sebagai galat → kode keluar 1 karena 7b.
  // Yang dibuktikan di sini: butir 12 menyumbang PERINGATAN saja (tidak satu pun galat "buku akrual berjalan").
  it("I-4 (uang muka 2-1310 dirusak lewat SQL) → butir 12 hanya PERINGATAN, bukan galat", async () => {
    vi.useRealTimers();
    await rawJournal("2026-11-10", "1-2100", "2-1310", 300_000);
    const r = (await checkRunningAccrualBook())!;
    expect(r.errors).toEqual([]);
    expect(r.warnings.map((v) => v.code)).toContain("I-4");
    const out = reconcile();
    expect(out.text).toMatch(/⚠ PERINGATAN: buku akrual berjalan: I-4 per 2026-11-30 — uang muka 2-1310/);
    expect(out.text).not.toMatch(/\[buku akrual berjalan:/); // tidak ada galat butir 12
    expect(out.text).toMatch(/✘ Ditemukan 1 masalah:\n\s+- \[jurnal manual kas menyentuh akun yang dikelola buku akrual\]/); // satu-satunya galat: butir 7b
  }, 120_000);
});
