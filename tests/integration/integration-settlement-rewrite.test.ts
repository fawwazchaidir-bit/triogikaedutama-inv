import { randomUUID } from "node:crypto";
import { beforeEach, describe, expect, it, vi } from "vitest";

// Kunci VAPID sungguhan harus ada SEBELUM env() pertama dibaca: ringkasan harian hanya berjalan bila notifikasi desktop aktif.
vi.hoisted(async () => {
  const webpush = (await import("web-push")).default;
  const k = webpush.generateVAPIDKeys();
  process.env.VAPID_PUBLIC_KEY = k.publicKey;
  process.env.VAPID_PRIVATE_KEY = k.privateKey;
  process.env.VAPID_SUBJECT = "mailto:admin@test.local";
});

import { prisma } from "@/server/db";
import { resetDb } from "../helpers/db";
import { D, TODAY, addDays } from "../helpers/participant-payload";
import { importCsv, setPaidAt, settlementWorld, type SettlementWorld } from "../helpers/settlement";
import { getNotifications } from "@/server/services/notifications";
import { countSettlementAttention, listSettlementMatches } from "@/server/services/integration-settlement";
import { reviewSettlementMatch } from "@/server/services/integration-settlement-review";
import { getPeriodChecklist } from "@/server/services/periods";
import { enqueueSettlementDigest } from "@/server/services/push";
import type { Actor } from "@/server/actor";

/**
 * R7-F3 (audit tahap 2, temuan T2-3; keputusan #121, #134): SELISIH → SELISIH dengan KODE ALASAN SAMA tidak boleh dianggap "tidak berubah" bila nominal laporan atau isi baris dasar berubah.
 * Sebelum perbaikan baris pencocokan (batchId, rincian, nominal laporan) tidak ditulis ulang, sehingga catatan tinjauan lama ("selisih biaya Rp2.500") tetap berlaku untuk selisih Rp5.000.000:
 * lonceng, ringkasan harian, kartu halaman, dan butir tutup buku tetap 0, dan halaman masih menampilkan rincian lama. Aturan baru: baris pencocokan DITULIS ULANG (batch baru, SQL UPDATE seperti
 * UPDATED_SELISIH yang sudah ada) bila kode alasan, nominal laporan, atau ISI baris dasar (status/ID transaksi/fraud) berubah — tinjauan lama gugur lewat `batchIdAtReview` (dihitung, catatan
 * tinjauan tidak pernah di-UPDATE). Bukan perubahan: letak baris/nama berkas/tanggal baris/jumlah baris bermasalah lain — impor ulang bukti yang sama tidak menggugurkan tinjauan.
 *
 * HITUNG TANGAN (bruto yang di-charge per pembayaran = Rp1.004.440; semua dibayar 9 hari lalu; baris data bernomor 2, 3, ... karena judul kolom = baris 1):
 *   P  : laporan 1 = Rp1.006.940 (selisih Rp2.500) → SELISIH NOMINAL_BERBEDA; ditinjau "selisih biaya" → semua konsumen 0
 *        laporan 2 = Rp6.004.440 (selisih Rp5.000.000), alasan SAMA → ditulis ulang: batch laporan 2, nominal laporan 6.004.440, rincian "selisih Rp5.000.000"; tinjauan gugur → 1 di
 *        lonceng, ringkasan harian, kartu halaman, dan butir tutup buku; tinjau lagi (seq 2) → 0.
 *        laporan 3 = Rp6.004.440 lagi di berkas lain (isi berbeda byte; baris P bergeser ke baris 4; tanggal baris lain) → TIDAK mengubah apa pun, tinjauan seq 2 tetap berlaku.
 *   S  : pending (STATUS_BUKAN_SETTLEMENT, nominal sama) ditinjau → laporan memuat "deny": isi baris dasar berubah → ditulis ulang, tinjauan gugur; "deny" lagi → tetap ditinjau.
 *   F  : capture/challenge 10 Jan (FRAUD_BUKAN_ACCEPT) ditinjau → capture/deny 12 Jan (alasan sama, fraud status berubah) → ditulis ulang; laporan lama (challenge 10 Jan saja) diimpor
 *        ulang → baris dasar sekarang dari RIWAYAT (nama berkas ikut di rincian) tetapi isinya sama → TIDAK ditulis ulang.
 */
