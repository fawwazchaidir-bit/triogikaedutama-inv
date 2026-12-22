import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { prisma } from "@/server/db";
import { resetDb, seedFixtures, type Fixtures } from "../helpers/db";
import type { MachineCreds } from "../helpers/machine";
import { GO_LIVE, OPENING, extIdOf, makeCallers, payloadAhead as payload } from "../helpers/participant-payload";
import { createApiClient, getIntegrationReadiness, listApiClients, revokeApiClient, updateApiClient } from "@/server/services/integration-clients";
import { designateClearingAccount, isClearingAccount, listClearingAccounts, revokeClearingAccount } from "@/server/services/integration-clearing-accounts";
import { createFreshAccount } from "../helpers/clearing";
import { reprocessIntegrationException } from "@/server/services/integration-exceptions";
import { listCashAccounts } from "@/server/services/cash-accounts";
import { EXCEPTION_REASONS } from "@/lib/integration/exception-reasons";
import { AppError } from "@/server/errors";

/**
 * R7-C4 (keputusan CEO #108; temuan audit P7-4): akun penerima kredensial integrasi WAJIB akun penampung payment gateway ("Midtrans (dalam penyelesaian)");
 * rekening bank/kas biasa ditolak — saat kredensial disimpan DAN saat pembayaran diproses. Penanda disimpan di tabel integrasi `integration_clearing_accounts`
 * (bukan kolom di `cash_accounts`), hanya Administrator yang menetapkan/mencabutnya, setiap perubahan diaudit, dan penanda tidak dapat dicabut selama kredensial aktif memakainya.
 */
let fx: Fixtures;
let midtrans: string;
let creds: MachineCreds & { id: string; systemUserId: string | null };
const { post } = makeCallers(() => creds);
const err = async (p: Promise<unknown>) => (await p.then(() => null, (e: unknown) => e)) as AppError;
const WRITE = ["participant-payments:write", "participant-payments:read"] as const;
const mk = (over: Record<string, unknown> = {}) => createApiClient(fx.admin, { name: "Web utama — pembayaran peserta", scopes: [...WRITE], goLiveDate: GO_LIVE, ...over });
const audits = (action: string) => prisma.auditLog.findMany({ where: { action }, orderBy: { createdAt: "asc" } });
const markers = () => prisma.$queryRaw<{ cashAccountId: string; designatedById: string }[]>`SELECT "cashAccountId", "designatedById" FROM integration_clearing_accounts ORDER BY "designatedAt"`;
const balanceOf = async (id: string) => (await listCashAccounts(fx.finance)).find((a) => a.id === id)!.balance;
const counts = async () => ({
  customers: await prisma.customer.count({ where: { externalSource: "web-utama" } }), products: await prisma.product.count({ where: { code: { startsWith: "WEB-" } } }),
  invoices: await prisma.invoice.count(), payments: await prisma.payment.count(),
  nextNumber: (await prisma.invoiceNumberSequence.findUniqueOrThrow({ where: { scopeKey: "ALL" } })).nextValue,
});
/** Kredensial "lama": dibuat SEBELUM aturan #108 — akun penerimanya akun bank biasa yang tidak pernah ditetapkan sebagai penampung (disetel langsung di DB). */
async function legacyCredential(accountId: string) {
  const { client, secret } = await mk({ name: "Web lama" });
  await prisma.apiClient.update({ where: { id: client.id }, data: { receivingCashAccountId: accountId } });
  return { keyId: client.keyId, secret, id: client.id, systemUserId: null };
}

beforeEach(async () => {
  await resetDb();
  fx = await seedFixtures({ finance: true, openingDate: OPENING });
  const coa = await prisma.coaAccount.create({ data: { code: "1-1210", name: "Midtrans (dalam penyelesaian)", type: "ASET", manualEntry: false } });
  midtrans = (await prisma.cashAccount.create({
    data: { name: "Midtrans (dalam penyelesaian)", kind: "BANK", coaAccountId: coa.id, openingBalance: 0n, openingDate: new Date(`${OPENING}T00:00:00.000Z`) },
  })).id;
});
afterEach(() => { vi.restoreAllMocks(); });

