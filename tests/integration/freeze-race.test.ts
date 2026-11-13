import { randomUUID } from "node:crypto";
import type { Prisma } from "@prisma/client";
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { prisma } from "@/server/db";
import { resetDb, seedFixtures, demiChefInput, legacyPayment, type Fixtures } from "../helpers/db";
import { createDraft, issueInvoice } from "@/server/services/invoices";
import { recordPayment, reversePayment } from "@/server/services/payments";
import { createCashAccount } from "@/server/services/cash-accounts";
import { createCoaAccount } from "@/server/services/finance-coa";
import { createStatement, finalizeStatement } from "@/server/services/bank-reconciliation";
import { closePeriod, getPeriodChecklist, listPeriods } from "@/server/services/periods";
import { getTrialBalance } from "@/server/services/finance-ledger";
import { allocatePayment, previewPaymentAllocation } from "@/server/services/payment-checks";
import { decideReversal } from "@/server/services/reversal-review";
import { AppError } from "@/server/errors";
import { env } from "@/server/env";
import { todayIso } from "@/lib/format";

/**
 * PENGAITAN AKUN & KLASIFIKASI PEMBALIKAN vs PENUTUPAN BUKU / FINALISASI REKONSILIASI — dua urutan, deterministik.
 * Keduanya mengubah angka sebuah tanggal, jadi harus memegang kunci bersama yang sama dengan penutupan buku (kunci penasihat 'books_lock') dan kunci baris rekening koran akun
 * itu. Cara menguji tanpa bergantung pada kebetulan waktu: sebuah transaksi PENAHAN menahan keadaan "sedang berjalan" (belum commit), lalu operasi yang diuji dijalankan dan
 * dipastikan MENUNGGU; setelah penahan di-commit, hasilnya harus konsisten dan tidak mengubah angka yang sudah dibekukan.
 */
type Tx = Prisma.TransactionClient;
let fx: Fixtures;
const sql = (q: string) => prisma.$executeRawUnsafe(q);
const dbErr = async (q: string) => (await sql(q).then(() => null, (e: unknown) => e)) as Error | null;
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
afterAll(async () => { await prisma.$disconnect(); });

/** Transaksi penahan: menjalankan `run` lalu menunggu `release()` sebelum commit. */
function hold(run: (tx: Tx) => Promise<void>) {
  let release!: () => void, started!: () => void;
  const gate = new Promise<void>((r) => (release = r));
  const ready = new Promise<void>((r) => (started = r));
  const done = prisma.$transaction(async (tx) => { await run(tx); started(); await gate; }, { timeout: 120_000, maxWait: 60_000 });
  return { ready, release: () => release(), done };
}
/** Hasil sebuah operasi (tanpa melempar) + apakah masih menunggu setelah `ms`. */
function track<T>(p: Promise<T>) {
  const state: { settled: boolean; ok?: T; err?: AppError } = { settled: false };
  const result = p.then((v) => { state.settled = true; state.ok = v; return { ok: v } as { ok?: T; err?: AppError }; }, (e: unknown) => { state.settled = true; state.err = e as AppError; return { err: e as AppError } as { ok?: T; err?: AppError }; });
  return { state, result, stillWaiting: async (ms = 700) => { await sleep(ms); return !state.settled; } };
}

const invoiceFor = async (note: string) => issueInvoice(fx.finance, (await createDraft(fx.finance, demiChefInput(fx, { invoiceDate: "2026-01-05", paymentTermDays: 30, lines: [{ ...demiChefInput(fx).lines[0]!, description: note }] }))).id);
const unallocated = async (note: string, amount: number, date: string) =>
  legacyPayment(fx.finance, { invoiceId: (await invoiceFor(note)).id, cashAccountId: fx.bankAcctId, method: "Transfer", amount, paymentDate: date, reference: `U-${date}`, confirmOpeningDate: true }, { unallocated: true });