let w: SettlementWorld;
const ADMIN = () => w.fx.admin;
const FIN = () => w.fx.finance;
const HDR = "Order ID,Transaction ID,Payment Type,Settlement Time,Gross Amount,Status";
const HDR_FRAUD = `${HDR},Fraud Status`;
const ln = (mid: string, dateText: string, status = "settlement", gross = "1004440", trx = `${mid.toLowerCase()}-trx`) => `${mid},${trx},bank_transfer,${dateText},${gross},${status}`;
const lnFraud = (mid: string, dateText: string, status: string, fraud: string) => `${ln(mid, dateText, status)},${fraud}`;
const file = (...rows: string[]) => [HDR, ...rows].join("\n");
const fileFraud = (...rows: string[]) => [HDR_FRAUD, ...rows].join("\n");
const J10 = "2027-01-10 03:00:00", J12 = "2027-01-12 03:00:00", J15 = "2027-01-15 03:00:00";

const matchOf = (mid: string) => prisma.integrationSettlementMatch.findFirstOrThrow({ where: { midtransOrderId: mid } });
const reviewsOf = (paymentId: string) => prisma.integrationSettlementReview.findMany({ where: { paymentId }, orderBy: { seq: "asc" } });
const audits = (action: string) => prisma.auditLog.findMany({ where: { action }, orderBy: { createdAt: "asc" } });
const pay = async (mid: string) => { const p = await w.web(mid); await setPaidAt(mid, `${D(9)}T09:00:00+07:00`); return p; };
const rv = (actor: Actor, p: { paymentId: string }, key: string, reason = "Selisih biaya Midtrans, sudah dicek di dashboard") => reviewSettlementMatch(actor, p.paymentId, { reason, reasonAtReview: key });
const bells = async (a: Actor = ADMIN()) => Object.fromEntries((await getNotifications(a)).filter((n) => n.id.startsWith("settlement-")).map((n) => [n.id, n.count]));
const tab = async () => (await listSettlementMatches(ADMIN(), { status: "SELISIH", pageSize: 100 }));
const ym = { year: Number(TODAY.slice(0, 4)), month: Number(TODAY.slice(5, 7)) };
const closingItem = async () => (await getPeriodChecklist(FIN(), ym)).checks.find((c) => c.id === "settlement-review")!;
const KEY = { p256dh: "BNcRdreALRFXTkOOUHK1EtK2wtaz5Ry4YfYCA_0QTpQtUbVlUls0VJXg7A8u-Ts1XbjhazAkj7I99e8QcYP7DkM", auth: "tBHItJI5svbpez7KI4CCXg" };
const device = (userId: string) => prisma.pushSubscription.create({ data: { userId, endpoint: `https://fcm.googleapis.com/fcm/send/${randomUUID()}`, ...KEY, label: "Chrome di Windows" } });
/** Hari kerja berikutnya (atau hari ini bila hari kerja) pukul 10:00 WIB — ringkasan harian hanya berjalan hari kerja sesudah jam ringkasan. */
function nextWeekday10(): Date {
  for (let k = 0; k < 4; k++) {
    const day = addDays(TODAY, k);
    const d = new Date(`${day}T10:00:00+07:00`);
    const wd = new Date(`${day}T00:00:00Z`).getUTCDay();
    if (wd !== 0 && wd !== 6 && d.getTime() >= Date.now()) return d;
  }
  throw new Error("tidak ada hari kerja dalam 4 hari");
}
/** SATU definisi "perlu perhatian" dibaca lewat semua konsumen; semuanya harus memberi angka selisih yang sama (`n`) — hitungan bersama, lonceng, kartu halaman, butir tutup buku, ringkasan harian. */
async function expectAllConsumers(n: number, label: string) {
  expect(await countSettlementAttention(), `${label}: hitungan bersama`).toEqual({ staleUnmatched: 0, mismatch: n, staleDays: 2 });
  for (const a of [ADMIN(), FIN()]) expect(await bells(a), `${label}: lonceng ${a.role}`).toEqual(n === 0 ? {} : { "settlement-mismatch": n });
  expect((await listSettlementMatches(ADMIN(), {})).summary.selisihBelumDitinjau, `${label}: kartu halaman`).toBe(n);
  const item = await closingItem();
  expect(item.ok, `${label}: butir tutup buku (${item.detail})`).toBe(n === 0);
  if (n > 0) expect(item.detail).toMatch(new RegExp(`^${n} pembayaran web .* \\(${n} selisih, 0 belum dicocokkan > 2 hari\\)`));
  const next = nextWeekday10();
  const sent = await enqueueSettlementDigest(next);
  if (n === 0) expect(sent, `${label}: ringkasan harian`).toBe(0);
  else {
    expect(sent, `${label}: ringkasan harian`).toBe(2);
    const body = (await prisma.notificationOutbox.findMany({ where: { category: "integration.settlement" }, orderBy: { createdAt: "desc" }, take: 1 }))[0]!.body;
    expect(body).toBe(`${n} selisih settlement belum ditinjau. Impor laporan settlement terbaru dan tinjau daftarnya.`);
    await prisma.notificationOutbox.deleteMany({ where: { category: "integration.settlement" } }); // pengiriman berikutnya pada hari yang sama tidak terhalang kunci anti-ganda
  }
}