describe("menetapkan akun penampung (hanya Administrator, diaudit)", () => {
  it("Administrator menetapkan: baris tabel integrasi (SQL langsung), DTO, dan audit integration.clearing-account.designate", async () => {
    expect(await markers()).toEqual([]);
    const dto = await designateClearingAccount(fx.admin, { cashAccountId: midtrans });
    expect(dto).toMatchObject({ cashAccountId: midtrans, name: "Midtrans (dalam penyelesaian)", kind: "BANK", isActive: true, openingDate: OPENING, designatedByName: "Admin Uji", usedBy: [] });
    expect(await markers()).toEqual([{ cashAccountId: midtrans, designatedById: fx.admin.userId }]);
    expect(await isClearingAccount(prisma, midtrans)).toBe(true);
    expect(await isClearingAccount(prisma, fx.bankAcctId)).toBe(false);
    const [a, ...rest] = await audits("integration.clearing-account.designate");
    expect(rest).toHaveLength(0);
    expect(a).toMatchObject({ entityType: "CashAccount", entityId: midtrans, actorId: fx.admin.userId, actorRole: "ADMIN", summary: 'Akun "Midtrans (dalam penyelesaian)" ditetapkan sebagai akun penampung payment gateway' });
    expect(a!.after).toEqual({ cashAccountId: midtrans, name: "Midtrans (dalam penyelesaian)", kind: "BANK", clearingAccount: true });
    expect(await listClearingAccounts(fx.admin)).toHaveLength(1);
  });

  it("selain Administrator ditolak FORBIDDEN untuk melihat, menetapkan, maupun mencabut — tidak ada baris dan tidak ada audit", async () => {
    for (const actor of [fx.finance, fx.staff, fx.staff2]) {
      expect(await err(listClearingAccounts(actor)), "lihat").toMatchObject({ code: "FORBIDDEN" });
      expect(await err(designateClearingAccount(actor, { cashAccountId: midtrans })), "tetapkan").toMatchObject({ code: "FORBIDDEN" });
    }
    expect(await markers()).toEqual([]);
    await designateClearingAccount(fx.admin, { cashAccountId: midtrans });
    for (const actor of [fx.finance, fx.staff]) {
      expect(await err(revokeClearingAccount(actor, midtrans, { reason: "Bukan wewenang saya" })), "cabut").toMatchObject({ code: "FORBIDDEN" });
    }
    expect(await markers()).toHaveLength(1);
    expect(await audits("integration.clearing-account.revoke")).toHaveLength(0);
  });

  it("validasi: akun tidak ada / tidak aktif / bukan uuid / tanpa isian → 422 (galat pada cashAccountId); ditetapkan dua kali → 409; tidak ada baris atau audit yang bocor", async () => {
    const inactive = (await prisma.cashAccount.create({ data: { name: "Akun mati", kind: "KAS", coaAccountId: fx.coa["1-1100"]!, openingBalance: 0n, openingDate: new Date(`${OPENING}T00:00:00.000Z`), isActive: false } })).id;
    for (const raw of [{ cashAccountId: "00000000-0000-4000-8000-000000000000" }, { cashAccountId: inactive }, { cashAccountId: "bukan-uuid" }, {}]) {
      const e = await err(designateClearingAccount(fx.admin, raw));
      expect(e, JSON.stringify(raw)).toMatchObject({ code: "VALIDATION", status: 422 });
      expect(Object.keys(e.fieldErrors ?? {}), JSON.stringify(raw)).toContain("cashAccountId");
    }
    expect(await err(designateClearingAccount(fx.admin, null)), "tanpa badan").toMatchObject({ code: "VALIDATION", status: 422 });
    expect(await markers()).toEqual([]);
    expect(await audits("integration.clearing-account.designate")).toHaveLength(0);
    await designateClearingAccount(fx.admin, { cashAccountId: midtrans });
    expect(await err(designateClearingAccount(fx.admin, { cashAccountId: midtrans }))).toMatchObject({ code: "CONFLICT", status: 409 });
    expect(await markers()).toHaveLength(1);
    expect(await audits("integration.clearing-account.designate")).toHaveLength(1);
  });

  it("dua penetapan SERENTAK untuk akun yang sama: tepat satu berhasil, yang lain 409; satu baris, satu audit", async () => {
    const r = await Promise.all([1, 2, 3].map(() => designateClearingAccount(fx.admin, { cashAccountId: midtrans }).then(() => "ok", (e: AppError) => e.code)));
    expect(r.filter((x) => x === "ok")).toHaveLength(1);
    expect(r.filter((x) => x === "CONFLICT")).toHaveLength(2);
    expect(await markers()).toHaveLength(1);
    expect(await audits("integration.clearing-account.designate")).toHaveLength(1);
  });

  it("struktur DB: akun/pengguna yang dirujuk penanda tidak dapat dihapus (FK RESTRICT); satu baris per akun (kunci utama); tabel kas lama tidak punya kolom baru", async () => {
    await designateClearingAccount(fx.admin, { cashAccountId: midtrans });
    await expect(prisma.$executeRaw`DELETE FROM cash_accounts WHERE id = ${midtrans}::uuid`).rejects.toThrow();
    await expect(prisma.$executeRaw`DELETE FROM users WHERE id = ${fx.admin.userId}::uuid`).rejects.toThrow();
    await expect(prisma.$executeRaw`INSERT INTO integration_clearing_accounts ("cashAccountId", "designatedById") VALUES (${midtrans}::uuid, ${fx.admin.userId}::uuid)`).rejects.toThrow();
    const cols = await prisma.$queryRaw<{ column_name: string }[]>`SELECT column_name FROM information_schema.columns WHERE table_name = 'cash_accounts'`;
    expect(cols.map((c) => c.column_name).filter((n) => /clear|gateway|penampung/i.test(n))).toEqual([]);
  });
});

