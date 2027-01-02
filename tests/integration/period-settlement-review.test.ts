import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { prisma } from "@/server/db";
import { resetDb } from "../helpers/db";
import { D, TODAY, addDays } from "../helpers/participant-payload";
import { csv, csvLine, importCsv, setPaidAt, settlementWorld, type SettlementWorld } from "../helpers/settlement";
import { reviewSettlementMatch } from "@/server/services/integration-settlement-review";
import { countSettlementAttention } from "@/server/services/integration-settlement";
import { closePeriod, getPeriodChecklist } from "@/server/services/periods";
import { periodEnd } from "@/lib/accounting/periods";
import { AppError } from "@/server/errors";
import type { Actor } from "@/server/actor";

/**
 * R7-E3 (keputusan CEO #123 + #121): butir PERINGATAN (SOFT) `settlement-review` pada daftar periksa tutup buku — pembayaran web SELISIH, atau BELUM dicocokkan lebih dari 2 hari,
 * bertanggal bayar ≤ akhir bulan, yang BELUM diberi catatan tinjauan. SATU definisi dengan lonceng dan ringkasan harian (`countSettlementAttention`, opsi `paidThrough`), bukan salinan.
 * PERINGATAN, bukan penghalang: bulan tetap dapat ditutup bila diakui dengan catatan. Hilang setelah ditinjau; kembali bila impor berikutnya mengubah alasan selisih (dibuka kembali).
 * Tanpa pembayaran web (integrasi tidak dipakai) butir ini lolos. Pembayaran web NYATA (route mesin bertanda tangan); laporan settlement SINTETIS; tanggal bayar baris pencocokan diatur
 * lewat `setPaidAt` agar jatuh di bulan yang sudah berakhir (hanya baris pencocokan, bukan pembayarannya).
 *
 * HITUNG TANGAN (bulan dasar BM = bulan dari D(45), berakhir BM_END; semua dibayar > 2 hari lalu; bruto Rp1.004.440, laporan salah = Rp1.000.000):
 *   A  SELISIH nominal  dibayar tanggal 10 BM              ┐ termasuk bulan BM
 *   B  BELUM dicocokkan dibayar tanggal 12 BM (umur > 2 hari)┘
 *   E  COCOK            dibayar tanggal 14 BM → tidak pernah dihitung
 *   D  SELISIH nominal  dibayar tanggal 10 bulan BERIKUTNYA → hanya BM+1 dan sesudahnya
 *   C  BELUM dicocokkan dibayar kemarin (umur 1 hari) → belum terlambat, tidak dihitung bulan mana pun
 *   Bulan sebelum BM : 0 (bersih) · BM : A + B = 2 (1 selisih + 1 belum) · BM+1 : A + B + D = 3 (2 selisih + 1 belum)
 *   Tinjau A → BM 1 · tinjau B → BM 0 (bersih; BM+1 tetap 1 karena D) · impor laporan refund untuk A → alasan berubah → BM 1 lagi.
 */
let w: SettlementWorld;
const ADMIN = () => w.fx.admin;
const FIN = () => w.fx.finance;
const ID = "settlement-review";
const trx = (m: string) => `${m.toLowerCase()}-trx`;
const wrong = (m: string) => csvLine(m, trx(m), "1000000.00");
const ok = (m: string) => csvLine(m, trx(m), "1004440.00");
const refund = (m: string) => csvLine(m, trx(m), "1004440.00", "refund");
const ym = (iso: string) => ({ year: Number(iso.slice(0, 4)), month: Number(iso.slice(5, 7)) });
const monthStart = (iso: string) => `${iso.slice(0, 8)}01`;
const nextMonthStart = (iso: string) => addDays(`${periodEnd(ym(iso).year, ym(iso).month)}`, 1);
const endOf = (iso: string) => periodEnd(ym(iso).year, ym(iso).month);
const wib = (day: string, hh = "10") => `${day}T${hh}:00:00+07:00`;
const BM = monthStart(D(45)); // bulan dasar (sudah lama berakhir, sesudah bulan mulai pembukuan D(60))
const NM = nextMonthStart(BM);
const itemOf = async (iso: string) => (await getPeriodChecklist(FIN(), ym(iso))).checks.find((c) => c.id === ID)!;
const err = async (p: Promise<unknown>) => (await p.then(() => null, (e: unknown) => e)) as AppError | null;
const rv = (actor: Actor, p: { paymentId: string }, key: string, reason = "Sudah dicek di dashboard Midtrans, dicatat manual") => reviewSettlementMatch(actor, p.paymentId, { reason, reasonAtReview: key });

