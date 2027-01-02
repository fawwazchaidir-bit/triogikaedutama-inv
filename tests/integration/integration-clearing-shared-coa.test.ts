import type { Prisma } from "@prisma/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { prisma } from "@/server/db";
import { resetDb, seedFixtures, type Fixtures } from "../helpers/db";
import { OPENING, D } from "../helpers/participant-payload";
import { designateClearingAccount, listClearingAccounts } from "@/server/services/integration-clearing-accounts";
import { createTransfer } from "@/server/services/cash-entries";
import { AppError } from "@/server/errors";

/**
 * R7-F4 (temuan audit tahap 2 T2-4, keputusan CEO #108): akun penampung payment gateway TIDAK BOLEH memakai akun bagan (coaAccountId) yang sama dengan akun kas/bank lain.
 * Buku besar dan neraca menghitung saldo per AKUN BAGAN; bila "Midtrans (dalam penyelesaian)" berbagi 1-1200 dengan rekening bank, saldo uang dalam penyelesaian
 * tercampur dengan saldo bank — padahal #108 justru memisahkannya. `designateClearingAccount` menolak (409 CLEARING_ACCOUNT_SHARES_COA, tanpa baris penanda, tanpa audit
 * sukses) bila akun kas LAIN — siapa pun: kas atau bank, aktif atau nonaktif, bertanda atau tidak — memakai akun bagan yang sama dengan calon. Pemeriksaan berjalan di
 * transaksi yang sama dengan pemeriksaan jejak (setelah kunci akun FOR UPDATE) dan mengunci baris akun bagan (FOR UPDATE) sehingga pembuatan akun kas lain yang SEDANG
 * berjalan dengan akun bagan itu ditunggu lalu terlihat.
 */
let fx: Fixtures;
const OPEN = new Date(`${OPENING}T00:00:00.000Z`);
const err = async (p: Promise<unknown>) => (await p.then(() => null, (e: unknown) => e)) as AppError | null;
const markers = () => prisma.integrationClearingAccount.count();
const audits = () => prisma.auditLog.count({ where: { action: "integration.clearing-account.designate" } });
const designate = (id: string) => designateClearingAccount(fx.admin, { cashAccountId: id });
const NAME = "Midtrans (dalam penyelesaian)";

/** Akun bagan aset lancar baru (bukan akun yang dapat dipilih manual) — seperti yang dibuat Administrator di Pengaturan → Keuangan → Bagan akun. */
const newCoa = async (code: string, name = NAME): Promise<string> => (await prisma.coaAccount.create({ data: { code, name, type: "ASET", manualEntry: false } })).id;
/** Akun kas/bank kosong (saldo awal 0, tanpa transaksi) pada akun bagan tertentu. */
const acctOn = async (name: string, coaAccountId: string, over: Partial<Prisma.CashAccountUncheckedCreateInput> = {}): Promise<string> =>
  (await prisma.cashAccount.create({ data: { name, kind: "BANK", coaAccountId, openingBalance: 0n, openingDate: OPEN, ...over } })).id;

beforeEach(async () => {
  await resetDb();
  fx = await seedFixtures({ finance: true, openingDate: OPENING });
});
afterEach(() => { vi.restoreAllMocks(); });