const shift = async (id: string, date: string) => { await sql(`ALTER TABLE payments DISABLE TRIGGER USER`); try { await sql(`UPDATE payments SET "paymentDate" = '${date}' WHERE id = '${id}'`); } finally { await sql(`ALTER TABLE payments ENABLE TRIGGER USER`); } };
/** Simulasi pengaitan SEDANG BERJALAN: jejak ALLOCATE + isi akun (trigger mengambil kunci pembekuan), belum commit. */
const allocateInFlight = (paymentId: string, accountId: string) => hold(async (tx) => {
  await tx.$executeRawUnsafe(`INSERT INTO payment_account_checks (id, "paymentId", kind, "accountId", reason, "decidedById") VALUES ('${randomUUID()}', '${paymentId}', 'ALLOCATE', '${accountId}', 'Pengaitan sedang berjalan (uji balapan)', '${fx.finance.userId}')`);
  await tx.$executeRawUnsafe(`UPDATE payments SET "cashAccountId" = '${accountId}' WHERE id = '${paymentId}'`);
});
/** Simulasi klasifikasi SEDANG BERJALAN: baris keputusan (trigger mengambil kunci pembekuan), belum commit. */
const classifyInFlight = (reversalId: string, kind: "RECORDING_ERROR" | "MONEY_MOVED") => hold(async (tx) => {
  await tx.$executeRawUnsafe(`INSERT INTO payment_reversal_reviews (id, "reversalPaymentId", kind, reason, "decidedById") VALUES ('${randomUUID()}', '${reversalId}', '${kind}', 'Klasifikasi sedang berjalan (uji balapan)', '${fx.finance.userId}')`);
});
/** Simulasi finalisasi SEDANG BERJALAN: baris rekening koran dikunci FOR UPDATE dan diubah menjadi FINALIZED, belum commit. */
const finalizeInFlight = (statementId: string) => hold(async (tx) => {
  await tx.$queryRawUnsafe(`SELECT id FROM bank_statements WHERE id = '${statementId}' FOR UPDATE`);
  await tx.$executeRawUnsafe(`UPDATE bank_statements SET status = 'FINALIZED', "finalizedAt" = now(), "finalizedById" = '${fx.finance.userId}' WHERE id = '${statementId}'`);
});
/** Simulasi penutupan SEDANG BERJALAN: penutupan sungguhan dibuat menunggu di akhir (trigger memperbarui baris company_settings yang dikunci penahan). */
const lockSettingsRow = () => hold(async (tx) => { await tx.$queryRawUnsafe(`SELECT id FROM company_settings WHERE id = 1 FOR UPDATE`); });
const closeJan = async () => {
  const list = await getPeriodChecklist(fx.finance, { year: 2026, month: 1 });
  return { acknowledge: list.checks.filter((c) => !c.ok).map((c) => c.id), note: "Tutup Januari (uji balapan)" };
};
const janVerified = async () => (await listPeriods(fx.finance)).periods.find((p) => p.key === "2026-01")!.verified;

beforeEach(async () => {
  await resetDb();
  fx = await seedFixtures({ finance: true, openingDate: "2026-01-01" });
});

