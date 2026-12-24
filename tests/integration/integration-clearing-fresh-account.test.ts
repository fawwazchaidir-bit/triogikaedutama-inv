import { randomUUID } from "node:crypto";
import type { Prisma } from "@prisma/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { prisma } from "@/server/db";
import { resetDb, seedFixtures, demiChefInput, type Fixtures } from "../helpers/db";
import { createFreshAccount } from "../helpers/clearing";
import { D, OPENING } from "../helpers/participant-payload";
import { designateClearingAccount, findAccountTraces, listClearingAccounts, revokeClearingAccount } from "@/server/services/integration-clearing-accounts";
import { createDraft, issueInvoice } from "@/server/services/invoices";
import { recordPayment } from "@/server/services/payments";
import { createEntry, createTransfer } from "@/server/services/cash-entries";
import { archiveStatement, createStatement } from "@/server/services/bank-reconciliation";
import { AppError } from "@/server/errors";

/**
 * R7-E2 (temuan audit ulang P7R-2, keputusan CEO #108): akun penampung payment gateway harus AKUN BARU yang khusus. `designateClearingAccount` menolak akun yang sudah punya
 * jejak apa pun — pembayaran invoice, entri kas, transfer, saldo awal ≠ 0, rekening koran hasil impor (draft/final/arsip) dan pencocokannya, invoice ber-DP ke akun itu,
 * pemeriksaan/alokasi pembayaran lama — dengan pesan yang menyebut JENIS jejaknya (409 CLEARING_ACCOUNT_HAS_ACTIVITY), tanpa efek samping (tanpa baris penanda, tanpa audit
 * sukses). Saldo awal 0 BUKAN jejak. Pemeriksaan berjalan di transaksi yang sama dengan penandaan, setelah kunci akun FOR UPDATE: penulis jejak yang sedang berjalan
 * ditunggu lalu terlihat.
 */
let fx: Fixtures;
let acct: string; // akun BARU yang kosong, calon akun penampung "Midtrans (dalam penyelesaian)"
const err = async (p: Promise<unknown>) => (await p.then(() => null, (e: unknown) => e)) as AppError | null;
const messageOf = (e: AppError | null): string => e?.message ?? "";
const markers = () => prisma.integrationClearingAccount.count();
const audits = () => prisma.auditLog.count({ where: { action: "integration.clearing-account.designate" } });
const designate = (id = acct) => designateClearingAccount(fx.admin, { cashAccountId: id });

beforeEach(async () => {
  await resetDb();
  fx = await seedFixtures({ finance: true, openingDate: OPENING });
  acct = await createFreshAccount("Midtrans (dalam penyelesaian)", { openingDate: OPENING });
});
afterEach(() => { vi.restoreAllMocks(); });

// ───────────────────────────── pembuat jejak (lewat layanan sungguhan bila ada) ─────────────────────────────
/**
 * Pembayaran invoice Rp1.000.000 yang dicatat ke `account`. R7-G3 (keputusan CEO #145 (b)): pada akun yang SUDAH bertanda penampung pembayaran manual hanya sah untuk invoice asal website,
 * jadi tes yang mencatat pembayaran SESUDAH penetapan memakai `web: true` (draft ditandai asal website lebih dulu — sama dengan hasil mesin integrasi; tidak perlu kredensial mesin di sini).
 */
async function paymentOn(account: string, opts: { web?: boolean } = {}): Promise<{ id: string }> {
  const draft = await createDraft(fx.finance, demiChefInput(fx, { invoiceDate: D(10), paymentTermDays: 30 }));
  if (opts.web) await prisma.invoice.update({ where: { id: draft.id }, data: { externalSource: "web-utama", externalRef: `uji-${randomUUID()}` } });
  const inv = await issueInvoice(fx.finance, draft.id);
  return recordPayment(fx.finance, { invoiceId: inv.id, cashAccountId: account, method: "Transfer", amount: 1_000_000, paymentDate: D(5), reference: `TRF-${randomUUID().slice(0, 6)}`, confirmOpeningDate: true, requestKey: randomUUID() });
}
/** Entri kas masuk Rp100.000 (bunga) pada `account` — langsung berlaku (APPROVED). */
const entryOn = (account: string) =>
  createEntry(fx.finance, { entryDate: D(5), cashAccountId: account, counterAccountId: fx.coa["4-2200"], direction: "IN", amount: 100_000, description: "Bunga uji R7-E2" });