describe("akun bagan sama dengan akun kas/bank lain → ditolak 409, pesan jelas, tanpa efek samping", () => {
  it("calon memakai 1-1200 yang juga dipakai rekening bank (Bank Mandiri): ditolak; pesan menyebut akun bagan, rekening yang berbagi, dan jalan keluarnya", async () => {
    const coaBank = await prisma.coaAccount.findUniqueOrThrow({ where: { id: fx.coa["1-1200"]! } });
    const cand = await acctOn(NAME, fx.coa["1-1200"]!);
    const e = await err(designate(cand));
    expect(e, "akun bagan yang sama dengan Bank Mandiri harus ditolak").toMatchObject({
      code: "CONFLICT", status: 409,
      extra: { reason: "CLEARING_ACCOUNT_SHARES_COA", coa: { code: "1-1200", name: coaBank.name }, sharedWith: [{ id: fx.bankAcctId, name: "Bank Mandiri", kind: "BANK", isActive: true }] },
    });
    expect(e!.message).toContain(`Akun "${NAME}" memakai akun bagan 1-1200`);
    expect(e!.message).toContain('"Bank Mandiri"');
    expect(e!.message).toContain("bercampur");
    expect(e!.message).toContain("akun bagan aset lancar BARU");
    expect(e!.message).toContain("keputusan CEO #108");
    // tanpa efek samping: tak ada baris penanda, tak ada audit penetapan, daftar penampung kosong
    expect(await markers()).toBe(0);
    expect(await audits()).toBe(0);
    expect(await listClearingAccounts(fx.admin)).toEqual([]);
  });

  it.each([
    ["KAS pada 1-1100 (dipakai Kas Kecil)", "KAS", "1-1100", "Kas Kecil", "KAS"],
    ["BANK pada 1-1100 (dipakai Kas Kecil: beda jenis tetap berbagi akun bagan)", "BANK", "1-1100", "Kas Kecil", "KAS"],
    ["KAS pada 1-1200 (dipakai Bank Mandiri: beda jenis tetap berbagi akun bagan)", "KAS", "1-1200", "Bank Mandiri", "BANK"],
  ] as const)("%s → ditolak", async (_n, kind, code, otherName, otherKind) => {
    const cand = await acctOn(NAME, fx.coa[code]!, { kind });
    const e = await err(designate(cand));
    expect(e).toMatchObject({ code: "CONFLICT", status: 409, extra: { reason: "CLEARING_ACCOUNT_SHARES_COA", coa: { code }, sharedWith: [{ name: otherName, kind: otherKind }] } });
    expect(await markers()).toBe(0);
    expect(await audits()).toBe(0);
  });

  it("akun lain yang NONAKTIF tetap memblokir (siapa pun, aktif atau tidak); pesan menandainya nonaktif; begitu tidak berbagi lagi, penetapan berhasil", async () => {
    const coa = await newCoa("1-1220");
    const old = await acctOn("Rekening lama (nonaktif)", coa, { isActive: false });
    const cand = await acctOn(NAME, coa);
    const e = await err(designate(cand));
    expect(e).toMatchObject({ code: "CONFLICT", status: 409, extra: { reason: "CLEARING_ACCOUNT_SHARES_COA", coa: { code: "1-1220" }, sharedWith: [{ id: old, name: "Rekening lama (nonaktif)", kind: "BANK", isActive: false }] } });
    expect(e!.message).toContain('"Rekening lama (nonaktif)" (nonaktif)');
    expect(await markers()).toBe(0);
    expect(await audits()).toBe(0);
    // kontrol negatif: hanya keberbagian akun bagan yang memblokir — setelah akun lama menunjuk akun bagan lain, calon diterima
    await prisma.cashAccount.update({ where: { id: old }, data: { coaAccountId: fx.coa["1-1200"]! } });
    await designate(cand);
    expect(await markers()).toBe(1);
    expect(await audits()).toBe(1);
  });

  it("akun lain yang sudah bertanda penampung, atau berjejak, juga memblokir; semua akun yang berbagi disebut, urut nama, lengkap dalam daftar terstruktur", async () => {
    const coa = await newCoa("1-1220");
    const marked = await acctOn("Penampung lama B", coa);
    await prisma.integrationClearingAccount.create({ data: { cashAccountId: marked, designatedById: fx.admin.userId } }); // data warisan: sudah bertanda sebelum aturan F4
    const inactive = await acctOn("Akun mati A", coa, { isActive: false, kind: "KAS" });
    const cand = await acctOn(NAME, coa);
    const e = await err(designate(cand));
    expect(e).toMatchObject({ code: "CONFLICT", status: 409, extra: { reason: "CLEARING_ACCOUNT_SHARES_COA" } });
    expect((e!.extra as { sharedWith: unknown[] }).sharedWith).toEqual([
      { id: inactive, name: "Akun mati A", kind: "KAS", isActive: false }, { id: marked, name: "Penampung lama B", kind: "BANK", isActive: true },
    ]);
    expect(e!.message).toMatch(/"Akun mati A" \(nonaktif\) dan "Penampung lama B"/);
    expect(await markers()).toBe(1); // hanya penanda warisan
    expect(await audits()).toBe(0);
  });

  it("akun lain yang memakai akun bagan BERBEDA tidak menghalangi (hanya keberbagian akun bagan yang dihitung)", async () => {
    const a = await newCoa("1-1220", "Midtrans A");
    await acctOn("Rekening di akun bagan lain", await newCoa("1-1221", "Rekening lain"), { isActive: false });
    const cand = await acctOn(NAME, a);
    const dto = await designate(cand);
    expect(dto).toMatchObject({ cashAccountId: cand, name: NAME });
    expect(await markers()).toBe(1);
  });

  it("urutan pemeriksaan: jejak (R7-E2) didahulukan — akun berjejak SEKALIGUS berbagi akun bagan dijawab CLEARING_ACCOUNT_HAS_ACTIVITY, bukan SHARES_COA", async () => {
    const cand = await acctOn(NAME, fx.coa["1-1200"]!);
    await createTransfer(fx.finance, { transferDate: D(5), fromAccountId: fx.bankAcctId, toAccountId: cand, amount: 500_000 });
    const e = await err(designate(cand));
    expect(e).toMatchObject({ code: "CONFLICT", status: 409, extra: { reason: "CLEARING_ACCOUNT_HAS_ACTIVITY", traces: [{ kind: "TRANSFER", count: 1 }] } });
    expect(await markers()).toBe(0);
  });
});

