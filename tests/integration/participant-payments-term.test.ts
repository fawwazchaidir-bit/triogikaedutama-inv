import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { prisma } from "@/server/db";
import { resetDb, seedFixtures, type Fixtures } from "../helpers/db";
import type { MachineCreds } from "../helpers/machine";
import { D, GO_LIVE, OPENING, TODAY, addDays, makeCallers, next, orderOf, payloadAhead as payload, type Json } from "../helpers/participant-payload";
import { ERAS, setAccrualStart } from "../helpers/accrual-era";
import { markClearing } from "../helpers/clearing";
import { createApiClient, listApiClients, updateApiClient } from "@/server/services/integration-clients";
import { resolveWebInvoiceTerm } from "@/server/services/participant-payments";
import { getInvoice } from "@/server/services/invoices";
import { runReport } from "@/server/services/reports";
import { runStatement } from "@/server/services/finance-statements";
import { getTrialBalance } from "@/server/services/finance-ledger";
import { listCashAccounts } from "@/server/services/cash-accounts";
import { getNotifications } from "@/server/services/notifications";
import { getDashboard } from "@/server/services/dashboard";
import { AppError } from "@/server/errors";

/**
 * R7-C6 (temuan audit P7-5): invoice yang dibuat otomatis dari pesanan web TIDAK lagi berjangka 0 hari. Termin = pengaturan kredensial (`api_clients.invoiceTermDays`,
 * hari kalender); kosong → bawaan Pengaturan perusahaan (`defaultPaymentTermDays` + `defaultDueDateBasis`) pada saat invoice dibuat. Dengan termin 0 invoice DP langsung
 * jatuh tempo pada hari terbit dan esoknya tampil terlambat di piutang, dashboard, dan lonceng — yang dicegah di sini. Tidak menyentuh pembukuan (jatuh tempo tidak ada di
 * jurnal kas maupun akrual): dibuktikan dengan membandingkan dua dunia identik yang hanya berbeda termin, di era kas dan era akrual.
 */
let fx: Fixtures;
let midtrans: string;
let creds: MachineCreds & { id: string; systemUserId: string | null };
const { post } = makeCallers(() => creds);
const err = async (p: Promise<unknown>) => (await p.then(() => null, (e: unknown) => e)) as AppError;

async function world(opts: { term?: number | null; era?: string | null } = {}): Promise<void> {
  await resetDb();
  fx = await seedFixtures({ finance: true, openingDate: OPENING });
  const coa = await prisma.coaAccount.create({ data: { code: "1-1210", name: "Midtrans (dalam penyelesaian)", type: "ASET", manualEntry: false } });
  midtrans = (await prisma.cashAccount.create({
    data: { name: "Midtrans (dalam penyelesaian)", kind: "BANK", coaAccountId: coa.id, openingBalance: 0n, openingDate: new Date(`${OPENING}T00:00:00.000Z`) },
  })).id;
  await markClearing(fx.admin, midtrans);
  await setAccrualStart(opts.era ?? null);
  const { client, secret } = await createApiClient(fx.admin, {
    name: "Web utama — pembayaran peserta", scopes: ["participant-payments:write", "participant-payments:read"], receivingCashAccountId: midtrans, goLiveDate: GO_LIVE,
    ...(opts.term === undefined ? {} : { invoiceTermDays: opts.term }),
  });
  creds = { keyId: client.keyId, secret, id: client.id, systemUserId: null };
}
beforeEach(async () => { await world(); });
afterEach(() => { vi.useRealTimers(); faked = false; vi.restoreAllMocks(); });

/** Jatuh tempo dan termin LANGSUNG dari SQL (bukan lewat DTO), per nomor pesanan. */
const dueOf = async (orderId: string) => (await prisma.$queryRaw<{ due: string; inv: string; term: number; basis: string; status: string; balance: bigint }[]>`
  SELECT "dueDate"::text AS due, "invoiceDate"::text AS inv, "paymentTermDays" AS term, "dueDateBasis"::text AS basis, "paymentStatus"::text AS status, "balanceAmount" AS balance
    FROM invoices WHERE "externalRef" = ${orderId}`)[0]!;
