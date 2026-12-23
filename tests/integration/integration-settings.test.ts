import { beforeEach, describe, expect, it } from "vitest";
import { prisma } from "@/server/db";
import { resetDb, seedFixtures, type Fixtures } from "../helpers/db";
import { lockBooksThrough } from "../helpers/lock";
import {
  createApiClient, getIntegrationReadiness, listApiClients, revokeApiClient, updateApiClient, type ApiClientDto,
} from "@/server/services/integration-clients";
import { createClearingCoa, createFreshAccount, markClearing } from "../helpers/clearing";
import { newKeyId } from "@/server/integration/secrets";
import { AppError } from "@/server/errors";

/**
 * Pengaturan kredensial integrasi: akun penerima pembayaran + tanggal go-live (validasi, audit, pengguna sistem, kesiapan) dan
 * PATCH parsial yang tidak boleh mereset field lain (bug lama: nilai bawaan zod ikut diterapkan pada `.partial()`).
 */
let fx: Fixtures;
let midtransId: string; // akun BANK "Midtrans (dalam penyelesaian)", saldo awal 2026-01-01
const day = (s: string) => new Date(`${s}T00:00:00.000Z`);
const err = async (p: Promise<unknown>) => (await p.then(() => null, (e: unknown) => e)) as AppError;

beforeEach(async () => {
  await resetDb();
  fx = await seedFixtures({ finance: true, openingDate: "2026-01-01" });
  const coa = await prisma.coaAccount.create({ data: { code: "1-1210", name: "Midtrans (dalam penyelesaian)", type: "ASET", manualEntry: false } });
  midtransId = (await prisma.cashAccount.create({ data: { name: "Midtrans (dalam penyelesaian)", kind: "BANK", coaAccountId: coa.id, openingBalance: 0n, openingDate: day("2026-01-01") } })).id;
  await markClearing(fx.admin, midtransId); // akun penerima wajib akun penampung payment gateway (#108)
});

const WRITE = ["participant-payments:write", "participant-payments:read"] as const;
const mk = (over: Record<string, unknown> = {}) => createApiClient(fx.admin, { name: "Web utama — pembayaran peserta", scopes: [...WRITE], ...over });
const row = (id: string) => prisma.apiClient.findUniqueOrThrow({ where: { id } });
const audit = (action: string, entityId: string) => prisma.auditLog.findFirstOrThrow({ where: { action, entityId }, orderBy: { createdAt: "desc" } });
/** Tunggu sampai ada kueri yang BENAR-BENAR menunggu kunci (bukan menebak dengan tidur): untuk menyusun balapan secara deterministik. */
async function waitForBlockedQuery(): Promise<void> {
  for (let i = 0; i < 200; i++) {
    const r = await prisma.$queryRaw<{ n: bigint }[]>`SELECT count(*)::bigint AS n FROM pg_stat_activity WHERE datname = current_database() AND wait_event_type = 'Lock' AND state = 'active'`;
    if (Number(r[0]!.n) > 0) return;
    await new Promise((res) => setTimeout(res, 25));
  }
  throw new Error("tidak ada kueri yang menunggu kunci");
}
/** Kredensial "lama": dibuat sebelum fitur ini (tanpa pengguna sistem, tanpa pengaturan penerimaan). */
const legacyClient = (over: Record<string, unknown> = {}) =>
  prisma.apiClient.create({ data: { keyId: newKeyId(), name: "Klien lama", scopes: [...WRITE], createdById: fx.admin.userId, ...over } });