describe("menyimpan kredensial: akun penerima wajib akun penampung", () => {
  it("rekening BANK dan KAS biasa ditolak saat kredensial dibuat (422, galat pada receivingCashAccountId, pesan menyebut #108); tak ada kredensial/pengguna sistem tersisa", async () => {
    for (const [name, id] of [["Bank Mandiri", fx.bankAcctId], ["Kas Kecil", fx.cashAcctId]] as const) {
      const e = await err(mk({ receivingCashAccountId: id }));
      expect(e, name).toMatchObject({ code: "VALIDATION", status: 422, fieldErrors: { receivingCashAccountId: "Bukan akun penampung payment gateway" } });
      expect(e.message).toContain(`Akun "${name}" bukan akun penampung payment gateway`);
      expect(e.message).toContain("rekening bank biasa ditolak (keputusan CEO #108)");
    }
    expect(await prisma.apiClient.count()).toBe(0);
    expect(await prisma.user.count({ where: { isSystem: true } })).toBe(0);
    expect(await audits("integration.client.create")).toHaveLength(0);
  });

  it("akun penampung diterima saat dibuat dan saat diubah; mengganti ke rekening biasa ditolak dan akun tersimpan TIDAK berubah", async () => {
    await designateClearingAccount(fx.admin, { cashAccountId: midtrans });
    const { client } = await mk({ receivingCashAccountId: midtrans });
    expect(client).toMatchObject({ receivingCashAccountId: midtrans, receivingCashAccountName: "Midtrans (dalam penyelesaian)" });
    const e = await err(updateApiClient(fx.admin, client.id, { receivingCashAccountId: fx.bankAcctId }));
    expect(e).toMatchObject({ code: "VALIDATION", fieldErrors: { receivingCashAccountId: "Bukan akun penampung payment gateway" } });
    expect((await prisma.apiClient.findUniqueOrThrow({ where: { id: client.id } })).receivingCashAccountId).toBe(midtrans);
    expect(await audits("integration.client.update")).toHaveLength(0);
  });

  it("kredensial LAMA beralamat bank biasa: mengubah go-live ikut ditolak (pengaturan penerimaan diperiksa ulang), tetapi mengubah batas laju/nama tidak dipersoalkan; mengosongkan akun diizinkan", async () => {
    const old = await legacyCredential(fx.bankAcctId);
    expect(await err(updateApiClient(fx.admin, old.id, { goLiveDate: "2026-12-30" }))).toMatchObject({ code: "VALIDATION", fieldErrors: { receivingCashAccountId: "Bukan akun penampung payment gateway" } });
    expect(await updateApiClient(fx.admin, old.id, { rateLimitPerMinute: 60 })).toMatchObject({ rateLimitPerMinute: 60, receivingCashAccountName: "Bank Mandiri" });
    expect(await updateApiClient(fx.admin, old.id, { receivingCashAccountId: null })).toMatchObject({ receivingCashAccountId: null });
  });

  it("akun penampung yang dinonaktifkan tidak dapat dipilih (pesan 'tidak aktif', bukan 'bukan penampung')", async () => {
    await designateClearingAccount(fx.admin, { cashAccountId: midtrans });
    await prisma.cashAccount.update({ where: { id: midtrans }, data: { isActive: false } });
    const e = await err(mk({ receivingCashAccountId: midtrans }));
    expect(e).toMatchObject({ code: "VALIDATION" });
    expect(e.message).toBe("Akun kas/bank tidak aktif.");
  });
});