describe("PENGAITAN akun vs penutupan buku", () => {
  it("penutupan lebih dulu: pengaitan MENUNGGU lalu ditolak (PERIOD_CLOSED); pembayaran tetap tanpa akun; foto neraca saldo utuh", async () => {
    const p = await unallocated("Tutup dulu", 2_000_000, "2026-01-20");
    const pv = await previewPaymentAllocation(fx.finance, p.id, { accountId: fx.bankAcctId });
    expect(pv.allowed).toBe(true);
    const args = await closeJan();
    const settings = lockSettingsRow(); await settings.ready;
    const closing = track(closePeriod(fx.finance, { year: 2026, month: 1, ...args }));
    expect(await closing.stillWaiting()).toBe(true); // sudah memegang kunci eksklusif, menunggu baris pengaturan
    const alloc = track(allocatePayment(fx.finance, p.id, { accountId: fx.bankAcctId, reason: "Mencoba saat penutupan berjalan", token: pv.token }));
    expect(await alloc.stillWaiting()).toBe(true); // menunggu kunci bersama (tidak lolos di sela penutupan)
    settings.release(); await settings.done;
    expect((await closing.result).err).toBeUndefined();
    const res = await alloc.result;
    expect(res.err?.extra).toMatchObject({ reason: "ALLOCATION_HELD" });
    expect((res.err?.extra as { holds: string[] }).holds).toContain("PERIOD_CLOSED");
    expect((await prisma.payment.findUniqueOrThrow({ where: { id: p.id } })).cashAccountId).toBeNull();
    expect(await janVerified()).toBe(true);
  });

  it("pengaitan lebih dulu: penutupan MENUNGGU pengaitan selesai, lalu foto neraca saldo memuatnya (akun penampung 0); tidak berubah sesudah dibekukan", async () => {
    const p = await unallocated("Kaitkan dulu", 2_000_000, "2026-01-20");
    // ada aktivitas Januari berakun di rekening ini sejak awal → peringatan "rekonsiliasi final" sudah ada saat daftar periksa dibaca (pengaitan yang belum commit tidak terlihat)
    await recordPayment(fx.finance, { invoiceId: (await invoiceFor("Aktivitas Januari")).id, cashAccountId: fx.bankAcctId, method: "Transfer", amount: 1_000_000, paymentDate: "2026-01-15", reference: "JAN-1", requestKey: randomUUID() });
    const args = await closeJan();
    const inflight = allocateInFlight(p.id, fx.bankAcctId); await inflight.ready;
    const closing = track(closePeriod(fx.finance, { year: 2026, month: 1, ...args }));
    expect(await closing.stillWaiting()).toBe(true); // tidak menutup di sela pengaitan yang belum commit
    inflight.release(); await inflight.done;
    expect((await closing.result).err).toBeUndefined();
    expect((await prisma.payment.findUniqueOrThrow({ where: { id: p.id } })).cashAccountId).toBe(fx.bankAcctId);
    expect((await getTrialBalance(fx.finance, { to: "2026-01-31" })).rows.find((r) => r.code === "1-1450")?.net ?? 0).toBe(0);
    expect(await janVerified()).toBe(true);
  });
});

