import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { randomUUID } from "node:crypto";
import type { Prisma } from "@prisma/client";

/**
 * Sela uji: `beforeCloseAudit` dijalankan DI DALAM transaksi `closePeriod` tepat sebelum audit "period.close" ditulis, yaitu SESUDAH daftar periksa dihitung (butir wajib
 * pengecualian sudah dibaca) dan SEBELUM komit. Pada titik itu penutupan memegang 'books_lock' EKSKLUSIF; tempat pencatatan pengecualian dapat berlomba dengan tutup buku.
 */
const hooks = vi.hoisted(() => ({ beforeCloseAudit: null as null | (() => Promise<void>) }));
vi.mock("@/server/audit", async (importOriginal) => {
  const m = await importOriginal<typeof import("@/server/audit")>();
  return {
    ...m,
    writeAudit: async (...a: Parameters<typeof m.writeAudit>) => {
      if (a[2].action === "period.close") {
        const h = hooks.beforeCloseAudit;
        hooks.beforeCloseAudit = null;
        await h?.();
      }
      return m.writeAudit(...a);
    },
  };
});

import { prisma } from "@/server/db";
import { resetDb, seedFixtures, type Fixtures } from "../helpers/db";
import { createApiClient } from "@/server/services/integration-clients";
import { markClearing } from "../helpers/clearing";
import { recordIntegrationException } from "@/server/services/integration-events";
import { closePeriod, getPeriodChecklist } from "@/server/services/periods";
import { todayIso } from "@/lib/format";
import { AppError } from "@/server/errors";

/**
 * R7-F6 (audit tahap 2, T2-7): pencatatan pengecualian integrasi tidak boleh tercatat DI ANTARA pemeriksaan butir wajib "pengecualian integrasi OPEN bertanggal ≤ akhir bulan"
 * dan komit tutup buku. `recordIntegrationException` kini mengambil kunci penasihat 'books_lock' BERSAMA (dalam transaksi sendiri, SEBELUM menyentuh baris) — kunci yang sama dengan
 * pencatatan lain (pembayaran, entri kas, transfer) dan yang dipegang EKSKLUSIF oleh tutup buku. Akibatnya hanya ada dua urutan: (1) pengecualian sudah tercatat (komit) sebelum
 * daftar periksa dihitung → butir wajib melihatnya dan penutupan ditolak (diuji di period-integration-exceptions.test.ts); (2) pencatatan menunggu penutupan itu selesai lalu tercatat
 * SESUDAH komitnya — sama seperti pengecualian yang datang sesudah bulan ditutup (penolakan BOOKS_CLOSED), bukan lagi "tercatat di sela pemeriksaan dan komit".
 * Tes ini membuktikan urutan (2) pada jalur balapan NYATA (`closePeriod` sungguhan; sela diselipkan sebelum audit penutupan), bahwa kunci itu BERSAMA (tidak menghalangi pemegang
 * kunci bersama lain), dan bahwa urutan kunci (kunci buku dulu, baru baris) sama dengan transaksi yang memegang kunci bersama lalu menyentuh baris itu (pola `closeOpenExceptionsTx`
 * di dalam transaksi pemrosesan pembayaran): pencatatan yang menunggu tidak memegang kunci baris, jadi tidak ada siklus (mis. yang baru diurai pendeteksi kebuntuan PostgreSQL
 * setelah `deadlock_timeout` 1 detik).
 */
