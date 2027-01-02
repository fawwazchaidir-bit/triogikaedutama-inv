import type { Prisma } from "@prisma/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { prisma } from "@/server/db";
import { resetDb, seedFixtures, type Fixtures } from "../helpers/db";
import { OPENING } from "../helpers/participant-payload";
import { designateClearingAccount, revokeClearingAccount } from "@/server/services/integration-clearing-accounts";
import { createCashAccount, updateCashAccount } from "@/server/services/cash-accounts";
import { AppError } from "@/server/errors";
import { ROLE_PERMISSIONS } from "@/lib/permissions";

/**
 * R7-G1 (temuan audit tahap 3 T3-1, keputusan CEO #108): ARAH BALIK pagar akun bagan khusus. R7-F4 menutup arah maju (`designateClearingAccount` menolak akun kas yang
 * berbagi akun bagan dengan akun kas LAIN), tetapi `createCashAccount` belum memeriksa apakah akun bagan yang dipilih SUDAH dipakai akun penampung. Skenario: Midtrans
 * ditetapkan pada 1-1210, lalu "Kas Kecil 2" dibuat pada 1-1210 — saldo bercampur lagi di buku besar/neraca (dihitung per akun bagan), padahal #108 memisahkannya.
 *
 * Perbaikan: `createCashAccount` MENOLAK (422 VALIDATION, galat kolom `coaAccountId`, alasan baku COA_USED_BY_CLEARING_ACCOUNT) akun bagan yang dipakai akun penampung —
 * AKTIF ATAU NONAKTIF, kas atau bank, bertanda lama atau baru. Akun bagan yang hanya dipakai akun kas BIASA tetap boleh (perilaku data lama tidak berubah). Pemeriksaan
 * berjalan di transaksi yang sama dengan INSERT, SESUDAH mengunci baris akun bagan (`FOR KEY SHARE`, bertabrakan dengan `FOR UPDATE` milik penetapan arah maju), dan SESUDAH
 * `updateMany isDefault` agar urutan kunci sama dengan penetapan: baris cash_accounts → baris coa_accounts (tanpa deadlock bila akun penampung adalah akun default sejenisnya).
 *
 * Izin: hanya Administrator yang memegang `finance:manage` (lihat `ROLE_PERMISSIONS`); Finance Manager dan Staf berhenti di 403 sebelum menyentuh basis data. Tes peran
 * memakai peta izin sungguhan, jadi bila kelak ada peran lain yang memegang `finance:manage` ia WAJIB ikut ditolak 422 (bukan lolos).
 *
 * Balapan dipaksa SECARA DETERMINISTIK (tanpa tidur-menebak): penahan eksternal memegang kunci (baris akun bagan, kunci penasihat `coa_cash_mapping`, kunci tabel `payments`
 * atau `audit_logs`), lalu pengujian menunggu sampai kueri BENAR-BENAR menunggu kunci (`pg_stat_activity`/`pg_locks`) sebelum langkah berikutnya. Galat 40001/40P01
 * (deadlock/serialisasi) muncul sebagai hasil "RAW: …" dan membuat assertion gagal.
 */
let fx: Fixtures;
const OPEN = new Date(`${OPENING}T00:00:00.000Z`);
const NAME = "Midtrans (dalam penyelesaian)";
const COA_NAME = "Dana gateway dalam penyelesaian";
const REASON = "COA_USED_BY_CLEARING_ACCOUNT";
const SHARES = "CLEARING_ACCOUNT_SHARES_COA";
const err = async (p: Promise<unknown>) => (await p.then(() => null, (e: unknown) => e)) as AppError | null;
/** Ringkas hasil sebuah operasi: "ok", alasan baku/kode galat aplikasi, atau "RAW: …" untuk galat basis data mentah (deadlock 40P01, serialisasi 40001, dst). */
const outcome = (p: Promise<unknown>): Promise<string> => p.then(
  () => "ok",
  (e: unknown) => (e instanceof AppError ? ((e.extra as { reason?: string } | undefined)?.reason ?? e.code) : `RAW: ${(e as Error).message}`),
);
const markers = () => prisma.integrationClearingAccount.count();
const cashCount = () => prisma.cashAccount.count();
const createAudits = () => prisma.auditLog.count({ where: { action: "cash_account.create" } });
const designate = (id: string) => designateClearingAccount(fx.admin, { cashAccountId: id });
const create = (name: string, coaAccountId: string, over: Record<string, unknown> = {}, actor = fx.admin) =>
  createCashAccount(actor, { name, kind: "KAS", coaAccountId, openingBalance: 0, openingDate: OPENING, ...over });