/** Transfer Rp500.000 dari bank fixture ke `account`. */
const transferTo = (account: string) => createTransfer(fx.finance, { transferDate: D(5), fromAccountId: fx.bankAcctId, toAccountId: account, amount: 500_000 });
/** Rekening koran satu baris pada `account`; `archived` = salah impor yang diarsipkan (bekas impor). */
async function statementOn(account: string, archived = false): Promise<{ id: string }> {
  const st = await createStatement(fx.finance, { cashAccountId: account, periodStart: D(20), periodEnd: D(15), openingBalance: 0, closingBalance: 100_000, lines: [{ txDate: D(18), description: "SETORAN", amount: 100_000 }] });
  if (archived) await archiveStatement(fx.finance, st.id, { reason: "Salah impor (uji R7-E2)" });
  return st;
}
/** Draft invoice yang DP-nya ditujukan ke `account` (belum terbit: tidak ada pembayaran, hanya rujukan akun). */
const dpDraftTo = (account: string) =>
  createDraft(fx.finance, demiChefInput(fx, { invoiceDate: D(10), paymentTermDays: 30, downPayment: 1_000_000, dpCashAccountId: account, dpReceivedDate: D(10) }));
/** Pemeriksaan pembayaran lama ("bukan ganda") yang menyebut `account` — jejak berbentuk baris pemeriksaan saja; pembayarannya sendiri ada di bank fixture. */
async function paymentCheckOn(account: string): Promise<void> {
  const p = await paymentOn(fx.bankAcctId);
  await prisma.paymentAccountCheck.create({ data: { paymentId: p.id, kind: "CONFIRM_NOT_DUPLICATE", accountId: account, reason: "Uji R7-E2: dugaan ganda diperiksa dan bukan ganda", decidedById: fx.finance.userId } });
}
const CASES: { kind: string; label: string; make: () => Promise<unknown> }[] = [
  { kind: "PAYMENT", label: "1 pembayaran invoice", make: () => paymentOn(acct) },
  { kind: "CASH_ENTRY", label: "1 entri kas masuk/keluar", make: () => entryOn(acct) },
  { kind: "TRANSFER", label: "1 transfer antar akun", make: () => transferTo(acct) },
  { kind: "BANK_STATEMENT", label: "1 rekening koran hasil impor", make: () => statementOn(acct) },
  { kind: "BANK_STATEMENT", label: "1 rekening koran hasil impor", make: () => statementOn(acct, true) }, // diarsipkan tetap jejak ("bekas impor")
  { kind: "DP_INVOICE", label: "1 invoice dengan DP ke akun ini", make: () => dpDraftTo(acct) },
  { kind: "PAYMENT_CHECK", label: "1 pemeriksaan/alokasi pembayaran lama", make: () => paymentCheckOn(acct) },
];