const TODAY = todayIso("Asia/Jakarta");
const addDays = (iso: string, n: number) => new Date(Date.parse(`${iso}T00:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);
const D = (n: number) => addDays(TODAY, -n);
const ym = (iso: string) => ({ year: Number(iso.slice(0, 4)), month: Number(iso.slice(5, 7)) });
const monthStart = (iso: string) => `${iso.slice(0, 8)}01`;
let fx: Fixtures;
let clientId: string;

beforeEach(async () => {
  await resetDb();
  hooks.beforeCloseAudit = null;
  fx = await seedFixtures({ finance: true, openingDate: addDays(TODAY, -120) });
  const coa = await prisma.coaAccount.create({ data: { code: "1-1210", name: "Midtrans (dalam penyelesaian)", type: "ASET", manualEntry: false } });
  const acct = await prisma.cashAccount.create({ data: { name: "Midtrans", kind: "BANK", coaAccountId: coa.id, openingBalance: 0n, openingDate: new Date(`${addDays(TODAY, -120)}T00:00:00.000Z`) } });
  await markClearing(fx.admin, acct.id);
  const { client } = await createApiClient(fx.admin, { name: "Web utama", scopes: ["participant-payments:write"], receivingCashAccountId: acct.id, goLiveDate: addDays(TODAY, -100) });
  clientId = client.id;
});
afterEach(() => { hooks.beforeCloseAudit = null; });

/** Tutup berurutan dari bulan mulai pembukuan sampai SEBELUM bulan `target`; butir peringatan diakui (butir wajib harus bersih). */
async function closeUpTo(target: { year: number; month: number }) {
  const first = ym(addDays(TODAY, -120));
  let y = first.year, m = first.month;
  while (!(y === target.year && m === target.month)) {
    const list = await getPeriodChecklist(fx.finance, { year: y, month: m });
    expect(list.checks.filter((c) => c.severity === "HARD" && !c.ok), `${y}-${m}`).toEqual([]);
    await closePeriod(fx.finance, { year: y, month: m, acknowledge: list.checks.filter((c) => c.severity === "SOFT" && !c.ok).map((c) => c.id), note: `Tutup ${y}-${m}` });
    m += 1; if (m > 12) { m = 1; y += 1; }
  }
}
const ackOf = async (target: { year: number; month: number }) => (await getPeriodChecklist(fx.finance, target)).checks.filter((c) => c.severity === "SOFT" && !c.ok).map((c) => c.id);
const err = async (p: Promise<unknown>) => (await p.then(() => null, (e: unknown) => e)) as AppError | null;
const periodStatus = async (t: { year: number; month: number }) => (await prisma.accountingPeriod.findFirst({ where: t }))?.status ?? "OPEN";

/** Penolakan bisnis yang dicatat sebagai pengecualian; `paidDay` = tanggal bayar (WIB) di dalam payload tersimpan (dasar tanggal butir wajib). */
const rejection = () => new AppError("CONFLICT", "Harga tidak cocok", undefined, { reason: "PRICE_MISMATCH" });
function record(paidDay: string, externalId = `midtrans:${randomUUID()}`, orderId = randomUUID()) {
  return recordIntegrationException(prisma, {
    clientId, requestId: null, externalId, orderId, notify: false, error: rejection(),
    requestBody: { registration: { orderId }, payment: { externalId, paidAt: `${paidDay}T12:00:00+07:00` } },
  });
}

/** Kunci penasihat 'books_lock' yang SEDANG MENUNGGU (belum diberikan) menurut pg_locks — bukti pasti bahwa sebuah sesi tertahan oleh kunci buku. */
async function waitingBooksLocks(): Promise<string[]> {
  const rows = await prisma.$queryRaw<{ mode: string }[]>`
    SELECT mode FROM pg_locks WHERE locktype = 'advisory' AND NOT granted AND ((classid::bigint << 32) | objid::bigint) = hashtext('books_lock')::bigint ORDER BY mode`;
  return rows.map((r) => r.mode);
}
const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));
async function waitForWaiter(mode: "ShareLock" | "ExclusiveLock", ms = 10_000): Promise<boolean> {
  const t0 = Date.now();
  while (Date.now() - t0 < ms) {
    if ((await waitingBooksLocks()).includes(mode)) return true;
    await sleep(15);
  }
  return false;
}
/** "SELESAI" bila `p` selesai (komit) tanpa tertahan; "MENUNGGU_KUNCI" bila sebuah sesi tertahan di 'books_lock'; "HABIS_WAKTU" bila tak satu pun terjadi. */
async function settleOrBlock(p: Promise<unknown>, ms = 10_000): Promise<"SELESAI" | "MENUNGGU_KUNCI" | "HABIS_WAKTU"> {
  let done = false;
  void p.then(() => { done = true; }, () => { done = true; });
  const t0 = Date.now();
  while (Date.now() - t0 < ms) {
    if (done) return "SELESAI";
    if ((await waitingBooksLocks()).length > 0) return "MENUNGGU_KUNCI";
    await sleep(15);
  }
  return "HABIS_WAKTU";
}

type Tx = Prisma.TransactionClient;
interface Deferred<T> { promise: Promise<T>; resolve: (v: T) => void }
const deferred = <T>(): Deferred<T> => { let resolve!: (v: T) => void; const promise = new Promise<T>((r) => { resolve = r; }); return { promise, resolve }; };
/**
 * Transaksi yang MEMEGANG 'books_lock' (bersama atau eksklusif) sampai `commit()`, dan dapat menjalankan perintah lain di transaksi yang sama (`exec`): meniru transaksi
 * pemrosesan pembayaran/Proses ulang (kunci bersama dulu, baru menyentuh baris pengecualian) tanpa harus menyusun pembayaran utuh.
 */
function holdBooksLock(mode: "shared" | "exclusive") {
  const acquired = deferred<void>();
  let next = deferred<((tx: Tx) => Promise<void>) | null>();
  const done = prisma.$transaction(async (tx) => {
    if (mode === "shared") await tx.$executeRaw`SELECT pg_advisory_xact_lock_shared(hashtext('books_lock'))`;
    else await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext('books_lock'))`;
    acquired.resolve();
    for (;;) {
      const f = await next.promise;
      next = deferred();
      if (!f) return;
      await f(tx);
    }
  }, { maxWait: 10_000, timeout: 60_000 }).catch(() => undefined);
  return {
    acquired: acquired.promise,
    /** "OK" bila perintah selesai, atau "ERR: ..." (mis. kebuntuan 40P01) — tidak melempar agar kegagalannya menjadi kegagalan assertion. */
    exec: (f: (tx: Tx) => Promise<unknown>) => new Promise<string>((res) => {
      next.resolve(async (tx) => { try { await f(tx); res("OK"); } catch (e) { res(`ERR: ${e instanceof Error ? e.message.split("\n").pop() : String(e)}`); } });
    }),
    commit: async () => { next.resolve(null); await done; },
  };
}