const paidOn = (day: string, over: Json = {}): Json => payload({ payment: { paidAt: `${day}T10:00:00+07:00` }, ...over });
let faked = false;
const at = (iso: string) => { if (!faked) { vi.useFakeTimers({ toFake: ["Date"] }); faked = true; } vi.setSystemTime(new Date(`${iso}T05:00:00.000Z`)); }; // 12:00 WIB

describe("jatuh tempo invoice web = tanggal terbit + termin (bukan 0 hari)", () => {
  it("kredensial tanpa termin → bawaan Pengaturan perusahaan (4 hari kalender): hitung tangan terbit + 4; DTO, SQL, dan respons sama", async () => {
    expect(await prisma.apiClient.findUniqueOrThrow({ where: { id: creds.id } })).toMatchObject({ invoiceTermDays: null });
    const p = paidOn(D(3));
    const r = await post(p);
    expect(r.status, JSON.stringify(r.body)).toBe(201);
    expect(await dueOf(orderOf(p))).toMatchObject({ inv: D(3), due: addDays(D(3), 4), term: 4, basis: "CALENDAR_DAYS", status: "PARTIALLY_PAID" });
    expect((r.body.data as { invoice: { dueDate: string } }).invoice.dueDate).toBe(addDays(D(3), 4));
    expect(addDays(D(3), 4)).toBe(D(-1)); // hitung tangan: 3 hari lalu + 4 = besok
  });

  it.each([[0, 0], [1, 1], [10, 10], [30, 30], [365, 365]])("termin kredensial %i hari → jatuh tempo = terbit + %i hari kalender (0 dihormati, bukan dianggap 'kosong')", async (term, plus) => {
    await world({ term });
    const p = paidOn(D(3));
    expect((await post(p)).status).toBe(201);
    expect(await dueOf(orderOf(p))).toMatchObject({ inv: D(3), due: addDays(D(3), plus), term, basis: "CALENDAR_DAYS" });
  });

  it("kredensial dengan termin memakai hari KALENDER walau bawaan perusahaan hari kerja", async () => {
    await world({ term: 6 });
    await prisma.companySettings.update({ where: { id: 1 }, data: { defaultPaymentTermDays: 9, defaultDueDateBasis: "BUSINESS_DAYS" } });
    const p = paidOn(D(3));
    expect((await post(p)).status).toBe(201);
    expect(await dueOf(orderOf(p))).toMatchObject({ due: addDays(D(3), 6), term: 6, basis: "CALENDAR_DAYS" });
  });

  it("kredensial tanpa termin mengikuti Pengaturan perusahaan PADA SAAT invoice dibuat (hari + dasar hitung); invoice yang sudah terbit tidak ikut berubah", async () => {
    // Kamis dalam rentang uji → hitung tangan hari kerja: 7 hari kerja setelah Kamis = Senin pekan depannya + 1 pekan = +11 hari kalender (Jum, Sen, Sel, Rab, Kam, Jum, Sen)
    let thursday = D(25);
    while (new Date(`${thursday}T00:00:00Z`).getUTCDay() !== 4) thursday = addDays(thursday, 1);
    await prisma.companySettings.update({ where: { id: 1 }, data: { defaultPaymentTermDays: 7, defaultDueDateBasis: "BUSINESS_DAYS" } });
    const a = paidOn(thursday);
    expect((await post(a)).status).toBe(201);
    expect(await dueOf(orderOf(a))).toMatchObject({ inv: thursday, due: addDays(thursday, 11), term: 7, basis: "BUSINESS_DAYS" });
    // perusahaan mengubah bawaan: pesanan BARU mengikuti, invoice lama tetap
    await prisma.companySettings.update({ where: { id: 1 }, data: { defaultPaymentTermDays: 2, defaultDueDateBasis: "CALENDAR_DAYS" } });
    const b = paidOn(thursday);
    expect((await post(b)).status).toBe(201);
    expect(await dueOf(orderOf(b))).toMatchObject({ due: addDays(thursday, 2), term: 2, basis: "CALENDAR_DAYS" });
    expect(await dueOf(orderOf(a))).toMatchObject({ due: addDays(thursday, 11), term: 7, basis: "BUSINESS_DAYS" });
  });

  it("event berikutnya pada pesanan yang sama (DP kedua) dan perubahan termin kredensial sesudah invoice terbit TIDAK mengubah jatuh tempo", async () => {
    await world({ term: 5 });
    const p = paidOn(D(3), { payment: { paidAt: `${D(3)}T10:00:00+07:00`, amount: 1_000_000 } });
    expect((await post(p)).status).toBe(201);
    await updateApiClient(fx.admin, creds.id, { invoiceTermDays: 20 });
    const q = next(p, { payment: { amount: 500_000, serviceFee: 0, grossAmount: 500_000, paidAt: `${D(2)}T10:00:00+07:00` } });
    expect((await post(q)).status).toBe(201);
    expect(await dueOf(orderOf(p))).toMatchObject({ due: addDays(D(3), 5), term: 5, status: "PARTIALLY_PAID", balance: 1_750_000n });
    // pesanan baru sesudah perubahan memakai termin baru
    const p2 = paidOn(D(3));
    expect((await post(p2)).status).toBe(201);
    expect(await dueOf(orderOf(p2))).toMatchObject({ due: addDays(D(3), 20), term: 20 });
  });

  it("pembayaran PENUH: KWITANSI lunas memakai termin yang sama, tidak pernah tampil di piutang maupun jatuh tempo walau melewati tanggal jatuh tempo", async () => {
    const p = paidOn(D(3), { payment: { kind: "penuh", amount: 3_250_000, serviceFee: 0, grossAmount: 3_250_000, paidAt: `${D(3)}T10:00:00+07:00` } });
    const r = await post(p);
    expect(r.status, JSON.stringify(r.body)).toBe(201);
    const row = await dueOf(orderOf(p));
    expect(row).toMatchObject({ due: addDays(D(3), 4), term: 4, status: "PAID", balance: 0n });
    at(addDays(row.due, 10));
    expect((await runReport(fx.finance, "receivables")).rows).toHaveLength(0);
    expect((await runReport(fx.finance, "overdue")).rows).toHaveLength(0);
    expect((await getNotifications(fx.finance)).map((n) => n.id)).not.toContain("invoice-overdue");
    expect((await getDashboard(fx.finance, { from: OPENING, to: row.due })).overdueCount).toBe(0);
  });
});