describe("mencabut penanda: tidak selama dipakai kredensial aktif", () => {
  it("dipakai kredensial aktif → 409 CLEARING_ACCOUNT_IN_USE (nama kredensial disebut); baris tetap; tanpa audit pencabutan", async () => {
    await designateClearingAccount(fx.admin, { cashAccountId: midtrans });
    await mk({ receivingCashAccountId: midtrans });
    const e = await err(revokeClearingAccount(fx.admin, midtrans, { reason: "Ingin dicabut" }));
    expect(e).toMatchObject({ code: "CONFLICT", status: 409, extra: { reason: "CLEARING_ACCOUNT_IN_USE", credentials: ["Web utama — pembayaran peserta"] } });
    expect(e.message).toContain("masih dipakai kredensial aktif");
    expect((await markers()).map((m) => m.cashAccountId)).toEqual([midtrans]);
    expect(await audits("integration.clearing-account.revoke")).toHaveLength(0);
    expect((await listClearingAccounts(fx.admin))[0]!.usedBy.map((u) => u.name)).toEqual(["Web utama — pembayaran peserta"]);
  });

  it("alasan wajib (≥ 5 karakter); tidak ada penanda → 404; setelah kredensial DICABUT penanda boleh dicabut dan jejaknya (alasan + keadaan sebelum) tercatat; sesudahnya akun ditolak lagi", async () => {
    await designateClearingAccount(fx.admin, { cashAccountId: midtrans });
    const { client } = await mk({ receivingCashAccountId: midtrans });
    expect(await err(revokeClearingAccount(fx.admin, midtrans, {}))).toMatchObject({ code: "VALIDATION", fieldErrors: { reason: expect.any(String) } });
    expect(await err(revokeClearingAccount(fx.admin, midtrans, { reason: "x" }))).toMatchObject({ code: "VALIDATION" });
    expect(await err(revokeClearingAccount(fx.admin, fx.bankAcctId, { reason: "Tidak pernah ditetapkan" }))).toMatchObject({ code: "NOT_FOUND" });

    await revokeApiClient(fx.admin, client.id, { reason: "Diganti kredensial lain (uji)" });
    await revokeClearingAccount(fx.admin, midtrans, { reason: "Akun diganti akun penampung baru" });
    expect(await markers()).toEqual([]);
    const [a] = await audits("integration.clearing-account.revoke");
    expect(a).toMatchObject({ entityId: midtrans, actorId: fx.admin.userId, reason: "Akun diganti akun penampung baru" });
    expect(a!.before).toEqual({ cashAccountId: midtrans, name: "Midtrans (dalam penyelesaian)", clearingAccount: true });
    expect(await err(mk({ receivingCashAccountId: midtrans }))).toMatchObject({ code: "VALIDATION", fieldErrors: { receivingCashAccountId: "Bukan akun penampung payment gateway" } });
  });

  it("kredensial dialihkan ke akun penampung LAIN → penanda akun pertama boleh dicabut", async () => {
    const coa = await prisma.coaAccount.create({ data: { code: "1-1211", name: "Midtrans cadangan", type: "ASET", manualEntry: false } });
    const second = (await prisma.cashAccount.create({ data: { name: "Midtrans cadangan", kind: "BANK", coaAccountId: coa.id, openingBalance: 0n, openingDate: new Date(`${OPENING}T00:00:00.000Z`) } })).id;
    await designateClearingAccount(fx.admin, { cashAccountId: midtrans });
    await designateClearingAccount(fx.admin, { cashAccountId: second });
    const { client } = await mk({ receivingCashAccountId: midtrans });
    expect(await err(revokeClearingAccount(fx.admin, midtrans, { reason: "Ganti akun penampung" }))).toMatchObject({ code: "CONFLICT" });
    await updateApiClient(fx.admin, client.id, { receivingCashAccountId: second });
    await revokeClearingAccount(fx.admin, midtrans, { reason: "Ganti akun penampung" });
    expect((await markers()).map((m) => m.cashAccountId)).toEqual([second]);
  });

  it("pencabutan dan penyimpanan kredensial SERENTAK (berulang): tepat salah satu yang kalah; tidak pernah ada kredensial aktif beralamat akun tanpa penanda", async () => {
    for (let round = 0; round < 8; round++) {
      await prisma.apiClient.updateMany({ data: { receivingCashAccountId: null } });
      await prisma.apiClient.deleteMany({ where: { receivingCashAccountId: null, isActive: false } });
      await prisma.integrationClearingAccount.deleteMany({});
      await designateClearingAccount(fx.admin, { cashAccountId: midtrans });
      const [rev, save] = await Promise.all([
        revokeClearingAccount(fx.admin, midtrans, { reason: `Balapan ronde ${round}` }).then(() => "ok", (e: AppError) => e.code),
        mk({ name: `Web balapan ${round}`, receivingCashAccountId: midtrans }).then(() => "ok", (e: AppError) => e.code),
      ]);
      expect([rev, save].filter((x) => x === "ok"), `ronde ${round}: ${rev}/${save}`).toHaveLength(1);
      expect(rev === "ok" ? save : rev).toMatch(/^(VALIDATION|CONFLICT)$/);
      const dangling = await prisma.$queryRaw<{ n: bigint }[]>`
        SELECT COUNT(*)::bigint AS n FROM api_clients c WHERE c."isActive" AND c."receivingCashAccountId" IS NOT NULL
           AND NOT EXISTS (SELECT 1 FROM integration_clearing_accounts m WHERE m."cashAccountId" = c."receivingCashAccountId")`;
      expect(Number(dangling[0]!.n), `ronde ${round}`).toBe(0);
      await prisma.apiClient.updateMany({ data: { isActive: false, receivingCashAccountId: null } });
    }
  });
});