const byName = (name: string) => prisma.cashAccount.findUnique({ where: { name } });
/** Jalankan operasi yang HARUS berhasil; bila ditolak, gagalkan lewat assertion (bukan galat mentah) agar pagar yang terlalu lebar terbaca sebagai kegagalan assertion. */
async function mustSucceed<T>(p: Promise<T>): Promise<T> {
  let value: T | undefined;
  const e = await p.then((v) => { value = v; return null; }, (x: unknown) => x);
  expect(e, "operasi ini seharusnya BERHASIL (pagar arah balik tidak boleh melebar)").toBeNull();
  return value as T;
}

/** Akun bagan aset lancar baru (bukan akun yang dapat dipilih manual) — seperti yang dibuat Administrator di Pengaturan → Keuangan → Bagan akun. */
const newCoa = async (code: string, name = COA_NAME): Promise<string> => (await prisma.coaAccount.create({ data: { code, name, type: "ASET", manualEntry: false } })).id;
/** Akun kas/bank kosong (saldo awal 0, tanpa transaksi) pada akun bagan tertentu, dibuat langsung di basis data. */
const acctOn = async (name: string, coaAccountId: string, over: Partial<Prisma.CashAccountUncheckedCreateInput> = {}): Promise<string> =>
  (await prisma.cashAccount.create({ data: { name, kind: "BANK", coaAccountId, openingBalance: 0n, openingDate: OPEN, ...over } })).id;
/** Data warisan: penanda akun penampung ditulis langsung (tanpa melewati pagar R7-F4/R7-G1). */
const mark = (cashAccountId: string) => prisma.integrationClearingAccount.create({ data: { cashAccountId, designatedById: fx.admin.userId } });

// ───────────────────────────── alat balapan ─────────────────────────────
const holders: { release: () => Promise<void> }[] = [];
const pending: Promise<unknown>[] = [];
/** Daftarkan operasi yang sengaja menunggu agar `afterEach` dapat menunggu selesainya (juga bila assertion gagal di tengah jalan). */
const track = <T>(p: Promise<T>): Promise<T> => { pending.push(p.catch(() => undefined)); return p; };
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** Buka transaksi eksternal yang menjalankan `setup` lalu MENAHAN kuncinya sampai `release()` (commit). */
async function hold(setup: (tx: Prisma.TransactionClient) => Promise<unknown>): Promise<{ release: () => Promise<void> }> {
  let open!: () => void;
  const gate = new Promise<void>((r) => { open = r; });
  let ready!: () => void;
  const isReady = new Promise<void>((r) => { ready = r; });
  const done = prisma.$transaction(async (tx) => { await setup(tx); ready(); await gate; }, { timeout: 60_000, maxWait: 30_000 });
  void done.catch(() => undefined);
  await Promise.race([isReady, done]);
  const h = { release: async () => { open(); await done; } };
  holders.push(h);
  return h;
}
const coaRowLock = (coaId: string) => (tx: Prisma.TransactionClient) => tx.$queryRaw`SELECT id FROM coa_accounts WHERE id = ${coaId}::uuid FOR UPDATE`;