describe("akun yang sudah berjejak ditolak (409), pesan menyebut JENIS jejaknya", () => {
  it.each(CASES.map((c, i) => [`${c.kind}${i === 4 ? " (rekening koran DIARSIPKAN)" : ""}`, c] as const))("%s → ditolak; tanpa baris penanda, tanpa audit sukses", async (_name, c) => {
    await c.make();
    const e = await err(designate());
    expect(e, `akun berjejak ${c.kind} harus ditolak`).toMatchObject({ code: "CONFLICT", status: 409, extra: { reason: "CLEARING_ACCOUNT_HAS_ACTIVITY" } });
    expect(e!.message).toContain('Akun "Midtrans (dalam penyelesaian)" sudah dipakai');
    expect(e!.message).toContain(c.label);
    expect(e!.message).toContain("Hanya akun BARU khusus payment gateway");
    expect(e!.message).toContain("keputusan CEO #108");
    expect((e!.extra as { traces: { kind: string; count: number }[] }).traces).toEqual([{ kind: c.kind, count: 1 }]);
    // tidak ada efek samping: tak ada baris penanda, tak ada audit penetapan, daftar penampung tetap kosong
    expect(await markers()).toBe(0);
    expect(await audits()).toBe(0);
    expect(await listClearingAccounts(fx.admin)).toEqual([]);
  });

  it("saldo awal ≠ 0 (BANK maupun KAS, sekecil Rp1) ditolak, pesan menyebut nilainya; saldo awal 0 BUKAN jejak", async () => {
    const withBalance = await createFreshAccount("Rekening bersaldo awal", { openingDate: OPENING, openingBalance: 5_000_000n });
    const withBalanceKas = await createFreshAccount("Kas bersaldo awal", { kind: "KAS", openingDate: OPENING, openingBalance: 1n });
    for (const id of [withBalance, withBalanceKas]) {
      const e = await err(designate(id));
      expect(e, id).toMatchObject({ code: "CONFLICT", status: 409, extra: { reason: "CLEARING_ACCOUNT_HAS_ACTIVITY", traces: [{ kind: "OPENING_BALANCE", count: 1 }] } });
      expect(e!.message).toContain("saldo awal tidak nol");
    }
    expect(messageOf(await err(designate(withBalance)))).toMatch(/saldo awal tidak nol \(Rp.5\.000\.000\)/);
    expect(await markers()).toBe(0);
    expect(await audits()).toBe(0);
    // saldo awal 0 (akun baru yang kosong) boleh
    await designate();
    expect(await markers()).toBe(1);
  });

  it("beberapa jenis sekaligus: semuanya disebut berurutan dengan jumlahnya; daftar terstruktur ikut dalam galat; akun fixture bersama (Bank Mandiri) ditolak", async () => {
    const busy = await createFreshAccount("Rekening operasional", { openingDate: OPENING, openingBalance: 5_000_000n });
    await paymentOn(busy); await paymentOn(busy); await entryOn(busy); await transferTo(busy); await statementOn(busy);
    const e = await err(designate(busy));
    expect(e!.message).toContain("sudah dipakai: ada 2 pembayaran invoice, 1 entri kas masuk/keluar, 1 transfer antar akun, saldo awal tidak nol (Rp");
    expect(e!.message).toMatch(/\) dan 1 rekening koran hasil impor\. Hanya akun BARU/);
    expect((e!.extra as { traces: unknown[] }).traces).toEqual([
      { kind: "PAYMENT", count: 2 }, { kind: "CASH_ENTRY", count: 1 }, { kind: "TRANSFER", count: 1 }, { kind: "OPENING_BALANCE", count: 1 }, { kind: "BANK_STATEMENT", count: 1 },
    ]);
    // rekening bank/kas fixture (saldo awal Rp10.000.000 / Rp1.000.000) = rekening operasional: ditolak
    for (const [name, id] of [["Bank Mandiri", fx.bankAcctId], ["Kas Kecil", fx.cashAcctId]] as const) {
      const f = await err(designate(id));
      expect(f, name).toMatchObject({ code: "CONFLICT", status: 409, extra: { reason: "CLEARING_ACCOUNT_HAS_ACTIVITY" } });
      expect(f!.message).toContain(`Akun "${name}" sudah dipakai`);
    }
    expect(await markers()).toBe(0);
    expect(await audits()).toBe(0);
  });

  it("jejak pada akun LAIN tidak menghalangi akun baru (hanya jejak akun itu yang dihitung)", async () => {
    await paymentOn(fx.bankAcctId); await entryOn(fx.cashAcctId); await transferTo(fx.cashAcctId); await statementOn(fx.bankAcctId);
    await designate();
    expect(await markers()).toBe(1);
  });
});