describe("pembuatan dengan pengaturan penerimaan", () => {
  it("menyimpan akun penerima & go-live; DTO memuat nama akun dan tanggal sebagai teks; audit memuat isi + nama akun", async () => {
    const { client } = await mk({ receivingCashAccountId: midtransId, goLiveDate: "2026-12-20" });
    expect(client).toMatchObject({ receivingCashAccountId: midtransId, receivingCashAccountName: "Midtrans (dalam penyelesaian)", goLiveDate: "2026-12-20" });
    expect(await row(client.id)).toMatchObject({ receivingCashAccountId: midtransId, goLiveDate: day("2026-12-20") });
    const a = await audit("integration.client.create", client.id);
    expect(a.after).toMatchObject({ receivingCashAccountId: midtransId, receivingCashAccountName: "Midtrans (dalam penyelesaian)", goLiveDate: "2026-12-20" });
    // daftar mengembalikan hal yang sama
    expect((await listApiClients(fx.admin)).find((c) => c.id === client.id)).toMatchObject({ receivingCashAccountName: "Midtrans (dalam penyelesaian)", goLiveDate: "2026-12-20" });
  });

  it("tanpa pengaturan → null (tetap valid); null eksplisit sama dengan tidak diisi", async () => {
    const a = (await mk()).client;
    const b = (await mk({ name: "Klien tanpa akun", receivingCashAccountId: null, goLiveDate: null })).client;
    for (const c of [a, b]) expect(c).toMatchObject({ receivingCashAccountId: null, receivingCashAccountName: null, goLiveDate: null });
  });

  it("pengguna sistem dibuat bersama kredensial (FINANCE, tanpa login) — termasuk saat pengaturan penerimaan ikut diisi", async () => {
    const { client } = await mk({ receivingCashAccountId: midtransId, goLiveDate: "2026-12-20" });
    const c = await row(client.id);
    const u = await prisma.user.findUniqueOrThrow({ where: { id: c.systemUserId! } });
    expect(u).toMatchObject({ email: `api:${c.keyId}`, role: "FINANCE", isSystem: true, isActive: true, name: "Integrasi: Web utama — pembayaran peserta" });
  });

  it("validasi saat membuat: akun tidak ada / tidak aktif / saldo awal tidak lebih awal dari go-live / tanggal rusak → 422 dan tidak ada kredensial atau pengguna sistem tersisa", async () => {
    const inactive = (await prisma.cashAccount.create({ data: { name: "Akun lama", kind: "KAS", coaAccountId: fx.coa["1-1100"]!, openingBalance: 0n, openingDate: day("2026-01-01"), isActive: false } })).id;
    const cases: [Record<string, unknown>, string][] = [
      [{ receivingCashAccountId: "00000000-0000-4000-8000-000000000000" }, "receivingCashAccountId"],
      [{ receivingCashAccountId: inactive }, "receivingCashAccountId"],
      [{ receivingCashAccountId: "bukan-uuid" }, "receivingCashAccountId"],
      [{ receivingCashAccountId: midtransId, goLiveDate: "2026-01-01" }, "goLiveDate"], // saldo awal == go-live → ditolak (ketat)
      [{ receivingCashAccountId: midtransId, goLiveDate: "2025-12-31" }, "goLiveDate"],
      [{ goLiveDate: "2026-02-30" }, "goLiveDate"],
      [{ goLiveDate: "20-12-2026" }, "goLiveDate"],
      [{ goLiveDate: "1999-12-31" }, "goLiveDate"],
    ];
    for (const [over, field] of cases) {
      const e = await err(mk(over));
      expect(e, JSON.stringify(over)).toMatchObject({ code: "VALIDATION", status: 422 });
      expect(Object.keys(e.fieldErrors ?? {}), JSON.stringify(over)).toContain(field);
    }
    expect(await prisma.apiClient.count()).toBe(0);
    expect(await prisma.user.count({ where: { isSystem: true } })).toBe(0);
  });

  it("[#108] akun kas/bank BIASA ditolak (422, galat pada receivingCashAccountId); setelah Administrator menetapkannya sebagai akun penampung — BANK maupun KAS — diterima; saldo awal sehari sebelum go-live lolos (batas ketat)", async () => {
    for (const [name, id] of [["Kas Kecil", fx.cashAcctId], ["Bank Mandiri", fx.bankAcctId]] as const) {
      const e = await err(mk({ name: `Klien ${name}`, receivingCashAccountId: id, goLiveDate: "2026-01-02" }));
      expect(e, name).toMatchObject({ code: "VALIDATION", status: 422 });
      expect(Object.keys(e.fieldErrors ?? {})).toEqual(["receivingCashAccountId"]);
      expect(e.message).toContain(`"${name}" bukan akun penampung payment gateway`);
      expect(e.message).toContain("#108");
    }
    expect(await prisma.apiClient.count()).toBe(0);
    expect(await prisma.user.count({ where: { isSystem: true } })).toBe(0);
    // R7-E2: yang dapat ditandai hanya akun BARU yang kosong (rekening fixture bersaldo awal ≠ 0 ditolak) — KAS dan BANK baru, saldo awal 0 sehari sebelum go-live
    const newKas = await createFreshAccount("Kas penampung baru", { kind: "KAS", openingDate: "2026-01-01" });
    const newBank = await createFreshAccount("Bank penampung baru", { kind: "BANK", openingDate: "2026-01-01" });
    await markClearing(fx.admin, newKas);
    await markClearing(fx.admin, newBank);
    expect((await mk({ receivingCashAccountId: newKas, goLiveDate: "2026-01-02" })).client.receivingCashAccountName).toBe("Kas penampung baru");
    expect((await mk({ name: "Klien bank", receivingCashAccountId: newBank, goLiveDate: "2026-01-02" })).client.receivingCashAccountName).toBe("Bank penampung baru");
  });
});