/** Tunggu sampai ≥ n kueri BENAR-BENAR menunggu kunci (bukan menebak dengan tidur). `false` bila tidak pernah tercapai. */
async function waitBlocked(n: number): Promise<boolean> {
  for (let i = 0; i < 200; i++) {
    const r = await prisma.$queryRaw<{ n: bigint }[]>`SELECT count(*)::bigint AS n FROM pg_stat_activity WHERE datname = current_database() AND wait_event_type = 'Lock' AND state = 'active'`;
    if (Number(r[0]!.n) >= n) return true;
    await sleep(25);
  }
  return false;
}
/** Tunggu sampai ada sesi yang menunggu KUNCI PENASIHAT (advisory lock). */
async function waitAdvisoryWaiter(): Promise<boolean> {
  for (let i = 0; i < 200; i++) {
    const r = await prisma.$queryRaw<{ n: bigint }[]>`SELECT count(*)::bigint AS n FROM pg_locks WHERE locktype = 'advisory' AND NOT granted AND database = (SELECT oid FROM pg_database WHERE datname = current_database())`;
    if (Number(r[0]!.n) >= 1) return true;
    await sleep(25);
  }
  return false;
}

beforeEach(async () => {
  await resetDb();
  fx = await seedFixtures({ finance: true, openingDate: OPENING });
});
afterEach(async () => {
  for (const h of holders.splice(0)) await h.release().catch(() => undefined);
  await Promise.allSettled(pending.splice(0));
  vi.restoreAllMocks();
});