describe.each(ERAS.filter((e) => e.name !== "era kas (S = besok)"))("umur piutang invoice DP web — $name", (era) => {
  /** Hari-hari terhadap tanggal terbit d0: laporan piutang, laporan jatuh tempo, daftar/detail invoice, lonceng, dan dashboard SATU kebenaran. */
  async function ageAcrossDays(term: number | null, dueAfter: number) {
    await world({ term, era: era.start });
    const d0 = D(1);
    const p = paidOn(d0);
    expect((await post(p)).status).toBe(201);
    const inv = await prisma.invoice.findFirstOrThrow({ where: { externalRef: orderOf(p) }, select: { id: true, number: true, dueDate: true } });
    expect((await dueOf(orderOf(p))).due).toBe(addDays(d0, dueAfter));
    const seen: { k: number; late: number }[] = [];
    for (let k = 0; k <= dueAfter + 3; k++) {
      const day = addDays(d0, k);
      at(day);
      const late = Math.max(0, k - dueAfter); // hitung tangan: terlambat bila hari ini > jatuh tempo; pada hari jatuh tempo sendiri BELUM terlambat
      const rec = (await runReport(fx.finance, "receivables")).rows.find((x) => x.number === inv.number);
      expect(rec, `piutang d0+${k}`).toMatchObject({ balance: 2_250_000, daysOverdue: late, aging: late === 0 ? "Belum jatuh tempo" : "1–30 hari" });
      const overdue = (await runReport(fx.finance, "overdue")).rows.find((x) => x.number === inv.number);
      expect(!!overdue, `laporan jatuh tempo d0+${k}`).toBe(late > 0);
      expect((await getInvoice(fx.finance, inv.id)).isOverdue, `detail invoice d0+${k}`).toBe(late > 0);
      expect((await getNotifications(fx.finance)).map((n) => n.id).includes("invoice-overdue"), `lonceng d0+${k}`).toBe(late > 0);
      expect((await getDashboard(fx.finance, { from: OPENING, to: day })).overdueCount, `dashboard d0+${k}`).toBe(late > 0 ? 1 : 0);
      seen.push({ k, late });
    }
    return seen;
  }

  it("termin bawaan 4 hari: TIDAK terlambat pada hari terbit, hari berikutnya, sampai tepat hari jatuh tempo; terlambat 1 hari pada d0+5, 2 hari pada d0+6", async () => {
    const seen = await ageAcrossDays(null, 4);
    expect(seen.map((s) => s.late)).toEqual([0, 0, 0, 0, 0, 1, 2, 3]);
  });

  it("termin kredensial 10 hari: tidak terlambat sampai d0+10; d0+11 terlambat 1 hari", async () => {
    const seen = await ageAcrossDays(10, 10);
    expect(seen.filter((s) => s.late === 0)).toHaveLength(11);
    expect(seen.at(-1)).toEqual({ k: 13, late: 3 });
  });

  it("pembanding (perilaku LAMA): termin 0 eksplisit → terlambat sejak HARI BERIKUTNYA — itulah yang dicegah bawaan baru", async () => {
    const seen = await ageAcrossDays(0, 0);
    expect(seen.map((s) => s.late)).toEqual([0, 1, 2, 3]);
  });
});