/** Skenario baku A..E (lihat kepala berkas). */
async function scenario() {
  const A = await w.web("PS-A"); await setPaidAt("PS-A", wib(addDays(BM, 9)));
  const B = await w.web("PS-B"); await setPaidAt("PS-B", wib(addDays(BM, 11)));
  const E = await w.web("PS-E"); await setPaidAt("PS-E", wib(addDays(BM, 13)));
  const Dd = await w.web("PS-D"); await setPaidAt("PS-D", wib(addDays(NM, 9)));
  const C = await w.web("PS-C"); await setPaidAt("PS-C", wib(D(1), "12"));
  await importCsv(ADMIN(), csv(wrong("PS-A"), wrong("PS-D"), ok("PS-E")));
  return { A, B, C, D: Dd, E };
}
/** Tutup berurutan dari bulan mulai pembukuan (bulan D(60)) sampai SEBELUM `target`; peringatan diakui. Butir WAJIB harus bersih. */
async function closeUpTo(target: { year: number; month: number }) {
  let { year: y, month: m } = ym(D(60));
  while (!(y === target.year && m === target.month)) {
    const list = await getPeriodChecklist(FIN(), { year: y, month: m });
    expect(list.checks.filter((c) => c.severity === "HARD" && !c.ok), `${y}-${m}`).toEqual([]);
    await closePeriod(FIN(), { year: y, month: m, acknowledge: list.checks.filter((c) => c.severity === "SOFT" && !c.ok).map((c) => c.id), note: `Tutup ${y}-${m}` });
    m += 1; if (m > 12) { m = 1; y += 1; }
  }
}

beforeEach(async () => {
  await resetDb();
  w = await settlementWorld();
});
afterEach(() => { vi.restoreAllMocks(); });