describe("akun baru yang kosong boleh ditandai (KAS maupun BANK); audit penandaan sukses tetap ada", () => {
  it("BANK baru saldo awal 0: ditandai, DTO + penanda + audit lengkap (tepat satu)", async () => {
    expect(await prisma.$transaction((tx) => findAccountTraces(tx, { id: acct, openingBalance: 0n }))).toEqual([]);
    const dto = await designate();
    expect(dto).toMatchObject({ cashAccountId: acct, name: "Midtrans (dalam penyelesaian)", kind: "BANK", isActive: true, openingDate: OPENING, designatedByName: "Admin Uji", usedBy: [] });
    expect(await markers()).toBe(1);
    const rows = await prisma.auditLog.findMany({ where: { action: "integration.clearing-account.designate" } });
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ entityType: "CashAccount", entityId: acct, actorId: fx.admin.userId, summary: 'Akun "Midtrans (dalam penyelesaian)" ditetapkan sebagai akun penampung payment gateway' });
    expect(rows[0]!.after).toEqual({ cashAccountId: acct, name: "Midtrans (dalam penyelesaian)", kind: "BANK", clearingAccount: true });
  });

  it("KAS baru saldo awal 0 juga boleh; dua akun baru ditandai independen", async () => {
    const kas = await createFreshAccount("Kas penampung", { kind: "KAS", openingDate: OPENING });
    await designate(kas);
    await designate();
    expect((await listClearingAccounts(fx.admin)).map((c) => [c.name, c.kind]).sort()).toEqual([["Kas penampung", "KAS"], ["Midtrans (dalam penyelesaian)", "BANK"]]);
    expect(await audits()).toBe(2);
  });
});

describe("urutan pemeriksaan: sudah ditandai → 'sudah ditetapkan'; sesudah dipakai & dicabut → ditolak karena sudah dipakai", () => {
  it("akun yang SUDAH ditandai lalu menerima pembayaran: penetapan ulang tetap dijawab 'sudah ditetapkan' (bukan 'sudah dipakai'); setelah dicabut, penetapan ulang ditolak karena kini berjejak", async () => {
    await designate();
    await paymentOn(acct, { web: true }); // akun penampung memang menerima pembayaran — sah bila invoice asal website (#145 (b))
    const again = await err(designate());
    expect(again).toMatchObject({ code: "CONFLICT", status: 409 });
    expect(again!.message).toContain("sudah ditetapkan sebagai akun penampung payment gateway");
    expect(again!.extra).toBeUndefined();
    await revokeClearingAccount(fx.admin, acct, { reason: "Uji pencabutan sesudah dipakai" });
    expect(await markers()).toBe(0);
    const after = await err(designate());
    expect(after).toMatchObject({ code: "CONFLICT", extra: { reason: "CLEARING_ACCOUNT_HAS_ACTIVITY", traces: [{ kind: "PAYMENT", count: 1 }] } });
    expect(await markers()).toBe(0);
  });

  it("selain Administrator tetap FORBIDDEN (izin diperiksa lebih dulu, tanpa membocorkan jejak akun)", async () => {
    await paymentOn(acct);
    for (const actor of [fx.finance, fx.staff]) expect(await err(designateClearingAccount(actor, { cashAccountId: acct }))).toMatchObject({ code: "FORBIDDEN" });
  });
});