describe("pembukuan tidak bergeser oleh termin (era kas dan era akrual)", () => {
  /** Buku besar kas, neraca saldo resmi (akrual bila era akrual), dan saldo akun penerima — semuanya tidak memuat jatuh tempo. */
  async function books(term: number | null, era: string | null) {
    await world({ term, era });
    const p = paidOn(D(3));
    expect((await post(p)).status).toBe(201);
    expect((await post(next(p, { payment: { amount: 750_000, serviceFee: 0, grossAmount: 750_000, paidAt: `${D(2)}T10:00:00+07:00` } }))).status).toBe(201);
    const cash = await getTrialBalance(fx.finance, { to: TODAY });
    const official = await runStatement(fx.finance, "trial-balance", { ...(era ? { basis: "accrual" } : {}), to: TODAY });
    const bal = (await listCashAccounts(fx.finance)).find((a) => a.id === midtrans)!.balance;
    // id akun berbeda antar dunia (UUID acak) → bandingkan kode/debit/kredit saja
    return { cash: JSON.stringify(cash.rows.map((x) => ({ code: x.code, debit: x.debit, credit: x.credit }))), official: JSON.stringify(official.rows), bal };
  }

  it.each([["era kas", null], ["era akrual", D(45)]] as const)("%s: termin 0 vs 30 hari → neraca saldo kas, neraca saldo resmi, dan saldo akun penerima IDENTIK (1.750.000 = 1.000.000 + 750.000)", async (_n, era) => {
    const a = await books(0, era);
    const b = await books(30, era);
    expect(b).toEqual(a);
    expect(a.bal).toBe(1_750_000);
    expect(JSON.parse(a.cash).find((x: { code: string }) => x.code === "4-1100")).toMatchObject({ credit: 1_750_000 });
  });
});