describe("arah balik: akun kas/bank baru pada akun bagan milik akun penampung → ditolak 422, pesan jelas, tanpa efek samping", () => {
  it("Midtrans ditetapkan pada 1-1210, lalu Administrator membuat \"Kas Kecil 2\" pada 1-1210: ditolak; pesan menyebut kode+nama akun bagan, akun penampung, akibat (#108), dan jalan keluar", async () => {
    const coa = await newCoa("1-1210");
    const x = await acctOn(NAME, coa);
    await designate(x);
    const accountsBefore = await cashCount();
    const e = await err(create("Kas Kecil 2", coa));
    expect(e, "akun bagan yang dipakai akun penampung harus ditolak").toMatchObject({
      code: "VALIDATION", status: 422,
      extra: { reason: REASON, coa: { code: "1-1210", name: COA_NAME }, clearingAccounts: [{ id: x, name: NAME, isActive: true }] },
    });
    expect(Object.keys(e!.fieldErrors ?? {})).toEqual(["coaAccountId"]);
    expect(e!.fieldErrors!.coaAccountId).toContain(`"${NAME}"`);
    expect(e!.fieldErrors!.coaAccountId).toContain("bercampur");
    expect(e!.message).toContain(`akun bagan 1-1210 (${COA_NAME})`);
    expect(e!.message).toContain(`"${NAME}"`);
    expect(e!.message).toContain("bercampur");
    expect(e!.message).toContain("keputusan CEO #108");
    expect(e!.message).toContain("akun bagan aset lancar BARU");
    // tanpa efek samping: tak ada akun kas baru, tak ada audit pembuatan, penanda lama utuh
    expect(await byName("Kas Kecil 2")).toBeNull();
    expect(await cashCount()).toBe(accountsBefore);
    expect(await createAudits()).toBe(0);
    expect(await markers()).toBe(1);
  });

  it.each([["KAS"], ["BANK"]] as const)("jenis %s: keduanya ditolak (Midtrans bertanda pada akun bagan itu; jenis akun kas baru tidak mengubah akibatnya di buku besar)", async (kind) => {
    const coa = await newCoa("1-1210");
    await designate(await acctOn(NAME, coa));
    const e = await err(create("Akun Baru", coa, { kind }));
    expect(e).toMatchObject({ code: "VALIDATION", status: 422, extra: { reason: REASON } });
    expect(await byName("Akun Baru")).toBeNull();
    expect(await createAudits()).toBe(0);
  });

  it("penolakan membatalkan SELURUH transaksi: permintaan jadi akun default yang ditolak tidak menggeser akun default lama", async () => {
    const coa = await newCoa("1-1210");
    await designate(await acctOn(NAME, coa));
    const e = await err(create("Bank Baru Default", coa, { kind: "BANK", isDefault: true }));
    expect(e).toMatchObject({ code: "VALIDATION", extra: { reason: REASON } });
    const defaults = await prisma.cashAccount.findMany({ where: { kind: "BANK", isDefault: true }, select: { id: true } });
    expect(defaults.map((d) => d.id)).toEqual([fx.bankAcctId]); // Bank Mandiri tetap default; updateMany isDefault ikut dibatalkan
  });

  it("peran: hanya pemegang finance:manage yang sampai ke pagar (422); peran lain berhenti di 403 tanpa menyentuh data — tidak ada peran yang lolos", async () => {
    const coa = await newCoa("1-1210");
    await designate(await acctOn(NAME, coa));
    const accountsBefore = await cashCount();
    let n = 0;
    for (const actor of [fx.admin, fx.finance, fx.staff]) {
      const can = ROLE_PERMISSIONS[actor.role].has("finance:manage");
      const e = await err(create(`Kas Kecil ${++n}`, coa, {}, actor));
      if (can) expect(e, `${actor.role} memegang finance:manage → harus ditolak pagar`).toMatchObject({ code: "VALIDATION", status: 422, extra: { reason: REASON } });
      else expect(e, `${actor.role} tanpa finance:manage → 403`).toMatchObject({ code: "FORBIDDEN", status: 403 });
    }
    expect(ROLE_PERMISSIONS.ADMIN.has("finance:manage")).toBe(true);
    expect(ROLE_PERMISSIONS.STAFF.has("finance:manage")).toBe(false);
    expect(await cashCount()).toBe(accountsBefore);
    expect(await createAudits()).toBe(0);
  });

  it("akun penampung NONAKTIF tetap memblokir (siapa pun yang pernah ditandai); pesan menandainya nonaktif", async () => {
    const coa = await newCoa("1-1210");
    const x = await acctOn(NAME, coa);
    await designate(x);
    await updateCashAccount(fx.admin, x, { isActive: false }); // saldo 0, tanpa mutasi: boleh dinonaktifkan
    expect((await prisma.cashAccount.findUniqueOrThrow({ where: { id: x } })).isActive).toBe(false);
    const e = await err(create("Kas Kecil 2", coa));
    expect(e).toMatchObject({ code: "VALIDATION", status: 422, extra: { reason: REASON, clearingAccounts: [{ id: x, name: NAME, isActive: false }] } });
    expect(e!.message).toContain(`"${NAME}" (nonaktif)`);
    expect(await byName("Kas Kecil 2")).toBeNull();
  });

  it("data warisan: akun bagan dipakai akun kas biasa SEKALIGUS dua akun penampung (satu nonaktif) → semua akun PENAMPUNG disebut, urut nama; akun kas biasa tidak disebut", async () => {
    const coa = await newCoa("1-1220");
    await acctOn("Rekening biasa", coa);
    const b = await acctOn("Penampung B", coa);
    const a = await acctOn("Penampung A", coa, { isActive: false });
    await mark(b);
    await mark(a);
    const e = await err(create("Kas Kecil 2", coa));
    expect(e).toMatchObject({ code: "VALIDATION", status: 422, extra: { reason: REASON, coa: { code: "1-1220" } } });
    expect((e!.extra as { clearingAccounts: unknown[] }).clearingAccounts).toEqual([
      { id: a, name: "Penampung A", isActive: false }, { id: b, name: "Penampung B", isActive: true },
    ]);
    expect(e!.message).toContain('"Penampung A" (nonaktif) dan "Penampung B"');
    expect(e!.message).not.toContain("Rekening biasa");
    expect(await byName("Kas Kecil 2")).toBeNull();
  });
});