describe("pembaruan: field baru", () => {
  it("mengisi akun & go-live → tersimpan, audit before/after hanya field yang berubah (tanggal teks ISO + nama akun)", async () => {
    const { client } = await mk();
    const out = await updateApiClient(fx.admin, client.id, { receivingCashAccountId: midtransId, goLiveDate: "2026-12-20" });
    expect(out).toMatchObject({ receivingCashAccountId: midtransId, receivingCashAccountName: "Midtrans (dalam penyelesaian)", goLiveDate: "2026-12-20" });
    const a = await audit("integration.client.update", client.id);
    expect(a.before).toEqual({ receivingCashAccountId: null, receivingCashAccountName: null, goLiveDate: null });
    expect(a.after).toEqual({ receivingCashAccountId: midtransId, receivingCashAccountName: "Midtrans (dalam penyelesaian)", goLiveDate: "2026-12-20" });
    expect(a.summary).toContain("receivingCashAccountId");

    // hanya go-live yang berubah → audit tidak memuat akun
    await updateApiClient(fx.admin, client.id, { goLiveDate: "2026-12-25" });
    const b = await audit("integration.client.update", client.id);
    expect(b.before).toEqual({ goLiveDate: "2026-12-20" });
    expect(b.after).toEqual({ goLiveDate: "2026-12-25" });
  });

  it("null MENGHAPUS pengaturan; undefined tidak mengubah; mengirim nilai yang sama tidak membuat audit baru", async () => {
    const { client } = await mk({ receivingCashAccountId: midtransId, goLiveDate: "2026-12-20" });
    const noop = await updateApiClient(fx.admin, client.id, { receivingCashAccountId: midtransId, goLiveDate: "2026-12-20" });
    expect(noop.goLiveDate).toBe("2026-12-20");
    expect(await prisma.auditLog.count({ where: { action: "integration.client.update", entityId: client.id } })).toBe(0);

    expect(await updateApiClient(fx.admin, client.id, { goLiveDate: null })).toMatchObject({ goLiveDate: null, receivingCashAccountId: midtransId });
    expect(await updateApiClient(fx.admin, client.id, { receivingCashAccountId: null })).toMatchObject({ goLiveDate: null, receivingCashAccountId: null, receivingCashAccountName: null });
    const a = await audit("integration.client.update", client.id);
    expect(a.before).toMatchObject({ receivingCashAccountId: midtransId, receivingCashAccountName: "Midtrans (dalam penyelesaian)" });
    expect(a.after).toMatchObject({ receivingCashAccountId: null, receivingCashAccountName: null });
  });

  it("go-live STRICT setelah saldo awal akun: mengubah salah satunya dicek terhadap pasangan yang sudah tersimpan", async () => {
    const { client } = await mk({ receivingCashAccountId: midtransId, goLiveDate: "2026-12-20" });
    // hanya go-live berubah ke tanggal ≤ saldo awal akun tersimpan
    for (const d of ["2026-01-01", "2025-06-01"]) {
      const e = await err(updateApiClient(fx.admin, client.id, { goLiveDate: d }));
      expect(e, d).toMatchObject({ code: "VALIDATION" });
      expect(Object.keys(e.fieldErrors ?? {})).toContain("goLiveDate");
    }
    expect((await row(client.id)).goLiveDate).toEqual(day("2026-12-20"));

    // hanya akun berubah ke akun dengan saldo awal ≥ go-live tersimpan
    const late = (await prisma.cashAccount.create({ data: { name: "Akun baru", kind: "BANK", coaAccountId: await createClearingCoa("Akun baru"), openingBalance: 0n, openingDate: day("2026-12-20") } })).id; // R7-F4: akun penampung wajib akun bagan khusus
    await markClearing(fx.admin, late); // penampung → yang menolak murni soal saldo awal vs go-live
    const e2 = await err(updateApiClient(fx.admin, client.id, { receivingCashAccountId: late }));
    expect(e2).toMatchObject({ code: "VALIDATION" });
    expect(Object.keys(e2.fieldErrors ?? {})).toContain("receivingCashAccountId");
    expect((await row(client.id)).receivingCashAccountId).toBe(midtransId);

    // akun + go-live diganti bersamaan ke pasangan yang sah
    expect(await updateApiClient(fx.admin, client.id, { receivingCashAccountId: late, goLiveDate: "2026-12-21" })).toMatchObject({ receivingCashAccountName: "Akun baru", goLiveDate: "2026-12-21" });
  });

  it("akun yang baru dipilih harus ada & aktif; akun yang sudah tersimpan lalu dinonaktifkan tidak menghalangi suntingan lain", async () => {
    const { client } = await mk({ receivingCashAccountId: midtransId, goLiveDate: "2026-12-20" });
    expect(await err(updateApiClient(fx.admin, client.id, { receivingCashAccountId: "00000000-0000-4000-8000-000000000000" }))).toMatchObject({ code: "VALIDATION" });
    const inactive = (await prisma.cashAccount.create({ data: { name: "Akun mati", kind: "KAS", coaAccountId: fx.coa["1-1100"]!, openingBalance: 0n, openingDate: day("2026-01-01"), isActive: false } })).id;
    expect(await err(updateApiClient(fx.admin, client.id, { receivingCashAccountId: inactive }))).toMatchObject({ code: "VALIDATION" });

    await prisma.cashAccount.update({ where: { id: midtransId }, data: { isActive: false } });
    // UI selalu mengirim formulir lengkap: akun tidak berubah → tidak dipersoalkan di sini (kesiapan yang menandainya)
    const out = await updateApiClient(fx.admin, client.id, { receivingCashAccountId: midtransId, rateLimitPerMinute: 60 });
    expect(out).toMatchObject({ rateLimitPerMinute: 60, receivingCashAccountId: midtransId });
  });

  it("suntingan yang TIDAK menyentuh akun/go-live tidak divalidasi ulang: saldo awal akun yang kemudian dimundurkan melewati go-live tidak menghalangi mengubah batas laju atau nama (kesiapan yang menandainya); mengubah go-live tetap diperiksa", async () => {
    const { client } = await mk({ receivingCashAccountId: midtransId, goLiveDate: "2026-12-20" });
    await prisma.cashAccount.update({ where: { id: midtransId }, data: { openingDate: day("2026-12-25") } }); // keadaan basi: saldo awal ≥ go-live
    // formulir lengkap (akun & go-live sama dengan yang tersimpan) + batas laju baru → sah
    expect(await updateApiClient(fx.admin, client.id, { receivingCashAccountId: midtransId, goLiveDate: "2026-12-20", rateLimitPerMinute: 60 })).toMatchObject({ rateLimitPerMinute: 60 });
    expect(await updateApiClient(fx.admin, client.id, { name: "Nama baru klien web" })).toMatchObject({ name: "Nama baru klien web" });
    // go-live DIUBAH → pasangan dengan akun tersimpan diperiksa lagi: 2026-12-21 masih ≤ saldo awal 2026-12-25 → ditolak
    const e = await err(updateApiClient(fx.admin, client.id, { goLiveDate: "2026-12-21" }));
    expect(e).toMatchObject({ code: "VALIDATION" });
    expect(Object.keys(e.fieldErrors ?? {})).toContain("goLiveDate");
    expect(await updateApiClient(fx.admin, client.id, { goLiveDate: "2026-12-26" })).toMatchObject({ goLiveDate: "2026-12-26" });
  });

  it("akun yang baru dipilih dikunci FOR SHARE selama validasi: pemilihan MENUNGGU pihak yang sedang mengubah akun itu (nonaktivasi bersamaan tidak lolos)", async () => {
    const { client } = await mk({ goLiveDate: "2026-12-20" });
    // FOR NO KEY UPDATE bertabrakan dengan FOR SHARE milik shareLockCashAccount, tetapi TIDAK dengan FOR KEY SHARE milik pemeriksaan FK saat menyimpan —
    // jadi menunggu di sini membuktikan kunci akun diambil secara eksplisit, bukan kebetulan tertahan di langkah lain.
    let release!: () => void;
    const gate = new Promise<void>((r) => { release = r; });
    let held!: () => void;
    const holding = new Promise<void>((r) => { held = r; });
    const holder = prisma.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT id FROM cash_accounts WHERE id = ${midtransId}::uuid FOR NO KEY UPDATE`;
      held();
      await gate;
    }, { timeout: 30_000 });
    await holding;
    const pending = updateApiClient(fx.admin, client.id, { receivingCashAccountId: midtransId });
    await waitForBlockedQuery();
    expect((await row(client.id)).receivingCashAccountId, "belum tersimpan selama akun dikunci pihak lain").toBeNull();
    release();
    await holder;
    expect(await pending).toMatchObject({ receivingCashAccountId: midtransId });
    expect((await row(client.id)).receivingCashAccountId).toBe(midtransId);
  });

  it("kredensial yang sudah dicabut tidak dapat diubah (termasuk pengaturan penerimaan)", async () => {
    const { client } = await mk({ receivingCashAccountId: midtransId, goLiveDate: "2026-12-20" });
    await revokeApiClient(fx.admin, client.id, { reason: "Rahasia bocor (uji)" });
    expect(await err(updateApiClient(fx.admin, client.id, { goLiveDate: null }))).toMatchObject({ code: "CONFLICT" });
    // pengaturan tetap tercatat sebagai riwayat
    expect(await row(client.id)).toMatchObject({ receivingCashAccountId: midtransId, goLiveDate: day("2026-12-20"), isActive: false });
  });
});

describe("PATCH parsial tidak mereset field lain (regresi: nilai bawaan zod pada .partial())", () => {
  it("{ name } saja: allowedIps, rateLimitPerMinute, scope, keterangan, akun & go-live tetap", async () => {
    const { client } = await mk({ description: "Keterangan awal", allowedIps: ["10.0.0.1", "10.0.0.2"], rateLimitPerMinute: 60, receivingCashAccountId: midtransId, goLiveDate: "2026-12-20" });
    const out = await updateApiClient(fx.admin, client.id, { name: "Nama baru klien" });
    expect(out).toMatchObject({
      name: "Nama baru klien", description: "Keterangan awal", allowedIps: ["10.0.0.1", "10.0.0.2"], rateLimitPerMinute: 60,
      scopes: [...WRITE], receivingCashAccountId: midtransId, goLiveDate: "2026-12-20",
    });
    const a = await audit("integration.client.update", client.id);
    expect(a.after).toEqual({ name: "Nama baru klien" }); // tidak ada perubahan siluman pada daftar IP / batas laju
  });

  it("{ scopes } saja, { description: null } saja, dan {} (kosong) juga tidak menyentuh field lain", async () => {
    const { client } = await mk({ description: "Ada", allowedIps: ["10.0.0.9"], rateLimitPerMinute: 200 });
    await updateApiClient(fx.admin, client.id, { scopes: ["participant-payments:write"] });
    expect(await row(client.id)).toMatchObject({ allowedIps: ["10.0.0.9"], rateLimitPerMinute: 200, description: "Ada", scopes: ["participant-payments:write"] });
    await updateApiClient(fx.admin, client.id, { description: null });
    expect(await row(client.id)).toMatchObject({ allowedIps: ["10.0.0.9"], rateLimitPerMinute: 200, description: null });
    const before = await prisma.auditLog.count({ where: { action: "integration.client.update", entityId: client.id } });
    await updateApiClient(fx.admin, client.id, {});
    expect(await prisma.auditLog.count({ where: { action: "integration.client.update", entityId: client.id } })).toBe(before);
    expect(await row(client.id)).toMatchObject({ allowedIps: ["10.0.0.9"], rateLimitPerMinute: 200 });
  });

  it("daftar IP kosong dan batas laju eksplisit tetap dihormati (bukan dianggap 'tidak dikirim')", async () => {
    const { client } = await mk({ allowedIps: ["10.0.0.1"], rateLimitPerMinute: 60 });
    await updateApiClient(fx.admin, client.id, { allowedIps: [], rateLimitPerMinute: 500 });
    expect(await row(client.id)).toMatchObject({ allowedIps: [], rateLimitPerMinute: 500 });
  });

  it("pembuatan tetap memakai nilai bawaan (IP kosong, 120/menit) dan menolak batas laju di luar rentang", async () => {
    const { client } = await mk();
    expect(client).toMatchObject({ allowedIps: [], rateLimitPerMinute: 120 });
    expect(await err(mk({ name: "Klien laju", rateLimitPerMinute: 5 }))).toMatchObject({ code: "VALIDATION" });
    expect(await err(updateApiClient(fx.admin, client.id, { rateLimitPerMinute: 7000 }))).toMatchObject({ code: "VALIDATION" });
  });
});

describe("pengguna sistem mengikuti kredensial", () => {
  it("rename menyinkronkan nama pengguna sistem; cabut menonaktifkannya (pengaturan penerimaan tidak mengubahnya)", async () => {
    const { client } = await mk({ receivingCashAccountId: midtransId, goLiveDate: "2026-12-20" });
    const userId = (await row(client.id)).systemUserId!;
    const stamp = (await prisma.user.findUniqueOrThrow({ where: { id: userId } })).updatedAt;
    await updateApiClient(fx.admin, client.id, { goLiveDate: "2026-12-22" });
    expect((await prisma.user.findUniqueOrThrow({ where: { id: userId } })).updatedAt).toEqual(stamp);

    await updateApiClient(fx.admin, client.id, { name: "Web utama v2" });
    expect(await prisma.user.findUniqueOrThrow({ where: { id: userId } })).toMatchObject({ name: "Integrasi: Web utama v2", isActive: true });
    await revokeApiClient(fx.admin, client.id, { reason: "Diganti kredensial baru" });
    expect(await prisma.user.findUniqueOrThrow({ where: { id: userId } })).toMatchObject({ isActive: false, isSystem: true });
  });

  it("kredensial LAMA (tanpa pengguna sistem) dibuatkan secara malas saat diubah; mengubah yang no-op tidak membuatnya", async () => {
    const old = await legacyClient();
    await updateApiClient(fx.admin, old.id, {}); // no-op
    expect(await prisma.user.count({ where: { isSystem: true } })).toBe(0);

    await updateApiClient(fx.admin, old.id, { receivingCashAccountId: midtransId, goLiveDate: "2026-12-20" });
    const c = await row(old.id);
    expect(c.systemUserId).toBeTruthy();
    expect(await prisma.user.findUniqueOrThrow({ where: { id: c.systemUserId! } })).toMatchObject({ email: `api:${c.keyId}`, role: "FINANCE", isSystem: true, isActive: true });
    expect(await prisma.user.count({ where: { isSystem: true } })).toBe(1);
  });
});

describe("kesiapan penerimaan pembayaran (checklist, dihitung di server)", () => {
  const ready = async (id: string) => {
    const items = (await getIntegrationReadiness(fx.admin, await listApiClients(fx.admin)))[id];
    expect(items).toBeTruthy();
    return Object.fromEntries(items!.map((i) => [i.id, i.ok])) as Record<"account" | "clearing" | "goLive" | "numbering" | "books", boolean>;
  };

  it("belum diatur: akun & go-live & buku belum siap; penomoran ikut status konfirmasi", async () => {
    const { client } = await mk();
    expect(await ready(client.id)).toEqual({ account: false, clearing: false, goLive: false, numbering: true, books: false });
    await prisma.companySettings.update({ where: { id: 1 }, data: { invoiceNumberConfirmedAt: null } });
    expect((await ready(client.id)).numbering).toBe(false);
  });

  it("semua siap setelah akun aktif + go-live diisi + penomoran dikonfirmasi + buku belum ditutup sejak go-live", async () => {
    const { client } = await mk({ receivingCashAccountId: midtransId, goLiveDate: "2026-12-20" });
    expect(await ready(client.id)).toEqual({ account: true, clearing: true, goLive: true, numbering: true, books: true });
    const items = (await getIntegrationReadiness(fx.admin, await listApiClients(fx.admin)))[client.id]!;
    expect(items.map((i) => i.id)).toEqual(["account", "clearing", "goLive", "numbering", "books"]);
    expect(items.find((i) => i.id === "clearing")).toMatchObject({ label: "Akun penerima = akun penampung payment gateway", ok: true });
  });

  it("[#108] kredensial LAMA yang akunnya bukan akun penampung: butir 'akun penerima = akun penampung' TIDAK siap (butir akun biasa tetap siap), detail menyebut akunnya dan penolakan ACCOUNT_NOT_CONFIGURED", async () => {
    // R7-E2: rekening lama = rekening baru yang kosong (rekening berjejak tidak dapat ditandai); ditandai belakangan → butir menjadi siap
    const legacyAcct = await createFreshAccount("Rekening lama", { kind: "BANK", openingDate: "2026-01-01" });
    const old = await legacyClient({ receivingCashAccountId: legacyAcct, goLiveDate: day("2026-12-20") });
    expect(await ready(old.id)).toEqual({ account: true, clearing: false, goLive: true, numbering: true, books: true });
    const c = (await getIntegrationReadiness(fx.admin, await listApiClients(fx.admin)))[old.id]!.find((i) => i.id === "clearing")!;
    expect(c.detail).toContain('"Rekening lama" bukan akun penampung payment gateway');
    expect(c.detail).toContain("ACCOUNT_NOT_CONFIGURED");
    await markClearing(fx.admin, legacyAcct);
    expect((await ready(old.id)).clearing).toBe(true);
  });

  it("buku: ditutup SEBELUM go-live tetap siap; ditutup sampai ≥ go-live → tidak siap (detail menyebut tanggalnya)", async () => {
    const { client } = await mk({ receivingCashAccountId: midtransId, goLiveDate: "2026-12-20" });
    await lockBooksThrough("2026-11-30");
    expect((await ready(client.id)).books).toBe(true);
    await lockBooksThrough("2026-12-20");
    expect((await ready(client.id)).books).toBe(false);
    const items = (await getIntegrationReadiness(fx.admin, await listApiClients(fx.admin)))[client.id]!;
    expect(items.find((i) => i.id === "books")!.detail).toContain("2026-12-20");
  });

  it("akun dinonaktifkan → tidak siap; saldo awal akun dimundurkan melewati go-live → tidak siap", async () => {
    const { client } = await mk({ receivingCashAccountId: midtransId, goLiveDate: "2026-12-20" });
    await prisma.cashAccount.update({ where: { id: midtransId }, data: { isActive: false } });
    expect((await ready(client.id)).account).toBe(false);
    await prisma.cashAccount.update({ where: { id: midtransId }, data: { isActive: true, openingDate: day("2026-12-20") } });
    expect((await ready(client.id)).account).toBe(false);
  });

  it("hanya kredensial AKTIF ber-scope participant-payments:write yang punya checklist; hanya ADMIN yang boleh memanggil", async () => {
    const a = (await mk()).client;
    const reimb = (await createApiClient(fx.admin, { name: "Portal HRIS", scopes: ["reimbursements:write"] })).client;
    const revoked = (await mk({ name: "Klien dicabut" })).client;
    await revokeApiClient(fx.admin, revoked.id, { reason: "Tidak dipakai lagi" });
    const all = await listApiClients(fx.admin);
    const r = await getIntegrationReadiness(fx.admin, all);
    expect(Object.keys(r)).toEqual([a.id]);
    expect(Object.keys(r)).not.toContain(reimb.id);
    for (const actor of [fx.finance, fx.staff]) {
      expect(await err(getIntegrationReadiness(actor, all as ApiClientDto[]))).toMatchObject({ code: "FORBIDDEN" });
    }
  });
});