// ───────────────────────────── balapan: jejak yang sedang ditulis ─────────────────────────────
/** Tunggu sampai ada kueri yang BENAR-BENAR menunggu kunci (bukan menebak dengan tidur). `false` bila tidak pernah ada. */
async function sawBlockedQuery(): Promise<boolean> {
  for (let i = 0; i < 200; i++) {
    const r = await prisma.$queryRaw<{ n: bigint }[]>`SELECT count(*)::bigint AS n FROM pg_stat_activity WHERE datname = current_database() AND wait_event_type = 'Lock' AND state = 'active'`;
    if (Number(r[0]!.n) > 0) return true;
    await new Promise((res) => setTimeout(res, 25));
  }
  return false;
}
describe("penandaan serentak dengan penulisan jejak: penandaan menunggu, lalu melihat jejaknya", () => {
  /** Transaksi pencatat yang menahan penulisan jejak (belum commit) sampai `release()`; `written` selesai begitu barisnya tertulis. */
  function writer(write: (tx: Prisma.TransactionClient) => Promise<void>) {
    let release!: () => void;
    const gate = new Promise<void>((r) => { release = r; });
    let written!: () => void;
    const hasWritten = new Promise<void>((r) => { written = r; });
    const done = prisma.$transaction(async (tx) => { await write(tx); written(); await gate; }, { timeout: 30_000, maxWait: 30_000 });
    return { release, hasWritten, done };
  }

  it("entri kas ditulis dengan kunci FOR SHARE (seperti pencatat sungguhan) yang belum commit: penandaan menunggu, lalu ditolak dengan jejak entri kas", async () => {
    const w = writer(async (tx) => {
      await tx.$queryRaw`SELECT id FROM cash_accounts WHERE id = ${acct}::uuid FOR SHARE`;
      await tx.cashEntry.create({ data: { entryDate: new Date(`${D(5)}T00:00:00.000Z`), direction: "IN", amount: 100_000n, cashAccountId: acct, counterAccountId: fx.coa["4-2200"]!, description: "Uji balapan R7-E2", createdById: fx.finance.userId, status: "PENDING" } });
    });
    await w.hasWritten;
    let settled = false;
    const d = designate().then(() => { settled = true; return null; }, (e: AppError) => { settled = true; return e; });
    const blocked = await sawBlockedQuery();
    expect(blocked, "penandaan harus MENUNGGU penulis jejak (kunci akun FOR UPDATE vs FOR SHARE)").toBe(true);
    expect(settled).toBe(false);
    w.release();
    await w.done;
    const e = await d;
    expect(e, "setelah penulis commit, penandaan melihat jejaknya").toMatchObject({ code: "CONFLICT", extra: { reason: "CLEARING_ACCOUNT_HAS_ACTIVITY", traces: [{ kind: "CASH_ENTRY", count: 1 }] } });
    expect(await markers()).toBe(0);
    expect(await audits()).toBe(0);
  });

  it("jejak yang hanya memegang kunci FK (rekening koran, tanpa kunci akun eksplisit) juga ditunggu lalu terlihat", async () => {
    const w = writer(async (tx) => {
      await tx.bankStatement.create({ data: { cashAccountId: acct, periodStart: new Date(`${D(20)}T00:00:00.000Z`), periodEnd: new Date(`${D(15)}T00:00:00.000Z`), openingBalance: 0n, closingBalance: 0n, createdById: fx.finance.userId } });
    });
    await w.hasWritten;
    let settled = false;
    const d = designate().then(() => { settled = true; return null; }, (e: AppError) => { settled = true; return e; });
    const blocked = await sawBlockedQuery();
    expect(blocked, "penandaan harus MENUNGGU penulis baris ber-FK ke akun").toBe(true);
    expect(settled).toBe(false);
    w.release();
    await w.done;
    expect(await d).toMatchObject({ code: "CONFLICT", extra: { reason: "CLEARING_ACCOUNT_HAS_ACTIVITY", traces: [{ kind: "BANK_STATEMENT", count: 1 }] } });
    expect(await markers()).toBe(0);
  });

  it("penandaan lebih dulu commit: penulisan jejak sesudahnya sah (akun penampung memang menerima pembayaran asal website, #145 (b)) dan penanda tetap", async () => {
    await designate();
    await paymentOn(acct, { web: true });
    expect(await markers()).toBe(1);
    expect((await listClearingAccounts(fx.admin))[0]).toMatchObject({ cashAccountId: acct });
  });
});