describe("PENGAITAN akun vs finalisasi rekonsiliasi", () => {
  const statement = async () => createStatement(fx.finance, { cashAccountId: fx.bankAcctId, periodStart: "2026-03-01", periodEnd: "2026-03-31", openingBalance: 10_000_000, closingBalance: 10_000_000, label: "Mandiri Maret", lines: [] });

  it("finalisasi lebih dulu: pengaitan MENUNGGU lalu ditolak (RECON_FINAL)", async () => {
    const p = await unallocated("Final dulu", 2_000_000, "2026-03-10");
    const st = await statement();
    const pv = await previewPaymentAllocation(fx.finance, p.id, { accountId: fx.bankAcctId });
    expect(pv.allowed).toBe(true);
    const fin = finalizeInFlight(st.id); await fin.ready;
    const alloc = track(allocatePayment(fx.finance, p.id, { accountId: fx.bankAcctId, reason: "Mencoba saat finalisasi berjalan", token: pv.token }));
    expect(await alloc.stillWaiting()).toBe(true);
    fin.release(); await fin.done;
    const res = await alloc.result;
    expect(res.err?.extra).toMatchObject({ reason: "ALLOCATION_HELD" });
    expect((res.err?.extra as { holds: string[] }).holds).toContain("RECON_FINAL");
    expect((await prisma.payment.findUniqueOrThrow({ where: { id: p.id } })).cashAccountId).toBeNull();
    expect((await prisma.bankStatement.findUniqueOrThrow({ where: { id: st.id } })).status).toBe("FINALIZED");
  });

  it("pengaitan lebih dulu: finalisasi MENUNGGU lalu membaca buku SESUDAH pengaitan — gambar yang dibekukan memuat pembayaran itu sebagai item tertunda (bukan gambar lama)", async () => {
    const p = await unallocated("Kaitkan dulu 2", 2_000_000, "2026-03-10");
    const st = await statement();
    const inflight = allocateInFlight(p.id, fx.bankAcctId); await inflight.ready;
    const fin = track(finalizeStatement(fx.finance, st.id));
    expect(await fin.stillWaiting()).toBe(true); // tidak memfinalkan buku lama di sela pengaitan
    inflight.release(); await inflight.done;
    const res = await fin.result;
    expect(res.err).toBeUndefined();
    expect((await prisma.bankStatement.findUniqueOrThrow({ where: { id: st.id } })).status).toBe("FINALIZED");
    // gambar beku (audit) memuat pembayaran 2 jt yang baru dikaitkan sebagai item buku yang belum ada di bank; dengan pembacaan lama (sebelum pengaitan) angkanya 0
    const log = await prisma.auditLog.findFirstOrThrow({ where: { action: "bank.finalize", entityId: st.id } });
    expect(log.after).toMatchObject({ outstandingItems: 1, outstandingNet: 2_000_000 });
    expect((await prisma.payment.findUniqueOrThrow({ where: { id: p.id } })).cashAccountId).toBe(fx.bankAcctId);
    // sesudah dibekukan: pengaitan LAIN pada tanggal yang sama ditolak (RECON_FINAL)
    const q = await unallocated("Sesudah final", 500_000, "2026-03-11");
    const pvq = await previewPaymentAllocation(fx.finance, q.id, { accountId: fx.bankAcctId });
    expect(pvq.allowed).toBe(false);
    expect(pvq.holds.map((h) => h.code)).toContain("RECON_FINAL");
  });
});

describe("pagar BASIS DATA (SQL langsung) untuk pengaitan", () => {
  it("jejak ALLOCATE ke periode tertutup / rekonsiliasi FINAL ditolak trigger; yang di periode terbuka tetap sah", async () => {
    const jan = await unallocated("Basis data Jan", 1_000_000, "2026-01-20");
    const mar = await unallocated("Basis data Mar", 1_000_000, "2026-03-10");
    const apr = await unallocated("Basis data Apr", 1_000_000, "2026-04-10");
    const args = await closeJan();
    await closePeriod(fx.finance, { year: 2026, month: 1, ...args });
    const st = await createStatement(fx.finance, { cashAccountId: fx.bankAcctId, periodStart: "2026-03-01", periodEnd: "2026-03-31", openingBalance: 10_000_000, closingBalance: 10_000_000, label: "Mandiri Maret", lines: [] });
    await finalizeStatement(fx.finance, st.id);
    const ins = (id: string) => dbErr(`INSERT INTO payment_account_checks (id, "paymentId", kind, "accountId", reason, "decidedById") VALUES ('${randomUUID()}', '${id}', 'ALLOCATE', '${fx.bankAcctId}', 'Uji pagar pembekuan', '${fx.finance.userId}')`);
    expect((await ins(jan.id))?.message).toMatch(/Buku sudah ditutup/);
    expect((await ins(mar.id))?.message).toMatch(/Rekonsiliasi FINAL/);
    expect(await ins(apr.id)).toBeNull(); // 10 April: periode terbuka, tidak ada rekonsiliasi final
  });
});