describe("pintu lain tertutup", () => {
  it("ubah akun kas (PATCH) tidak dapat memindahkan akun bagan: satu-satunya penulis `cash_accounts.coaAccountId` adalah pembuatan akun, jadi pagar arah balik tidak dapat dilangkahi lewat ubah", async () => {
    const coa = await newCoa("1-1210");
    await designate(await acctOn(NAME, coa));
    const other = await newCoa("1-1211", "Dompet digital");
    const w = await acctOn("Rekening biasa", other);
    // kunci `coaAccountId` tidak dikenal skema ubah: boleh diabaikan atau ditolak, tetapi TIDAK boleh diterapkan
    await err(updateCashAccount(fx.admin, w, { notes: "coba pindah akun bagan", coaAccountId: coa }));
    expect((await prisma.cashAccount.findUniqueOrThrow({ where: { id: w } })).coaAccountId).toBe(other);
    expect(await prisma.cashAccount.count({ where: { coaAccountId: coa } })).toBe(1); // hanya akun penampung
  });
});

describe("tanpa regresi: perilaku lama tetap", () => {
  it("akun bagan yang BELUM dipakai akun penampung tetap berhasil (meski akun penampung lain ada pada akun bagan berbeda); akun kas, audit, dan DTO lengkap", async () => {
    await designate(await acctOn(NAME, await newCoa("1-1210")));
    const other = await newCoa("1-1211", "Dompet digital");
    const dto = await mustSucceed(create("Kas Kecil 2", other));
    expect(dto).toMatchObject({ name: "Kas Kecil 2", kind: "KAS", coaAccountId: other, coaCode: "1-1211", coaName: "Dompet digital", isActive: true });
    expect((await byName("Kas Kecil 2"))!.coaAccountId).toBe(other);
    expect(await createAudits()).toBe(1);
    expect(await markers()).toBe(1);
  });

  it("akun bagan yang dipakai akun kas BIASA (bukan penampung) tetap boleh dipakai akun kas baru — perilaku lama dikunci, pagar baru tidak melebar", async () => {
    await designate(await acctOn(NAME, await newCoa("1-1210"))); // ada penampung, tetapi pada akun bagan lain
    const dto = await mustSucceed(create("Bank BCA", fx.coa["1-1200"]!, { kind: "BANK", openingBalance: 7_500_000 })); // 1-1200 dipakai Bank Mandiri (akun kas biasa)
    expect(dto).toMatchObject({ name: "Bank BCA", coaCode: "1-1200", openingBalance: 7_500_000 });
    expect(await prisma.cashAccount.count({ where: { coaAccountId: fx.coa["1-1200"]! } })).toBe(2);
    expect(await createAudits()).toBe(1);
  });

  it("tanpa akun penampung sama sekali: pembuatan pada 1-1100 (dipakai Kas Kecil) berhasil seperti sebelumnya", async () => {
    expect(await markers()).toBe(0);
    expect(await mustSucceed(create("Kas Toko", fx.coa["1-1100"]!))).toMatchObject({ name: "Kas Toko", coaCode: "1-1100" });
  });

  it("setelah penanda DICABUT (revokeClearingAccount) akun bagan itu boleh dipakai lagi; sebelum dicabut tetap ditolak", async () => {
    const coa = await newCoa("1-1210");
    const x = await acctOn(NAME, coa);
    await designate(x);
    expect(await err(create("Kas Kecil 2", coa))).toMatchObject({ extra: { reason: REASON } });
    await revokeClearingAccount(fx.admin, x, { reason: "salah tetapkan, akan dipakai kas biasa" });
    expect(await markers()).toBe(0);
    expect(await err(create("Kas Kecil 2", coa))).toBeNull();
    expect((await byName("Kas Kecil 2"))!.coaAccountId).toBe(coa);
    expect(await createAudits()).toBe(1);
  });

  it("pemeriksaan lama tetap lebih dulu: akun bagan non-aset ditolak dengan pesan lama (bukan pesan penampung)", async () => {
    const piutang = await prisma.coaAccount.findFirstOrThrow({ where: { type: "KEWAJIBAN" } });
    const e = await err(create("Akun Salah", piutang.id));
    expect(e).toMatchObject({ code: "VALIDATION", status: 422, fieldErrors: { coaAccountId: "Harus akun aset aktif" } });
    expect((e!.extra as { reason?: string } | undefined)?.reason).toBeUndefined();
  });
});