describe("R7-E3: butir PERINGATAN 'pembayaran web SELISIH / belum dicocokkan > 2 hari yang belum ditinjau' (hitung tangan)", () => {
  it("tanpa pembayaran web (integrasi tidak dipakai) → lolos; ada tetapi semuanya COCOK / belum terlambat → lolos", async () => {
    expect(await itemOf(BM)).toMatchObject({ id: ID, severity: "SOFT", ok: true, detail: "Bersih" });
    expect(await itemOf(TODAY)).toMatchObject({ ok: true });
    const E = await w.web("PS-E"); await setPaidAt("PS-E", wib(addDays(BM, 13)));
    const C = await w.web("PS-C"); await setPaidAt("PS-C", wib(D(1), "12"));
    await importCsv(ADMIN(), csv(ok("PS-E")));
    expect([E.paymentId, C.paymentId].every(Boolean)).toBe(true);
    expect(await itemOf(BM)).toMatchObject({ ok: true });
    expect(await itemOf(TODAY)).toMatchObject({ ok: true, detail: "Bersih" }); // C baru 1 hari: belum terlambat
  });

  it("BM: A (selisih) + B (belum > 2 hari) = 2; BM+1: + D = 3; bulan sebelum BM: bersih; E (COCOK) dan C (baru) tidak pernah dihitung", async () => {
    await scenario();
    const before = await itemOf(addDays(BM, -1));
    expect(before).toMatchObject({ ok: true, detail: "Bersih" });
    const bm = await itemOf(BM);
    expect(bm).toMatchObject({ id: ID, severity: "SOFT", ok: false });
    expect(bm.label).toBe("Tidak ada pembayaran web SELISIH atau belum dicocokkan > 2 hari yang belum ditinjau (tanggal bayar ≤ akhir bulan)");
    expect(bm.detail).toBe(
      `2 pembayaran web bertanggal bayar ≤ ${endOf(BM)} belum ditinjau (1 selisih, 1 belum dicocokkan > 2 hari): buka Pencocokan settlement (/integration-settlement), impor laporan settlement terbaru atau beri catatan tinjauan (Tinjau) bila selisihnya sudah ditangani`,
    );
    expect((await itemOf(NM)).detail).toMatch(/^3 pembayaran web bertanggal bayar ≤ \d{4}-\d{2}-\d{2} belum ditinjau \(2 selisih, 1 belum dicocokkan > 2 hari\)/);
    // Bulan ini (tanggal hari ini ada di dalamnya): sama dengan hitungan lonceng — C (kemarin) tetap belum terlambat.
    expect((await itemOf(TODAY)).detail).toMatch(/^3 pembayaran web/);
    // SATU hitungan: sama persis dengan hitungan bersama yang dipakai lonceng, dibatasi tanggal bayar ≤ akhir bulan.
    expect(await countSettlementAttention(prisma, new Date(), { paidThrough: endOf(BM) })).toEqual({ staleUnmatched: 1, mismatch: 1, staleDays: 2 });
    expect(await countSettlementAttention(prisma, new Date())).toEqual({ staleUnmatched: 1, mismatch: 2, staleDays: 2 });
  });

  it("ditinjau → hilang: tinjau A → BM 1; tinjau B → BM bersih (BM+1 tetap 1: D belum ditinjau); butir lain tidak ikut berubah", async () => {
    const p = await scenario();
    await rv(ADMIN(), p.A, "NOMINAL_BERBEDA");
    expect((await itemOf(BM)).detail).toMatch(/^1 pembayaran web .* \(0 selisih, 1 belum dicocokkan > 2 hari\)/);
    await rv(FIN(), p.B, "BELUM_DICOCOKKAN"); // Finance Manager (cadangan, #117) meninjau
    expect(await itemOf(BM)).toMatchObject({ ok: true, detail: "Bersih" });
    expect((await itemOf(NM)).detail).toMatch(/^1 pembayaran web .* \(1 selisih, 0 belum dicocokkan > 2 hari\)/);
    await rv(ADMIN(), p.D, "NOMINAL_BERBEDA");
    expect(await itemOf(NM)).toMatchObject({ ok: true });
    expect(await itemOf(TODAY)).toMatchObject({ ok: true });
  });

  it("dibuka kembali: impor yang mengubah alasan selisih membuat butir muncul lagi; impor yang tidak mengubah keadaan tidak", async () => {
    const p = await scenario();
    await rv(ADMIN(), p.A, "NOMINAL_BERBEDA"); await rv(ADMIN(), p.B, "BELUM_DICOCOKKAN");
    expect(await itemOf(BM)).toMatchObject({ ok: true });
    await importCsv(ADMIN(), csv(wrong("PS-A")), "sama.csv"); // keadaan SAMA (selisih nominal): catatan tetap berlaku
    expect(await itemOf(BM)).toMatchObject({ ok: true });
    await importCsv(ADMIN(), csv(refund("PS-A")), "refund.csv"); // nominal → refund: alasan berubah, tinjauan lama tidak berlaku
    const reopened = await itemOf(BM);
    expect(reopened).toMatchObject({ ok: false });
    expect(reopened.detail).toMatch(/^1 pembayaran web .* \(1 selisih, 0 belum dicocokkan > 2 hari\)/);
    await rv(ADMIN(), p.A, "REFUND_CHARGEBACK", "Refund sudah dicatat manual pada invoice");
    expect(await itemOf(BM)).toMatchObject({ ok: true });
  });

  it("ambang '> 2 hari': tepat 2 hari belum terlambat (tidak dihitung), 3 hari terlambat; SELISIH dihitung berapa pun umurnya", async () => {
    await w.web("PS-2"); await setPaidAt("PS-2", wib(D(2), "09"));
    expect(await itemOf(TODAY)).toMatchObject({ ok: true });
    await w.web("PS-3"); await setPaidAt("PS-3", wib(D(3), "09"));
    const d3 = await itemOf(TODAY);
    expect(d3).toMatchObject({ ok: false });
    expect(d3.detail).toMatch(/^1 pembayaran web .* \(0 selisih, 1 belum dicocokkan > 2 hari\)/);
    await w.web("PS-0"); await setPaidAt("PS-0", wib(TODAY, "00"));
    await importCsv(ADMIN(), csv(wrong("PS-0"))); // dibayar hari ini lalu SELISIH: dihitung walau baru
    expect((await itemOf(TODAY)).detail).toMatch(/^2 pembayaran web .* \(1 selisih, 1 belum dicocokkan > 2 hari\)/);
  });

  it("waktu bayar tidak diketahui: SELISIH tetap dihitung (gagal-aman) di bulan mana pun; belum dicocokkan tanpa waktu bayar tidak dihitung", async () => {
    await w.web("PS-N"); await setPaidAt("PS-N", null);
    await w.web("PS-M"); await setPaidAt("PS-M", null);
    await importCsv(ADMIN(), csv(wrong("PS-N")));
    expect((await itemOf(addDays(BM, -40))).detail).toMatch(/^1 pembayaran web .* \(1 selisih, 0 belum dicocokkan > 2 hari\)/);
    expect((await itemOf(BM)).detail).toMatch(/^1 pembayaran web/);
  });
});