describe("memproses pembayaran: kredensial lama yang akunnya bukan penampung ditolak ke kotak Pengecualian", () => {
  it("POST → 409 ACCOUNT_NOT_CONFIGURED (pesan menyebut #108), masuk kotak Pengecualian OPEN; tidak ada invoice/pembayaran/pelanggan/produk/nomor; saldo bank tidak bergerak", async () => {
    creds = await legacyCredential(fx.bankAcctId);
    const before = await counts();
    const bankBefore = await balanceOf(fx.bankAcctId);
    const p = payload();
    const r = await post(p);
    expect(r.status, JSON.stringify(r.body)).toBe(409);
    expect(r.body.error).toMatchObject({ code: "CONFLICT", reason: "ACCOUNT_NOT_CONFIGURED" });
    expect(r.body.error?.message).toContain('Akun "Bank Mandiri" bukan akun penampung payment gateway');
    expect(r.body.error?.message).toContain("keputusan CEO #108");
    expect(await counts()).toEqual(before);
    expect(await balanceOf(fx.bankAcctId)).toBe(bankBefore);
    const [ev, ...rest] = await prisma.integrationEvent.findMany({ where: { externalId: extIdOf(p) } });
    expect(rest).toHaveLength(0);
    expect(ev).toMatchObject({ status: "OPEN", reason: "ACCOUNT_NOT_CONFIGURED", clientId: creds.id, invoiceId: null, attempts: 1 });
    expect(ev!.message).toContain("bukan akun penampung payment gateway");
  });

  it("Administrator menetapkan akun itu sebagai penampung → Finance menekan Proses ulang → 201 tercatat di akun tersebut; baris Pengecualian RESOLVED; saldo akun = nominal DP (hitung tangan 1.000.000)", async () => {
    // R7-E2: hanya akun BARU yang kosong yang dapat ditandai, jadi "akun lama" kredensial ini adalah rekening baru bersaldo awal 0 yang belum pernah dipakai
    // (rekening berjejak seperti Bank Mandiri ditolak; lihat integration-clearing-fresh-account.test.ts).
    const legacyAcct = await createFreshAccount(fx, "Rekening lama kosong", { openingDate: OPENING });
    creds = await legacyCredential(legacyAcct);
    const p = payload();
    expect((await post(p)).status).toBe(409);
    const ev = (await prisma.integrationEvent.findFirstOrThrow({ where: { externalId: extIdOf(p) } }));
    // Finance TIDAK dapat menetapkan penanda; Proses ulang sebelum penanda ada ditolak lagi dengan alasan yang sama
    expect(await err(reprocessIntegrationException(fx.finance, ev.id, {}))).toMatchObject({ status: 409, extra: { reason: "ACCOUNT_NOT_CONFIGURED" } });
    await designateClearingAccount(fx.admin, { cashAccountId: legacyAcct });
    const acctBefore = await balanceOf(legacyAcct);
    await reprocessIntegrationException(fx.finance, ev.id, {});
    expect(await prisma.integrationEvent.findUniqueOrThrow({ where: { id: ev.id } })).toMatchObject({ status: "RESOLVED" });
    const pay = await prisma.payment.findFirstOrThrow({ where: { externalRef: extIdOf(p) } });
    expect(pay).toMatchObject({ cashAccountId: legacyAcct, amount: 1_000_000n });
    expect(await balanceOf(legacyAcct)).toBe(acctBefore + 1_000_000);
  });

  it("kredensial dengan akun penampung → 201 dan pembayaran dicatat ke akun penampung; saldo penampung = DP, saldo bank biasa tidak berubah (pencairan ke bank = Transfer oleh Finance)", async () => {
    await designateClearingAccount(fx.admin, { cashAccountId: midtrans });
    const { client, secret } = await mk({ receivingCashAccountId: midtrans });
    creds = { keyId: client.keyId, secret, id: client.id, systemUserId: null };
    const bankBefore = await balanceOf(fx.bankAcctId);
    const p = payload();
    const r = await post(p);
    expect(r.status, JSON.stringify(r.body)).toBe(201);
    expect(await prisma.payment.findFirstOrThrow({ where: { externalRef: extIdOf(p) } })).toMatchObject({ cashAccountId: midtrans, amount: 1_000_000n });
    expect(await balanceOf(midtrans)).toBe(1_000_000);
    expect(await balanceOf(fx.bankAcctId)).toBe(bankBefore);
  });

  it("penanda hilang di luar jalur layanan (SQL langsung) sesudah kredensial tersimpan → POST berikutnya ditolak; kiriman ulang pembayaran yang SUDAH tercatat tetap 200 (dedupe mendahului pra-cek)", async () => {
    await designateClearingAccount(fx.admin, { cashAccountId: midtrans });
    const { client, secret } = await mk({ receivingCashAccountId: midtrans });
    creds = { keyId: client.keyId, secret, id: client.id, systemUserId: null };
    const first = payload();
    expect((await post(first)).status).toBe(201);
    await prisma.$executeRaw`DELETE FROM integration_clearing_accounts WHERE "cashAccountId" = ${midtrans}::uuid`;
    const again = await post(first);
    expect(again.status, "kiriman ulang pembayaran yang sudah tercatat").toBe(200);
    const second = payload();
    const r = await post(second);
    expect(r.status).toBe(409);
    expect(r.body.error).toMatchObject({ reason: "ACCOUNT_NOT_CONFIGURED" });
    expect(await prisma.payment.count()).toBe(1);
    expect(await prisma.integrationEvent.count({ where: { externalId: extIdOf(second), status: "OPEN" } })).toBe(1);
  });

  it("katalog alasan ACCOUNT_NOT_CONFIGURED menjelaskan akun penampung (penyebab & perbaikan) dan tetap dapat diproses ulang di FMS; jumlah katalog tidak bertambah", async () => {
    const r = EXCEPTION_REASONS.ACCOUNT_NOT_CONFIGURED;
    expect(r.cause).toContain("akun penampung payment gateway");
    expect(r.cause).toContain("#108");
    expect(r.fix).toContain("Akun penampung payment gateway");
    expect(r.fixableInFms).toBe(true);
    expect(Object.keys(EXCEPTION_REASONS)).toHaveLength(18);
  });
});

describe("kesiapan: butir 'akun penerima = akun penampung'", () => {
  it("ditetapkan → siap; penanda dicabut lewat SQL (keadaan basi) → butir tidak siap dan menyebut ACCOUNT_NOT_CONFIGURED; dihitung di server hanya untuk Administrator", async () => {
    await designateClearingAccount(fx.admin, { cashAccountId: midtrans });
    const { client } = await mk({ receivingCashAccountId: midtrans });
    const item = async () => (await getIntegrationReadiness(fx.admin, await listApiClients(fx.admin)))[client.id]!.find((i) => i.id === "clearing")!;
    expect(await item()).toMatchObject({ ok: true, label: "Akun penerima = akun penampung payment gateway" });
    await prisma.$executeRaw`DELETE FROM integration_clearing_accounts WHERE "cashAccountId" = ${midtrans}::uuid`;
    const stale = await item();
    expect(stale.ok).toBe(false);
    expect(stale.detail).toContain("ACCOUNT_NOT_CONFIGURED");
    expect(await err(getIntegrationReadiness(fx.finance, await listApiClients(fx.admin)))).toMatchObject({ code: "FORBIDDEN" });
  });
});