// ───────────────────────────── balapan ─────────────────────────────
describe("balapan deterministik: createCashAccount(Y) × designateClearingAccount(X) pada akun bagan yang sama — TEPAT SATU menang", () => {
  it.each([
    ["create tiba lebih dulu di belakang penahan, penetapan menyusul", "create-first"],
    ["penetapan tiba lebih dulu di belakang penahan, create menyusul", "designate-first"],
  ] as const)("kedua urutan kedatangan: %s (tahan banting: 5 ronde)", async (_name, order) => {
    for (let round = 0; round < 5; round++) {
      const coa = await newCoa(`1-12${10 + round}`);
      const x = await acctOn(`${NAME} ${round}`, coa);
      const yName = `Kas Kecil 2 r${round}`;
      const lock = await hold(coaRowLock(coa)); // baris akun bagan ditahan: siapa pun yang butuh kunci akun bagan itu antre
      const runCreate = () => track(outcome(create(yName, coa)));
      const runDesignate = () => track(outcome(designate(x)));
      const first = order === "create-first" ? runCreate() : runDesignate();
      expect(await waitBlocked(1), `ronde ${round}: operasi pertama harus menunggu kunci akun bagan`).toBe(true);
      const second = order === "create-first" ? runDesignate() : runCreate();
      expect(await waitBlocked(2), `ronde ${round}: operasi kedua harus ikut menunggu kunci akun bagan`).toBe(true);
      await lock.release();
      const [r1, r2] = await Promise.all([first, second]);
      if (order === "create-first") {
        expect([r1, r2], `ronde ${round}`).toEqual(["ok", SHARES]); // akun kas baru menang; penetapan melihatnya lalu menolak
        expect(await byName(yName)).not.toBeNull();
        expect(await markers()).toBe(0);
      } else {
        expect([r1, r2], `ronde ${round}`).toEqual(["ok", REASON]); // penetapan menang; pembuatan akun kas melihat penanda lalu menolak
        expect(await byName(yName)).toBeNull();
        expect(await markers()).toBe(1);
        await prisma.integrationClearingAccount.deleteMany(); // ronde berikutnya mulai bersih
      }
    }
  });

  it("create SUDAH lolos pemeriksaan tetapi belum menyisipkan (tertahan di pemicu INSERT): penetapan serentak MENUNGGU kunci akun bagan, lalu menolak — tidak keduanya menang", async () => {
    const coa = await newCoa("1-1210");
    const x = await acctOn(NAME, coa);
    // titik jeda: pemicu BEFORE INSERT cash_accounts mengambil kunci penasihat eksklusif `coa_cash_mapping`; penahan eksternal memegangnya
    const mapping = await hold((tx) => tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext('coa_cash_mapping'))`);
    const c = track(outcome(create("Kas Kecil 2", coa)));
    expect(await waitAdvisoryWaiter(), "create harus tertahan di pemicu INSERT (kunci penasihat pemetaan kas)").toBe(true);
    let designateSettled = false;
    const d = track(outcome(designate(x)).then((r) => { designateSettled = true; return r; }));
    expect(await waitBlocked(2), "penetapan harus MENUNGGU kunci akun bagan yang dipegang create (bukan lolos karena akun kas baru belum tersisip)").toBe(true);
    expect(designateSettled).toBe(false);
    await mapping.release();
    expect([await c, await d]).toEqual(["ok", SHARES]);
    expect(await byName("Kas Kecil 2")).not.toBeNull();
    expect(await markers()).toBe(0);
  });

  it("penetapan SEDANG berjalan (kunci X dan akun bagan dipegang, penanda belum commit): create MENUNGGU lalu menolak; tidak ada akun kas baru", async () => {
    const coa = await newCoa("1-1210");
    const x = await acctOn(NAME, coa);
    // titik jeda: INSERT audit penetapan (langkah terakhir sebelum commit) tertahan kunci tabel audit_logs
    const auditLock = await hold((tx) => tx.$executeRaw`LOCK TABLE audit_logs IN ACCESS EXCLUSIVE MODE`);
    const d = track(outcome(designate(x)));
    expect(await waitBlocked(1), "penetapan harus sudah memegang kunci dan menunggu INSERT audit").toBe(true);
    let createSettled = false;
    const c = track(outcome(create("Kas Kecil 2", coa)).then((r) => { createSettled = true; return r; }));
    expect(await waitBlocked(2), "create harus MENUNGGU penetapan yang sedang berjalan").toBe(true);
    expect(createSettled).toBe(false);
    await auditLock.release();
    expect([await d, await c]).toEqual(["ok", REASON]);
    expect(await markers()).toBe(1);
    expect(await byName("Kas Kecil 2")).toBeNull();
    expect(await createAudits()).toBe(0);
  });

  it("create SEDANG berjalan (akun kas baru tersisip, belum commit): penetapan MENUNGGU lalu menolak SHARES_COA yang menyebut akun kas baru (kontrol arah maju dengan createCashAccount sungguhan)", async () => {
    const coa = await newCoa("1-1210");
    const x = await acctOn(NAME, coa);
    const auditLock = await hold((tx) => tx.$executeRaw`LOCK TABLE audit_logs IN ACCESS EXCLUSIVE MODE`);
    const c = track(outcome(create("Kas Kecil 2", coa)));
    expect(await waitBlocked(1), "create harus sudah menyisipkan akun kas dan menunggu INSERT audit").toBe(true);
    let designateSettled = false;
    const dErr = track(err(designate(x)).then((e) => { designateSettled = true; return e; }));
    expect(await waitBlocked(2), "penetapan harus MENUNGGU create yang sedang berjalan").toBe(true);
    expect(designateSettled).toBe(false);
    await auditLock.release();
    expect(await c).toBe("ok");
    expect(await dErr).toMatchObject({ code: "CONFLICT", extra: { reason: SHARES, coa: { code: "1-1210" }, sharedWith: [{ name: "Kas Kecil 2" }] } });
    expect(await markers()).toBe(0);
  });

  it("TANPA DEADLOCK bila akun penampung X adalah akun default sejenisnya: penetapan (memegang X) × create default (updateMany menyentuh X) — penetapan menang, create menolak, tak ada 40P01", async () => {
    await prisma.cashAccount.update({ where: { id: fx.bankAcctId }, data: { isDefault: false } });
    const coa = await newCoa("1-1210");
    const x = await acctOn(NAME, coa, { isDefault: true }); // X = akun BANK default
    // titik jeda: penetapan memegang X FOR UPDATE lalu tertahan di pemeriksaan jejak (tabel payments dikunci eksklusif)
    const paymentsLock = await hold((tx) => tx.$executeRaw`LOCK TABLE payments IN ACCESS EXCLUSIVE MODE`);
    const d = track(outcome(designate(x)));
    expect(await waitBlocked(1), "penetapan harus sudah memegang X dan menunggu tabel payments").toBe(true);
    // create default BANK pada akun bagan yang sama: `updateMany isDefault` harus menunggu X; kunci akun bagan TIDAK boleh sudah dipegang saat itu
    const c = track(outcome(create("Bank Baru Default", coa, { kind: "BANK", isDefault: true })));
    expect(await waitBlocked(2), "create harus menunggu baris X (akun default) pada updateMany isDefault").toBe(true);
    await paymentsLock.release();
    const [rd, rc] = await Promise.all([d, c]);
    expect([rd, rc], "tepat satu menang tanpa deadlock/serialisasi").toEqual(["ok", REASON]);
    expect(await markers()).toBe(1);
    expect(await byName("Bank Baru Default")).toBeNull();
    expect((await prisma.cashAccount.findMany({ where: { kind: "BANK", isDefault: true }, select: { id: true } })).map((r) => r.id)).toEqual([x]);
  });

  it("TANPA DEADLOCK dengan jalur yang memegang kunci penasihat pemetaan kas lalu FK ke akun bagan (jurnal manual, entri kas, tagihan): create tidak menahan kunci akun bagan yang menabrak FOR KEY SHARE", async () => {
    // jalur jurnal (trigger BEFORE INSERT): pg_advisory_xact_lock_shared('coa_cash_mapping') → sisip baris → FK mengambil FOR KEY SHARE pada baris akun bagan
    const coa = await newCoa("1-1210");
    let proceed!: () => void;
    const go = new Promise<void>((r) => { proceed = r; });
    let ready!: () => void;
    const isReady = new Promise<void>((r) => { ready = r; });
    const journal = track(prisma.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT pg_advisory_xact_lock_shared(hashtext('coa_cash_mapping'))`;
      ready();
      await go;
      await tx.$queryRaw`SELECT id FROM coa_accounts WHERE id = ${coa}::uuid FOR KEY SHARE`;
    }, { timeout: 60_000, maxWait: 30_000 }).then(() => "ok", (e: unknown) => `RAW: ${(e as Error).message}`));
    await isReady;
    const c = track(outcome(create("Kas Kecil 2", coa)));
    expect(await waitAdvisoryWaiter(), "create harus tertahan di pemicu INSERT (kunci penasihat eksklusif vs bersama milik jalur jurnal)").toBe(true);
    proceed(); // jalur jurnal kini menyentuh baris akun bagan — tidak boleh menunggu create (yang sedang menunggunya)
    expect(await Promise.all([journal, c]), "kedua transaksi selesai tanpa 40P01").toEqual(["ok", "ok"]);
    expect(await byName("Kas Kecil 2")).not.toBeNull();
  });

  it("tanpa paksaan, diulang 8 ronde (separuhnya dengan X akun default dan create default): tepat satu menang, akun bagan tidak pernah dipakai KEDUANYA, tidak ada galat basis data", async () => {
    for (let round = 0; round < 8; round++) {
      const defaultMode = round % 2 === 1;
      if (defaultMode) await prisma.cashAccount.updateMany({ where: { kind: "BANK", isDefault: true }, data: { isDefault: false } });
      const coa = await newCoa(`1-12${10 + round}`);
      const x = await acctOn(`${NAME} ${round}`, coa, defaultMode ? { isDefault: true } : {});
      const yName = `Bank Baru ${round}`;
      const [rc, rd] = await Promise.all([outcome(create(yName, coa, { kind: "BANK", isDefault: defaultMode })), outcome(designate(x))]);
      const label = `ronde ${round} (default=${defaultMode}): create=${rc}, penetapan=${rd}`;
      const ok = (rc === "ok" && rd === SHARES) || (rd === "ok" && rc === REASON);
      expect(ok, label).toBe(true);
      const y = await byName(yName);
      const marked = await prisma.integrationClearingAccount.findUnique({ where: { cashAccountId: x } });
      expect(!!y !== !!marked, `${label}: akun bagan dipakai akun kas baru XOR akun penampung`).toBe(true);
    }
  });
});