beforeEach(async () => {
  await resetDb();
  w = await settlementWorld();
  for (const u of [ADMIN(), FIN()]) await device(u.userId);
});

describe("T2-3: SELISIH → SELISIH beralasan sama dengan nominal laporan berbeda ditulis ulang; tinjauan lama gugur di SEMUA konsumen", () => {
  it("contoh audit: selisih Rp2.500 ditinjau 'selisih biaya' → laporan berikutnya Rp5.000.000 (alasan sama) ⇒ lonceng, ringkasan harian, kartu, butir tutup buku menyala lagi; halaman menampilkan rincian baru", async () => {
    const P = await pay("RW-P");
    const first = await importCsv(ADMIN(), file(ln("RW-P", J10, "settlement", "1006940")), "rw-laporan-1.csv");
    expect(first.changes).toEqual([expect.objectContaining({ change: "NEW_SELISIH", reason: "NOMINAL_BERBEDA" })]);
    const m1 = await matchOf("RW-P");
    expect([m1.status, m1.reasonCode, m1.reportAmount, m1.batchId]).toEqual(["SELISIH", "NOMINAL_BERBEDA", 1_006_940n, first.batch.id]);
    expect(m1.reasonDetail).toContain("selisih Rp2.500");
    await expectAllConsumers(1, "sebelum ditinjau");

    const note = await rv(FIN(), P, "NOMINAL_BERBEDA", "Selisih biaya Midtrans Rp2.500, sudah dicek di dashboard");
    expect(note).toMatchObject({ created: true, review: { seq: 1, current: true, reasonAtReview: "NOMINAL_BERBEDA" } });
    await expectAllConsumers(0, "sesudah ditinjau");
    expect((await tab()).items[0]).toMatchObject({ reviewed: true, reportAmount: 1_006_940 });

    // laporan berikutnya: selisih Rp5.000.000, ALASAN SAMA
    const second = await importCsv(ADMIN(), file(ln("RW-P", J12, "settlement", "6004440")), "rw-laporan-2.csv");
    expect(second.changes).toEqual([expect.objectContaining({ change: "UPDATED_SELISIH", from: "SELISIH", to: "SELISIH", reason: "NOMINAL_BERBEDA" })]); // sebelum perbaikan: changes = []
    const m2 = await matchOf("RW-P");
    expect([m2.status, m2.reasonCode, m2.reportAmount, m2.batchId]).toEqual(["SELISIH", "NOMINAL_BERBEDA", 6_004_440n, second.batch.id]);
    expect(m2.reasonDetail).toContain("selisih Rp5.000.000");
    expect(m2.reasonDetail).toContain("Rp6.004.440");
    expect(m2.settlementDate).toEqual(new Date("2027-01-12T00:00:00.000Z"));
    // tinjauan lama tidak diubah (append-only) tetapi tidak berlaku lagi
    const stored = await reviewsOf(P.paymentId);
    expect(stored.map((r) => [r.seq, r.reasonAtReview, r.batchIdAtReview])).toEqual([[1, "NOMINAL_BERBEDA", first.batch.id]]);
    await expectAllConsumers(1, "sesudah selisih baru");
    // halaman: rincian BARU dan tinjauan lama hanya riwayat
    const page = (await tab()).items[0]!;
    expect([page.reviewed, page.review, page.reviews.map((r) => [r.seq, r.current])]).toEqual([false, null, [[1, false]]]);
    expect(page).toMatchObject({ reportAmount: 6_004_440, reason: "NOMINAL_BERBEDA" });
    expect(page.reasonDetail).toContain("selisih Rp5.000.000");
    // audit: dua catatan mismatch (selisih awal + penulisan ulang), sebelum/sesudah memuat batch lama dan baru; bukan pembalikan keputusan
    const mismatch = await audits("integration.settlement.mismatch");
    expect(mismatch).toHaveLength(2);
    expect(mismatch[1]!.before).toMatchObject({ status: "SELISIH", reasonCode: "NOMINAL_BERBEDA", batchId: first.batch.id });
    expect(mismatch[1]!.after).toMatchObject({ status: "SELISIH", reasonCode: "NOMINAL_BERBEDA", batchId: second.batch.id, reportAmount: 6_004_440 });
    expect(await audits("integration.settlement.status-changed")).toHaveLength(0);

    // tinjau lagi keadaan yang baru: catatan baru (seq 2) menutupnya; yang lama tetap di riwayat
    expect(await rv(FIN(), P, "NOMINAL_BERBEDA", "Selisih Rp5.000.000 dicek: pelanggan membayar dua kali, dicatat manual")).toMatchObject({ created: true, review: { seq: 2, current: true } });
    await expectAllConsumers(0, "sesudah tinjauan kedua");
    expect((await tab()).items[0]!.reviews.map((r) => [r.seq, r.current])).toEqual([[2, true], [1, false]]);

    // impor ulang BUKTI YANG SAMA (berkas lain: isi berbeda byte; baris P bergeser ke baris 4; tanggal baris berbeda; baris lain tak dikenal): tidak mengubah apa pun, tinjauan seq 2 tetap berlaku
    const before = await matchOf("RW-P");
    const again = await importCsv(ADMIN(), file(ln("ASING-1", J10), ln("ASING-2", J10), ln("RW-P", J15, "settlement", "6004440"), ln("ASING-3", J15)), "rw-laporan-3.csv");
    expect(again.changes).toEqual([]);
    expect(again.counts).toMatchObject({ matched: 0, changed: 0, mismatch: 1, unknown: 3 });
    expect(await matchOf("RW-P")).toEqual(before); // seluruh baris pencocokan identik (batchId, rincian, nominal, tanggal)
    expect(await audits("integration.settlement.mismatch")).toHaveLength(2);
    await expectAllConsumers(0, "sesudah impor ulang yang sama");
    expect((await tab()).items[0]).toMatchObject({ reviewed: true });
  });

  it("nominal turun lagi: Rp6.004.440 ditinjau → Rp1.006.940 (alasan sama) juga menggugurkan tinjauan; hanya baris pencocokan pembayaran itu yang ditulis ulang (pembayaran lain di berkas yang sama tidak)", async () => {
    const A = await pay("RW-A"), B = await pay("RW-B");
    await importCsv(ADMIN(), file(ln("RW-A", J10, "settlement", "6004440"), ln("RW-B", J10, "settlement", "6004440")), "rw-a1.csv");
    await rv(ADMIN(), A, "NOMINAL_BERBEDA"); await rv(ADMIN(), B, "NOMINAL_BERBEDA");
    await expectAllConsumers(0, "keduanya ditinjau");
    const b0 = await matchOf("RW-B");
    const r = await importCsv(ADMIN(), file(ln("RW-A", J12, "settlement", "1006940"), ln("RW-B", J12, "settlement", "6004440")), "rw-a2.csv");
    expect(r.changes.map((c) => [c.midtransOrderId, c.change])).toEqual([["RW-A", "UPDATED_SELISIH"]]);
    expect(await matchOf("RW-B")).toEqual(b0); // nominal sama → tidak disentuh
    expect((await matchOf("RW-A")).reportAmount).toBe(1_006_940n);
    await expectAllConsumers(1, "hanya A yang terbuka lagi");
    expect(r.counts).toMatchObject({ mismatch: 2, changed: 0 }); // `changed` hanya pembalikan keputusan (COCOK ↔ SELISIH); penulisan ulang SELISIH → SELISIH bukan pembalikan
  });
});