describe("akun bagan baru khusus → diterima", () => {
  it("akun bagan aset lancar baru (1-1210) + akun kas/bank baru saldo awal 0: ditetapkan; DTO, penanda, dan audit lengkap", async () => {
    const coa = await newCoa("1-1210");
    const cand = await acctOn(NAME, coa);
    const dto = await designate(cand);
    expect(dto).toMatchObject({ cashAccountId: cand, name: NAME, kind: "BANK", isActive: true, openingDate: OPENING, designatedByName: "Admin Uji", usedBy: [] });
    expect(await markers()).toBe(1);
    expect(await audits()).toBe(1);
  });

  it("rekening bank dan kas fixture tetap memakai akun bagan masing-masing; dua akun penampung dengan akun bagan sendiri-sendiri ditandai independen", async () => {
    const kas = await acctOn("Kas penampung", await newCoa("1-1221", "Kas penampung"), { kind: "KAS" });
    const bank = await acctOn(NAME, await newCoa("1-1210"));
    await designate(kas);
    await designate(bank);
    expect((await listClearingAccounts(fx.admin)).map((c) => c.name).sort()).toEqual(["Kas penampung", NAME]);
    expect(await audits()).toBe(2);
  });
});

// ───────────────────────────── balapan ─────────────────────────────
/** Tunggu sampai ada kueri yang BENAR-BENAR menunggu kunci (bukan menebak dengan tidur). `false` bila tidak pernah ada. */
async function sawBlockedQuery(): Promise<boolean> {
  for (let i = 0; i < 200; i++) {
    const r = await prisma.$queryRaw<{ n: bigint }[]>`SELECT count(*)::bigint AS n FROM pg_stat_activity WHERE datname = current_database() AND wait_event_type = 'Lock' AND state = 'active'`;
    if (Number(r[0]!.n) > 0) return true;
    await new Promise((res) => setTimeout(res, 25));
  }
  return false;
}

describe("balapan", () => {
  it("dua penetapan SERENTAK untuk dua akun yang berbagi akun bagan: keduanya ditolak SHARES_COA (tidak ada yang lolos); tanpa penanda, tanpa audit", async () => {
    const coa = await newCoa("1-1220");
    const a = await acctOn("Penampung A", coa);
    const b = await acctOn("Penampung B", coa);
    for (let round = 0; round < 3; round++) {
      const r = await Promise.all([a, b].map((id) => designate(id).then(() => "ok" as const, (e: AppError) => (e.extra as { reason?: string } | undefined)?.reason ?? e.code)));
      expect(r, `ronde ${round}`).toEqual(["CLEARING_ACCOUNT_SHARES_COA", "CLEARING_ACCOUNT_SHARES_COA"]);
    }
    expect(await markers()).toBe(0);
    expect(await audits()).toBe(0);
  });

  it("dua penetapan SERENTAK untuk dua akun dengan akun bagan masing-masing: keduanya berhasil (tidak ada penolakan semu, tidak ada deadlock)", async () => {
    const a = await acctOn("Penampung A", await newCoa("1-1220", "Penampung A"));
    const b = await acctOn("Penampung B", await newCoa("1-1221", "Penampung B"));
    const r = await Promise.all([a, b].map((id) => designate(id).then(() => "ok" as const, (e: AppError) => e.code)));
    expect(r).toEqual(["ok", "ok"]);
    expect(await markers()).toBe(2);
    expect(await audits()).toBe(2);
  });

  it("akun kas lain dengan akun bagan yang sama SEDANG dibuat (belum commit): penetapan MENUNGGU, lalu melihatnya dan menolak", async () => {
    const coa = await newCoa("1-1220");
    const cand = await acctOn(NAME, coa);
    let release!: () => void;
    const gate = new Promise<void>((r) => { release = r; });
    let written!: () => void;
    const hasWritten = new Promise<void>((r) => { written = r; });
    // pencatat sungguhan: INSERT akun kas memegang kunci FK (FOR KEY SHARE) pada baris akun bagan sampai commit
    const writer = prisma.$transaction(async (tx) => {
      await tx.cashAccount.create({ data: { name: "Rekening bersamaan", kind: "BANK", coaAccountId: coa, openingBalance: 0n, openingDate: OPEN } });
      written();
      await gate;
    }, { timeout: 30_000, maxWait: 30_000 });
    await hasWritten;
    let settled = false;
    const d = designate(cand).then(() => { settled = true; return null; }, (e: AppError) => { settled = true; return e; });
    const blocked = await sawBlockedQuery();
    expect(blocked, "penetapan harus MENUNGGU penulis akun kas yang berbagi akun bagan (kunci baris akun bagan FOR UPDATE vs FOR KEY SHARE)").toBe(true);
    expect(settled).toBe(false);
    release();
    await writer;
    const e = await d;
    expect(e, "setelah penulis commit, penetapan melihat akun yang berbagi").toMatchObject({
      code: "CONFLICT", extra: { reason: "CLEARING_ACCOUNT_SHARES_COA", coa: { code: "1-1220" }, sharedWith: [{ name: "Rekening bersamaan" }] },
    });
    expect(await markers()).toBe(0);
    expect(await audits()).toBe(0);
  });
});