describe("KLASIFIKASI pembalikan vs penutupan buku / finalisasi rekonsiliasi", () => {
  let bnb = "", rev = "";
  /** Pembayaran 5 Jan SEBELUM saldo awal akun baru (10 Jan), dibalik 20 Jan (data lama kasus 01151): belum diklasifikasikan. */
  const build = async () => {
    const coa = await createCoaAccount(fx.admin, { code: "1-1130", name: "Bank Baru", type: "ASET", section: "OPERASI", manualEntry: false });
    bnb = (await createCashAccount(fx.admin, { name: "Bank Baru", kind: "BANK", coaAccountId: coa.id, openingBalance: 1_000_000, openingDate: "2026-01-10" })).id;
    const inv = await invoiceFor("Pra-saldo-awal");
    const p = await recordPayment(fx.finance, { cashAccountId: bnb, invoiceId: inv.id, paymentDate: "2026-01-10", amount: 3_000_000, method: "Transfer", reference: "SALAH-TGL", confirmOpeningDate: true, requestKey: randomUUID() });
    const r = await reversePayment(fx.finance, p.id, { reason: "Salah tanggal" });
    await shift(p.id, "2026-01-05"); await shift(r.id, "2026-01-20");
    rev = r.id;
  };
  const decide = (kind: "RECORDING_ERROR" | "MONEY_MOVED" = "RECORDING_ERROR") => decideReversal(fx.finance, rev, { kind, reason: "Dibuktikan dari mutasi bank (uji balapan)" });

  it("penutupan lebih dulu: klasifikasi MENUNGGU lalu ditolak (REVIEW_EFFECT_LOCKED); tidak ada keputusan tersimpan; foto utuh", async () => {
    await build();
    const args = await closeJan();
    const settings = lockSettingsRow(); await settings.ready;
    const closing = track(closePeriod(fx.finance, { year: 2026, month: 1, ...args }));
    expect(await closing.stillWaiting()).toBe(true);
    const dec = track(decide());
    expect(await dec.stillWaiting()).toBe(true);
    settings.release(); await settings.done;
    expect((await closing.result).err).toBeUndefined();
    const res = await dec.result;
    expect(res.err?.extra).toMatchObject({ reason: "REVIEW_EFFECT_LOCKED" });
    expect(await prisma.paymentReversalReview.count()).toBe(0);
    expect(await janVerified()).toBe(true);
  });

  it("klasifikasi lebih dulu: penutupan MENUNGGU lalu memuat keputusan itu; foto utuh", async () => {
    await build();
    const args = await closeJan();
    const inflight = classifyInFlight(rev, "RECORDING_ERROR"); await inflight.ready;
    const closing = track(closePeriod(fx.finance, { year: 2026, month: 1, ...args }));
    expect(await closing.stillWaiting()).toBe(true);
    inflight.release(); await inflight.done;
    expect((await closing.result).err).toBeUndefined();
    expect(await prisma.paymentReversalReview.count()).toBe(1);
    expect(await janVerified()).toBe(true);
  });

  /** Rekening koran tanpa mutasi: saldo akhir = saldo awal, sehingga pembalik yang dihitung (−3 jt) menjadi item buku tertunda; bila dilewati, tidak ada item tertunda. Keduanya dapat difinalisasi. */
  const statement = async () => createStatement(fx.finance, { cashAccountId: bnb, periodStart: "2026-01-10", periodEnd: "2026-01-31", openingBalance: 1_000_000, closingBalance: 1_000_000, label: "Bank Baru Jan", lines: [] });

  it("finalisasi lebih dulu: klasifikasi MENUNGGU lalu ditolak (REVIEW_EFFECT_LOCKED)", async () => {
    await build();
    const st = await statement();
    const fin = finalizeInFlight(st.id); await fin.ready;
    const dec = track(decide());
    expect(await dec.stillWaiting()).toBe(true);
    fin.release(); await fin.done;
    expect((await dec.result).err?.extra).toMatchObject({ reason: "REVIEW_EFFECT_LOCKED" });
    expect(await prisma.paymentReversalReview.count()).toBe(0);
  });

  it("klasifikasi lebih dulu: finalisasi MENUNGGU lalu membaca buku SESUDAH keputusan — gambar beku tanpa pembalik (item tertunda 0), bukan gambar lama (−3 jt)", async () => {
    await build();
    const st = await statement();
    const inflight = classifyInFlight(rev, "RECORDING_ERROR"); await inflight.ready;
    const fin = track(finalizeStatement(fx.finance, st.id));
    expect(await fin.stillWaiting()).toBe(true); // tidak memfinalkan buku lama di sela klasifikasi yang belum commit
    inflight.release(); await inflight.done;
    expect((await fin.result).err).toBeUndefined();
    expect((await prisma.bankStatement.findUniqueOrThrow({ where: { id: st.id } })).status).toBe("FINALIZED");
    const log = await prisma.auditLog.findFirstOrThrow({ where: { action: "bank.finalize", entityId: st.id } });
    expect(log.after).toMatchObject({ outstandingItems: 0, outstandingNet: 0, bookBalance: 1_000_000 });
    expect(await prisma.paymentReversalReview.count()).toBe(1);
  });

  it("pembalikan BARU atas pembayaran pra-saldo-awal: keputusan 'salah catat' dicatat SATU transaksi dengan pembaliknya, tidak terhalang rekonsiliasi FINAL yang memuat hari ini (tidak ada angka beku bergeser: pasangan langsung netral)", async () => {
    const coa = await createCoaAccount(fx.admin, { code: "1-1130", name: "Bank Baru", type: "ASET", section: "OPERASI", manualEntry: false });
    bnb = (await createCashAccount(fx.admin, { name: "Bank Baru", kind: "BANK", coaAccountId: coa.id, openingBalance: 1_000_000, openingDate: "2026-01-10" })).id;
    const inv = await invoiceFor("Pra-saldo-awal baru");
    const p2 = await recordPayment(fx.finance, { cashAccountId: bnb, invoiceId: inv.id, paymentDate: "2026-01-10", amount: 2_000_000, method: "Transfer", reference: "SALAH-TGL-2", confirmOpeningDate: true, requestKey: randomUUID() });
    await shift(p2.id, "2026-01-06"); // sebelum saldo awal akun (10 Jan): dilewati buku
    const today = todayIso(env().APP_TIMEZONE);
    const st = await createStatement(fx.finance, { cashAccountId: bnb, periodStart: `${today.slice(0, 7)}-01`, periodEnd: today, openingBalance: 1_000_000, closingBalance: 1_000_000, label: "Bank Baru bulan ini", lines: [] });
    await finalizeStatement(fx.finance, st.id); // FINAL, akhir periode = hari ini
    const before = await prisma.paymentReversalReview.count();
    const r = await reversePayment(fx.finance, p2.id, { reason: "Salah tanggal (uji)", preOpeningKind: "RECORDING_ERROR" });
    expect(r.id).toBeTruthy();
    expect(await prisma.paymentReversalReview.count()).toBe(before + 1);
    // tetapi keputusan SUSULAN yang mengubah status pada pembalik yang sama (RECORDING_ERROR -> UANG NYATA) menggeser angka beku → ditolak
    const err = await decideReversal(fx.finance, r.id, { kind: "MONEY_MOVED", reason: "Ternyata uang nyata (uji)" }).then(() => null, (e: unknown) => e as AppError);
    expect(err?.extra).toMatchObject({ reason: "REVIEW_EFFECT_LOCKED" });
  });

  it("pagar BASIS DATA: keputusan yang mengubah status ditolak di periode tertutup / rekonsiliasi FINAL; yang tidak mengubah status tetap sah", async () => {
    await build();
    const args = await closeJan();
    await closePeriod(fx.finance, { year: 2026, month: 1, ...args });
    const ins = (kind: string) => dbErr(`INSERT INTO payment_reversal_reviews (id, "reversalPaymentId", kind, reason, "decidedById") VALUES ('${randomUUID()}', '${rev}', '${kind}', 'Uji pagar pembekuan', '${fx.finance.userId}')`);
    expect((await ins("RECORDING_ERROR"))?.message).toMatch(/Buku sudah ditutup/); // dari "belum diputuskan (dihitung)" → dilewati: mengubah angka
    expect(await ins("MONEY_MOVED")).toBeNull(); // tetap dihitung: tidak mengubah angka → tidak dikunci
  });
});