describe("pengaturan termin pada kredensial", () => {
  it("DTO/daftar memuat invoiceTermDays; null = bawaan; audit pembuatan memuatnya; audit ubah hanya yang berubah (nilai lama dan baru)", async () => {
    const { client } = await createApiClient(fx.admin, { name: "Klien termin", scopes: ["participant-payments:write"], invoiceTermDays: 7 });
    expect(client.invoiceTermDays).toBe(7);
    const created = await prisma.auditLog.findFirstOrThrow({ where: { action: "integration.client.create", entityId: client.id } });
    expect(created.after).toMatchObject({ invoiceTermDays: 7 });
    expect((await listApiClients(fx.admin)).find((c) => c.id === client.id)!.invoiceTermDays).toBe(7);
    expect((await listApiClients(fx.admin)).find((c) => c.id === creds.id)!.invoiceTermDays).toBeNull();

    expect(await updateApiClient(fx.admin, client.id, { invoiceTermDays: 14 })).toMatchObject({ invoiceTermDays: 14 });
    const a = await prisma.auditLog.findFirstOrThrow({ where: { action: "integration.client.update", entityId: client.id }, orderBy: { createdAt: "desc" } });
    expect([a.before, a.after]).toEqual([{ invoiceTermDays: 7 }, { invoiceTermDays: 14 }]);
    // PATCH lain tidak mereset termin; mengirim nilai yang sama tidak membuat audit baru; null menghapus (kembali ke bawaan)
    expect(await updateApiClient(fx.admin, client.id, { rateLimitPerMinute: 60 })).toMatchObject({ invoiceTermDays: 14, rateLimitPerMinute: 60 });
    const before = await prisma.auditLog.count({ where: { action: "integration.client.update", entityId: client.id } });
    await updateApiClient(fx.admin, client.id, { invoiceTermDays: 14 });
    expect(await prisma.auditLog.count({ where: { action: "integration.client.update", entityId: client.id } })).toBe(before);
    expect(await updateApiClient(fx.admin, client.id, { invoiceTermDays: null })).toMatchObject({ invoiceTermDays: null });
    const c = await prisma.auditLog.findFirstOrThrow({ where: { action: "integration.client.update", entityId: client.id }, orderBy: { createdAt: "desc" } });
    expect([c.before, c.after]).toEqual([{ invoiceTermDays: 14 }, { invoiceTermDays: null }]);
  });

  it("nilai tidak sah ditolak 422 pada invoiceTermDays (−1, 366, 1,5, teks, string angka, NaN) dan tidak mengubah apa pun; 0 dan 365 sah", async () => {
    for (const bad of [-1, 366, 1.5, "abc", "5", Number.NaN, true]) {
      const e = await err(updateApiClient(fx.admin, creds.id, { invoiceTermDays: bad }));
      expect(e, String(bad)).toMatchObject({ code: "VALIDATION", status: 422 });
      expect(Object.keys(e.fieldErrors ?? {}), String(bad)).toContain("invoiceTermDays");
      expect(await err(createApiClient(fx.admin, { name: `Klien ${String(bad)}`, scopes: ["participant-payments:write"], invoiceTermDays: bad }))).toMatchObject({ code: "VALIDATION" });
    }
    expect((await prisma.apiClient.findUniqueOrThrow({ where: { id: creds.id } })).invoiceTermDays).toBeNull();
    expect(await updateApiClient(fx.admin, creds.id, { invoiceTermDays: 0 })).toMatchObject({ invoiceTermDays: 0 });
    expect(await updateApiClient(fx.admin, creds.id, { invoiceTermDays: 365 })).toMatchObject({ invoiceTermDays: 365 });
  });

  it("basis data menjaga rentang 0–365 (CHECK) walau layanan dilewati; NULL sah; kolom ada di api_clients (tabel milik integrasi), bukan di invoices/cash_accounts", async () => {
    for (const bad of [-1, 366]) {
      await expect(prisma.$executeRaw`UPDATE api_clients SET "invoiceTermDays" = ${bad} WHERE id = ${creds.id}::uuid`).rejects.toThrow(/api_clients_invoiceTermDays_range|check constraint/i);
    }
    await prisma.$executeRaw`UPDATE api_clients SET "invoiceTermDays" = 365 WHERE id = ${creds.id}::uuid`;
    await prisma.$executeRaw`UPDATE api_clients SET "invoiceTermDays" = NULL WHERE id = ${creds.id}::uuid`;
    const cols = await prisma.$queryRaw<{ table_name: string }[]>`SELECT table_name FROM information_schema.columns WHERE column_name = 'invoiceTermDays'`;
    expect(cols).toEqual([{ table_name: "api_clients" }]);
  });

  it("resolveWebInvoiceTerm (murni): termin kredensial menang dan selalu kalender; null mengikuti perusahaan (hari + dasar hitung)", () => {
    const company = { defaultPaymentTermDays: 4, defaultDueDateBasis: "BUSINESS_DAYS" as const };
    expect(resolveWebInvoiceTerm({ invoiceTermDays: null }, company)).toEqual({ days: 4, basis: "BUSINESS_DAYS", source: "company-default" });
    expect(resolveWebInvoiceTerm({ invoiceTermDays: 0 }, company)).toEqual({ days: 0, basis: "CALENDAR_DAYS", source: "client" });
    expect(resolveWebInvoiceTerm({ invoiceTermDays: 12 }, { ...company, defaultDueDateBasis: "CALENDAR_DAYS" })).toEqual({ days: 12, basis: "CALENDAR_DAYS", source: "client" });
  });
});