describe("R7-E3: butir settlement-review adalah PERINGATAN, bukan penghalang tutup buku", () => {
  it("ada butir gagal → closable tetap true; tanpa pengakuan ditolak (validasi menyebut butirnya); dengan pengakuan + catatan → ditutup dan tersimpan di peringatan yang diakui", async () => {
    await scenario();
    const target = ym(BM);
    await closeUpTo(target);
    const list = await getPeriodChecklist(FIN(), target);
    expect(list.checks.filter((c) => c.severity === "HARD" && !c.ok)).toEqual([]);
    expect(list.checks.find((c) => c.id === ID)).toMatchObject({ severity: "SOFT", ok: false });
    expect(list.closable).toBe(true);
    const others = list.checks.filter((c) => c.severity === "SOFT" && !c.ok && c.id !== ID).map((c) => c.id);
    const refused = await err(closePeriod(FIN(), { year: target.year, month: target.month, acknowledge: others, note: "Tutup tanpa mengakui peringatan settlement" }));
    expect(refused).toMatchObject({ code: "VALIDATION" });
    expect(refused!.message).toMatch(/Akui peringatan berikut sebelum menutup: .*pembayaran web SELISIH atau belum dicocokkan/);
    expect(await prisma.accountingPeriod.count({ where: { year: target.year, month: target.month, status: "CLOSED" } })).toBe(0);
    await closePeriod(FIN(), { year: target.year, month: target.month, acknowledge: [...others, ID], note: "Selisih settlement diakui, dicek di dashboard Midtrans" });
    const row = await prisma.accountingPeriod.findFirstOrThrow({ where: { year: target.year, month: target.month } });
    expect(row.status).toBe("CLOSED");
    expect((row.acknowledged as { id: string; detail: string }[]).find((a) => a.id === ID)?.detail).toMatch(/^2 pembayaran web/);
  });

  it("sesudah ditinjau butirnya hijau: bulan ditutup TANPA mengakui apa pun untuk butir ini (tidak ada di peringatan yang diakui)", async () => {
    const p = await scenario();
    await rv(ADMIN(), p.A, "NOMINAL_BERBEDA"); await rv(ADMIN(), p.B, "BELUM_DICOCOKKAN");
    const target = ym(BM);
    await closeUpTo(target);
    const list = await getPeriodChecklist(FIN(), target);
    expect(list.checks.find((c) => c.id === ID)).toMatchObject({ ok: true });
    await closePeriod(FIN(), { year: target.year, month: target.month, acknowledge: list.checks.filter((c) => c.severity === "SOFT" && !c.ok).map((c) => c.id), note: "Tinjauan settlement lengkap" });
    const row = await prisma.accountingPeriod.findFirstOrThrow({ where: { year: target.year, month: target.month } });
    expect(row.status).toBe("CLOSED");
    expect((row.acknowledged as { id: string }[]).map((a) => a.id)).not.toContain(ID);
  });
});