describe("R7-F6 (T2-7): pencatatan pengecualian ikut 'books_lock' bersama", () => {
  it("BALAPAN NYATA: pengecualian bertanggal di bulan yang sedang ditutup TIDAK dapat tercatat di sela pemeriksaan dan komit tutup buku — pencatatan menunggu, lalu tercatat SESUDAH komit", async () => {
    const target = ym(monthStart(D(60)));
    const paid = addDays(monthStart(D(60)), 3);
    await closeUpTo(target);
    const list = await getPeriodChecklist(fx.finance, target);
    expect(list.checks.filter((c) => c.severity === "HARD" && !c.ok), "kotak Pengecualian bersih sebelum menutup").toEqual([]);
    expect(list.checks.find((c) => c.id === "integration-exceptions")).toMatchObject({ ok: true, detail: "Bersih" });

    let recording: ReturnType<typeof record> | null = null;
    let outcome: string | null = null;
    let visibleDuringClose = -1;
    let openDuringClose = -1;
    hooks.beforeCloseAudit = async () => {
      // Daftar periksa sudah dihitung bersih; penutupan memegang kunci eksklusif dan hanya tinggal menulis audit + komit. Pada titik inilah web utama menolak sebuah pembayaran.
      recording = record(paid);
      outcome = await settleOrBlock(recording);
      visibleDuringClose = await prisma.integrationEvent.count();
      openDuringClose = await prisma.integrationEvent.count({ where: { status: "OPEN" } });
    };
    await closePeriod(fx.finance, { ...target, acknowledge: await ackOf(target), note: "Tutup bersamaan dengan pencatatan pengecualian" });

    expect(outcome, "pencatatan harus tertahan oleh kunci buku selama tutup buku belum komit").toBe("MENUNGGU_KUNCI");
    expect(visibleDuringClose, "tak ada baris pengecualian yang sudah komit selagi tutup buku berjalan").toBe(0);
    expect(openDuringClose).toBe(0);
    // Sesudah tutup buku komit, pencatatan berjalan: pengecualian tercatat (bukan hilang) dan bulan tetap TERTUTUP — urutannya jelas: tutup buku dulu, pengecualian sesudahnya.
    const saved = await recording!;
    expect(saved).toMatchObject({ attempts: 1, reason: "PRICE_MISMATCH" });
    expect(await periodStatus(target)).toBe("CLOSED");
    expect(await prisma.integrationEvent.count({ where: { status: "OPEN" } })).toBe(1);
    // Bulan berikutnya kini diblokir butir wajib itu sampai pengecualian diselesaikan (efek yang dijelaskan di panduan bab 29).
    const next = ym(addDays(monthStart(D(60)), 40));
    expect((await getPeriodChecklist(fx.finance, next)).checks.find((c) => c.id === "integration-exceptions")).toMatchObject({ ok: false, severity: "HARD" });
  }, 120_000);

  it("kunci BERSAMA: selama transaksi lain memegang 'books_lock' bersama (pembayaran/pencatatan lain yang sedang berjalan), pencatatan pengecualian tetap selesai tanpa menunggu", async () => {
    const paid = addDays(monthStart(D(60)), 3);
    const holder = holdBooksLock("shared");
    await holder.acquired;
    const r = record(paid);
    try {
      const outcome = await settleOrBlock(r, 5_000);
      expect(outcome, "kunci eksklusif akan menahan pencatatan di belakang pemegang kunci bersama").toBe("SELESAI");
    } finally {
      await holder.commit();
    }
    expect(await r).toMatchObject({ attempts: 1 });
    expect(await prisma.integrationEvent.count({ where: { status: "OPEN" } })).toBe(1);
  }, 60_000);

  it("urutan kunci: pencatatan menunggu kunci buku TANPA memegang kunci baris — transaksi yang memegang kunci bersama lalu memperbarui baris (pola Proses ulang) tidak tertahan oleh tutup buku yang antre dan pencatatan ulang baris yang sama", async () => {
    const target = ym(monthStart(D(60)));
    const paid = addDays(monthStart(D(60)), 3);
    await closeUpTo(target);
    const externalId = `midtrans:${randomUUID()}`, orderId = randomUUID();
    const first = await record(paid, externalId, orderId); // baris OPEN yang sudah ada (jalur PEMBARUAN pada pencatatan ulang)
    expect(first).toMatchObject({ attempts: 1 });
    const rowId = first!.id;
    const ack = await ackOf(target);

    const holder = holdBooksLock("shared"); // meniru transaksi pemrosesan: kunci bersama lebih dulu, baris pengecualian kemudian
    await holder.acquired;
    let closing: Promise<AppError | null> = Promise.resolve(null);
    let recording: ReturnType<typeof record> = Promise.resolve(null);
    try {
      closing = err(closePeriod(fx.finance, { ...target, acknowledge: ack, note: "Tutup antre di belakang pemegang kunci bersama" }));
      expect(await waitForWaiter("ExclusiveLock"), "tutup buku antre menunggu kunci eksklusif").toBe(true);
      recording = record(paid, externalId, orderId); // pencatatan ulang baris yang sama (kiriman ulang web yang ditolak lagi)
      expect(await waitForWaiter("ShareLock"), "pencatatan antre di belakang tutup buku yang menunggu").toBe(true);

      // Pencatatan yang sedang menunggu kunci buku BELUM boleh memegang kunci baris (urutan: kunci buku dulu, baru baris). `SKIP LOCKED` melewati baris yang dikunci/diubah transaksi lain:
      // baris itu harus masih bebas. Urutan terbalik membuat transaksi pemrosesan (kunci bersama, lalu baris) menunggu pencatatan yang menunggu antrean di belakang penutupan yang menunggu
      // transaksi pemrosesan itu — siklus yang baru diurai PostgreSQL setelah `deadlock_timeout`, yaitu penundaan yang tidak boleh terjadi.
      const free = await prisma.$queryRaw<{ id: string }[]>`SELECT id FROM integration_events WHERE id = ${rowId}::uuid FOR UPDATE SKIP LOCKED`;
      expect(free, "pencatatan yang menunggu kunci buku tidak boleh sudah memegang kunci baris").toHaveLength(1);

      // Pemegang kunci bersama kini menyentuh baris itu (seperti closeOpenExceptionsTx): harus langsung berhasil.
      const touched = await holder.exec((tx) => tx.$executeRaw`UPDATE integration_events SET "lastSeenAt" = now() WHERE id = ${rowId}::uuid`);
      expect(touched, "pemegang kunci bersama tidak boleh terkunci oleh pencatatan yang sedang antre").toBe("OK");
    } finally {
      await holder.commit(); // selalu dilepas, juga bila assertion di atas gagal (agar tidak menahan tes berikutnya)
    }

    // Penutupan melihat pengecualian OPEN dan menolak (409); pencatatan selesai sebagai pembaruan (percobaan 2). Tidak ada yang membeku.
    const refused = await closing;
    expect(refused).toMatchObject({ status: 409 });
    expect(refused!.message).toMatch(/1 pengecualian integrasi OPEN/);
    const rewritten = await recording;
    expect(rewritten, "pencatatan tidak boleh dikorbankan sebagai korban kebuntuan (null = penulisan gagal)").not.toBeNull();
    expect(rewritten).toMatchObject({ attempts: 2 });
    expect(await periodStatus(target)).not.toBe("CLOSED");
  }, 120_000);

  it("serentak: tutup buku dan sejumlah pencatatan pengecualian berbeda dilepas bersamaan — semua selesai (tidak membeku), tak ada pencatatan hilang, hasil penutupan salah satu dari dua yang sah", async () => {
    const target = ym(monthStart(D(60)));
    const paid = addDays(monthStart(D(60)), 3);
    await closeUpTo(target);
    const ack = await ackOf(target);
    const recordings = Array.from({ length: 6 }, () => record(paid));
    const closing = err(closePeriod(fx.finance, { ...target, acknowledge: ack, note: "Tutup serentak dengan pencatatan pengecualian" }));
    const results = await Promise.all(recordings);
    const refused = await closing;
    expect(results.every((r) => r !== null && r.attempts === 1)).toBe(true);
    expect(await prisma.integrationEvent.count({ where: { status: "OPEN" } })).toBe(6);
    if (refused) {
      // Sebagian pengecualian sudah komit sebelum daftar periksa dihitung: penutupan ditolak karena butir wajib (bukan galat lain), bulan tetap terbuka.
      expect(refused).toMatchObject({ status: 409 });
      expect(refused.message).toMatch(/pengecualian integrasi OPEN bertanggal bayar/);
      expect(await periodStatus(target)).not.toBe("CLOSED");
    } else {
      // Penutupan menang lebih dulu: semua pencatatan menunggu lalu tercatat sesudahnya.
      expect(await periodStatus(target)).toBe("CLOSED");
    }
  }, 120_000);
});
