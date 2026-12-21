import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { prisma } from "@/server/db";
import { demiChefInput, resetDb, seedFixtures, type Fixtures } from "../helpers/db";
import { createDraft } from "@/server/services/invoices";
import { lockInvoice } from "@/server/services/invoice-lock";

/**
 * R6-B4 (audit PR #6 A-11): urutan kunci baku 'books_lock' (bersama) → baris invoice. `lockInvoice` (dipakai semua jalur aplikasi yang mengunci
 * baris invoice) kini mengambil kunci bersama lebih dulu — sama dengan trigger rencana pengakuan (C-02) — sehingga tidak ada lagi urutan terbalik
 * (baris invoice → books_lock) yang dapat saling mengunci dengan penutupan/pembekuan (books_lock eksklusif).
 */
let fx: Fixtures;
beforeEach(async () => { await resetDb(); fx = await seedFixtures({ finance: true, openingDate: "2026-01-01" }); });
afterAll(async () => { await prisma.$disconnect(); });

const booksLockKey = async () => (await prisma.$queryRawUnsafe<{ k: number }[]>(`SELECT hashtext('books_lock') AS k`))[0]!.k;

describe("R6-B4 urutan kunci books_lock → baris invoice", () => {
  it("di dalam transaksi lockInvoice memegang kunci penasihat books_lock BERSAMA", async () => {
    const inv = await createDraft(fx.finance, demiChefInput(fx, { invoiceDate: "2026-12-10" }));
    const key = await booksLockKey();
    const modes = await prisma.$transaction(async (tx) => {
      await lockInvoice(tx, inv.id);
      return tx.$queryRawUnsafe<{ mode: string }[]>(`SELECT mode FROM pg_locks WHERE locktype = 'advisory' AND pid = pg_backend_pid() AND objid = (${key}::bigint & 4294967295)::oid`);
    });
    expect(modes.map((m) => m.mode)).toEqual(["ShareLock"]);
  });

  it("selama penutupan memegang books_lock EKSKLUSIF, lockInvoice menunggu SEBELUM mengunci baris invoice (baris tetap bebas)", async () => {
    const inv = await createDraft(fx.finance, demiChefInput(fx, { invoiceDate: "2026-12-10" }));
    let release!: () => void;
    const holding = new Promise<void>((r) => { release = r; });
    let closerReady!: () => void;
    const ready = new Promise<void>((r) => { closerReady = r; });
    const closer = prisma.$transaction(async (tx) => {
      await tx.$executeRawUnsafe(`SELECT pg_advisory_xact_lock(hashtext('books_lock'))`);
      closerReady();
      await holding;
    }, { timeout: 20_000 });
    await ready;
    let locked = false;
    const writer = prisma.$transaction(async (tx) => { await lockInvoice(tx, inv.id); locked = true; }, { timeout: 20_000 });
    await new Promise((r) => setTimeout(r, 500));
    expect(locked).toBe(false); // menunggu books_lock
    // baris invoice belum dikunci penulis → dapat dikunci tanpa menunggu (NOWAIT tidak gagal)
    await expect(prisma.$transaction((tx) => tx.$queryRawUnsafe(`SELECT id FROM invoices WHERE id = '${inv.id}'::uuid FOR UPDATE NOWAIT`))).resolves.toBeTruthy();
    release();
    await closer;
    await writer;
    expect(locked).toBe(true);
  });
});