describe("isi baris dasar yang berubah pada alasan sama juga menulis ulang (status teks, fraud); bukti yang sama tidak", () => {
  it("S: pending ditinjau → 'deny' (STATUS_BUKAN_SETTLEMENT, nominal sama) ditulis ulang; 'deny' lagi (berkas lain, tanggal lain) tidak", async () => {
    const S = await pay("RW-S");
    await importCsv(ADMIN(), file(ln("RW-S", J10, "pending")), "rw-s1.csv");
    expect((await matchOf("RW-S")).reasonCode).toBe("STATUS_BUKAN_SETTLEMENT");
    await rv(ADMIN(), S, "STATUS_BUKAN_SETTLEMENT", "Menunggu pelunasan pelanggan, dicatat");
    await expectAllConsumers(0, "pending ditinjau");
    const r = await importCsv(ADMIN(), file(ln("RW-S", J12, "deny")), "rw-s2.csv");
    expect(r.changes).toEqual([expect.objectContaining({ change: "UPDATED_SELISIH", reason: "STATUS_BUKAN_SETTLEMENT" })]);
    expect((await matchOf("RW-S")).reasonDetail).toContain('"deny"');
    await expectAllConsumers(1, "deny menggugurkan tinjauan pending");
    await rv(ADMIN(), S, "STATUS_BUKAN_SETTLEMENT", "Transaksi ditolak bank; pelanggan dihubungi");
    const batchAfterReview = (await matchOf("RW-S")).batchId;
    const same = await importCsv(ADMIN(), file(ln("ASING-9", J10), ln("RW-S", J15, "deny")), "rw-s3.csv");
    expect(same.changes).toEqual([]);
    expect((await matchOf("RW-S")).batchId).toBe(batchAfterReview);
    await expectAllConsumers(0, "deny lagi");
  });

  it("F (fraud, LENGKET): challenge 10 Jan ditinjau → deny 12 Jan (alasan sama) ditulis ulang; laporan LAMA (challenge saja) diimpor ulang — baris dasar kini dari riwayat, isi sama ⇒ tidak ditulis ulang", async () => {
    const F = await pay("RW-F");
    await importCsv(ADMIN(), fileFraud(lnFraud("RW-F", J10, "capture", "challenge")), "rw-f1.csv");
    expect((await matchOf("RW-F")).reasonCode).toBe("FRAUD_BUKAN_ACCEPT");
    await rv(FIN(), F, "FRAUD_BUKAN_ACCEPT", "Challenge dicek di dashboard, menunggu keputusan Midtrans");
    await expectAllConsumers(0, "challenge ditinjau");
    const r = await importCsv(ADMIN(), fileFraud(lnFraud("RW-F", J12, "capture", "deny")), "rw-f2.csv");
    expect(r.changes).toEqual([expect.objectContaining({ change: "UPDATED_SELISIH", reason: "FRAUD_BUKAN_ACCEPT" })]);
    const m = await matchOf("RW-F");
    expect([m.status, m.reasonCode, m.batchId]).toEqual(["SELISIH", "FRAUD_BUKAN_ACCEPT", r.batch.id]);
    expect(m.reasonDetail).toContain('"deny"');
    await expectAllConsumers(1, "deny menggugurkan tinjauan challenge");
    await rv(FIN(), F, "FRAUD_BUKAN_ACCEPT", "Deny dicek: transaksi dibatalkan Midtrans, dicatat manual");
    await expectAllConsumers(0, "deny ditinjau");

    // unduh ulang laporan lama (hanya challenge 10 Jan) — sidik berbeda; baris dasar keputusan sekarang berasal dari RIWAYAT (rincian memuat nama berkasnya), isinya sama
    const old = await importCsv(ADMIN(), fileFraud(lnFraud("RW-F", J10, "capture", "challenge"), lnFraud("ASING-7", J10, "capture", "accept")), "rw-f-lama.csv");
    expect(old.changes).toEqual([]);
    const after = await matchOf("RW-F");
    expect([after.batchId, after.reasonDetail]).toEqual([m.batchId, m.reasonDetail]);
    await expectAllConsumers(0, "laporan lama diimpor ulang");
  });

  it("T: ID transaksi lain (TRANSAKSI_BERBEDA) ditinjau → ID transaksi lain yang BERBEDA ditulis ulang; ID yang sama tidak", async () => {
    const T = await pay("RW-T");
    await importCsv(ADMIN(), file(ln("RW-T", J10, "settlement", "1004440", "trx-lain-1")), "rw-t1.csv");
    await rv(ADMIN(), T, "TRANSAKSI_BERBEDA", "ID transaksi pengganti dicek di dashboard");
    const same = await importCsv(ADMIN(), file(ln("ASING-5", J10), ln("RW-T", J12, "settlement", "1004440", "trx-lain-1")), "rw-t2.csv");
    expect(same.changes).toEqual([]);
    await expectAllConsumers(0, "ID sama");
    const r = await importCsv(ADMIN(), file(ln("RW-T", J15, "settlement", "1004440", "trx-lain-2")), "rw-t3.csv");
    expect(r.changes).toEqual([expect.objectContaining({ change: "UPDATED_SELISIH", reason: "TRANSAKSI_BERBEDA" })]);
    expect((await matchOf("RW-T")).reasonDetail).toContain("trx-lain-2");
    await expectAllConsumers(1, "ID berbeda");
  });
});
