import { beforeEach, describe, expect, it } from "vitest";
import { prisma } from "@/server/db";
import { resetDb } from "../helpers/db";
import { D } from "../helpers/participant-payload";
import { importCsv, setPaidAt, settlementWorld, type SettlementWorld } from "../helpers/settlement";
import { countSettlementAttention, listSettlementMatches } from "@/server/services/integration-settlement";
import { reviewSettlementMatch } from "@/server/services/integration-settlement-review";
import { getNotifications } from "@/server/services/notifications";
import type { AppError } from "@/server/errors";

/**
 * R7-G2 (audit tahap 3, saran T3-2): rincian alasan LENGKET (REFUND_CHARGEBACK dan FRAUD_BUKAN_ACCEPT) memuat ID transaksi baris yang bermasalah, jadi refund/fraud transaksi LAIN dengan status
 * dan nominal yang sama BUKAN keadaan yang sama dengan yang sudah ditinjau Finance: baris pencocokan ditulis ulang (UPDATED_SELISIH, batch baru) dan tinjauan lama gugur. Bukti IDENTIK (ID, status,
 * nominal sama) tetap sama walau letak baris, nama berkas, atau tanggalnya berbeda, dan berkas yang sama diimpor ulang ditolak (409) tanpa mengubah apa pun. Seluruh alur dengan basis data nyata.
 *
 * HITUNG TANGAN (bruto Rp1.004.440 per pembayaran; ID transaksi yang dikirim web = "<order id huruf kecil>-trx"; semua kolom tanggal = Settlement Time; baris data bernomor 2, 3, ... karena judul = baris 1):
 *   A  : berkas 1 = settlement 10 Jan (ID web)                           ⇒ COCOK
 *        berkas 2 = refund X (ID "…-rf1") 15 Jan                         ⇒ SELISIH REFUND_CHARGEBACK, rincian memuat ID "…-rf1"; ditinjau Finance ⇒ lonceng 0
 *        berkas 3 = refund Y (ID "…-rf2") 20 Jan, status dan nominal SAMA ⇒ UPDATED_SELISIH (batch berkas 3), rincian memuat ID "…-rf2" dan "(+1 baris bermasalah lain)"; tinjauan gugur ⇒ lonceng 1
 *        ditinjau lagi ⇒ 0; berkas 4 = refund Y lagi di baris 3, berkas dan tanggal (21 Jan) lain ⇒ TIDAK berubah; laporan lama (settlement 10 Jan, jam lain) ⇒ TIDAK berubah; berkas 3 ⇒ 409
 *   B  : capture + challenge ber-ID "…-c1" 10 Jan ditinjau ⇒ capture + challenge ber-ID "…-c2" 12 Jan ⇒ UPDATED_SELISIH, tinjauan gugur; bukti identik (ID "…-c2") 13 Jan ⇒ TIDAK berubah
 *   C  : berkas TANPA kolom ID transaksi: refund 15 Jan ⇒ rincian tanpa ID; refund lain 18 Jan tanpa ID ⇒ TIDAK berubah (tanpa ID ↔ tanpa ID); berkas BER-kolom ID: refund 20 Jan ⇒ UPDATED_SELISIH (konservatif)
 *   D  : ID 100 em dash (di-escape menjadi 200), nama berkas 200 karakter, status 60 karakter: rincian TERSIMPAN tepat 500 karakter, memuat ID utuh dan penanda lengket; impor ulang laporan lama ⇒ TIDAK berubah
 *   E  : (susulan, temuan peninjau) fraud status "challenge — LENGKET: x" (memuat penanda rincian; teks itu di-escape pada rincian: "challenge \— LENGKET: x"): capture ber-ID "…-e1" 10 Jan ditinjau ⇒ capture dengan teks
 *        fraud sama ber-ID "…-e2" 12 Jan ⇒ UPDATED_SELISIH, tinjauan gugur (dulu: rincian terpotong di dalam teks fraud, ID hilang, dianggap keadaan sama); bukti identik ("…-e2") 13 Jan ⇒ TIDAK berubah
 */
let w: SettlementWorld;
const ADMIN = () => w.fx.admin;
const FIN = () => w.fx.finance;
const HDR = "Order ID,Transaction ID,Payment Type,Settlement Time,Gross Amount,Status";
const HDR_NOID = "Order ID,Payment Type,Settlement Time,Gross Amount,Status";
const HDR_FRAUD = `${HDR},Fraud Status`;
const ln = (mid: string, dateText: string, status = "settlement", gross = "1004440", trx = `${mid.toLowerCase()}-trx`) => `${mid},${trx},bank_transfer,${dateText},${gross},${status}`;
const lnFraud = (mid: string, dateText: string, status: string, fraud: string, trx?: string) => `${ln(mid, dateText, status, "1004440", trx)},${fraud}`;
const lnNoId = (mid: string, dateText: string, status = "settlement") => `${mid},bank_transfer,${dateText},1004440,${status}`;
const file = (...rows: string[]) => [HDR, ...rows].join("\n");
const fileFraud = (...rows: string[]) => [HDR_FRAUD, ...rows].join("\n");
const fileNoId = (...rows: string[]) => [HDR_NOID, ...rows].join("\n");
const J10 = "2027-01-10 03:00:00", J10b = "2027-01-10 04:00:00", J12 = "2027-01-12 03:00:00", J13 = "2027-01-13 03:00:00", J15 = "2027-01-15 03:00:00", J18 = "2027-01-18 03:00:00";
const J20 = "2027-01-20 03:00:00", J21 = "2027-01-21 03:00:00", J25 = "2027-01-25 03:00:00";

const matchOf = (mid: string) => prisma.integrationSettlementMatch.findFirstOrThrow({ where: { midtransOrderId: mid } });
const reviewsOf = (paymentId: string) => prisma.integrationSettlementReview.findMany({ where: { paymentId }, orderBy: { seq: "asc" } });
const pay = async (mid: string) => { const p = await w.web(mid); await setPaidAt(mid, `${D(9)}T09:00:00+07:00`); return p; };
const bell = async () => Object.fromEntries((await getNotifications(ADMIN())).filter((n) => n.id.startsWith("settlement-")).map((n) => [n.id, n.count]));
const unreviewed = async () => (await countSettlementAttention()).mismatch;
const tab = async () => (await listSettlementMatches(ADMIN(), { status: "SELISIH", pageSize: 100 })).items;
const rv = (p: { paymentId: string }, key: string, reason = "Diperiksa di dashboard Midtrans, ditangani manual") => reviewSettlementMatch(FIN(), p.paymentId, { reason, reasonAtReview: key });
const err = async (p: Promise<unknown>): Promise<AppError> => { try { await p; } catch (e) { return e as AppError; } throw new Error("seharusnya ditolak"); };

beforeEach(async () => {
  await resetDb();
  w = await settlementWorld();
});

describe("T3-2: refund/fraud transaksi LAIN dengan status dan nominal sama membuka tinjauan; bukti identik tidak", () => {
  it("A (contoh audit): refund X ditinjau → refund Y (status dan nominal sama) ⇒ ditulis ulang, tinjauan gugur di semua konsumen; ditinjau lagi; bukti identik, laporan lama, dan berkas yang sama ⇒ tidak mengubah apa pun", async () => {
    const A = await pay("SIM-G2A");
    await importCsv(ADMIN(), file(ln("SIM-G2A", J10)), "a-10jan.csv");
    expect((await matchOf("SIM-G2A")).status).toBe("COCOK");

    const x = await importCsv(ADMIN(), file(ln("SIM-G2A", J15, "refund", "1004440", "sim-g2a-rf1")), "a-refund-x.csv");
    expect(x.changes).toEqual([expect.objectContaining({ change: "CHANGED_TO_SELISIH", from: "COCOK", to: "SELISIH", reason: "REFUND_CHARGEBACK" })]);
    expect(x.rows[0]!.detail).toBe('Refund / chargeback di laporan Midtrans: Status di laporan "refund" (nominal Rp1.004.440), ID transaksi "sim-g2a-rf1"');
    const mx = await matchOf("SIM-G2A");
    expect(mx.reasonDetail).toBe('Baris 2, tanggal 2027-01-15: Status di laporan "refund" (nominal Rp1.004.440), ID transaksi "sim-g2a-rf1" — LENGKET: belum ada baris bertanggal setelah 2027-01-15 yang menyatakan lain');
    expect(mx.batchId).toBe(x.batch.id);
    expect(await unreviewed()).toBe(1);
    await rv(A, "REFUND_CHARGEBACK", "Refund X diperiksa di dashboard Midtrans, ditangani manual");
    expect(await unreviewed()).toBe(0);
    expect(await bell()).toEqual({});

    // refund Y: transaksi LAIN, status "refund" dan nominal Rp1.004.440 sama — sebelum perbaikan dianggap keadaan sama (UNCHANGED, tinjauan atas X tetap berlaku)
    const y = await importCsv(ADMIN(), file(ln("SIM-G2A", J20, "refund", "1004440", "sim-g2a-rf2")), "a-refund-y.csv");
    expect(y.changes).toEqual([expect.objectContaining({ change: "UPDATED_SELISIH", from: "SELISIH", to: "SELISIH", reason: "REFUND_CHARGEBACK" })]);
    expect(y.counts).toMatchObject({ mismatch: 1, changed: 0 }); // penulisan ulang SELISIH → SELISIH bukan pembalikan keputusan
    const my = await matchOf("SIM-G2A");
    expect(my.batchId).toBe(y.batch.id);
    expect(my.batchId).not.toBe(mx.batchId);
    expect(my.reasonDetail).toBe('Baris 2, tanggal 2027-01-20: Status di laporan "refund" (nominal Rp1.004.440), ID transaksi "sim-g2a-rf2" (+1 baris bermasalah lain) — LENGKET: belum ada baris bertanggal setelah 2027-01-20 yang menyatakan lain');
    expect(my.reportAmount).toBe(1_004_440n);
    // tinjauan atas X tidak berlaku lagi: batchIdAtReview ≠ batchId, status tinjauan kembali "belum ditinjau" di semua konsumen
    expect((await reviewsOf(A.paymentId)).map((r) => [r.seq, r.reasonAtReview, r.batchIdAtReview])).toEqual([[1, "REFUND_CHARGEBACK", x.batch.id]]);
    expect(await unreviewed()).toBe(1);
    expect(await bell()).toEqual({ "settlement-mismatch": 1 });
    expect((await listSettlementMatches(ADMIN(), {})).summary.selisihBelumDitinjau).toBe(1);
    expect((await tab())[0]).toMatchObject({ reviewed: false, review: null, reason: "REFUND_CHARGEBACK" });
    expect((await tab())[0]!.reviews.map((r) => [r.seq, r.current])).toEqual([[1, false]]);
    expect(await prisma.auditLog.count({ where: { action: "integration.settlement.mismatch" } })).toBe(1); // satu catatan: penulisan ulang Y (X dicatat sebagai status-changed)
    expect(await prisma.auditLog.count({ where: { action: "integration.settlement.status-changed" } })).toBe(1);

    await rv(A, "REFUND_CHARGEBACK", "Refund Y diperiksa di dashboard Midtrans, ditangani manual");
    expect(await unreviewed()).toBe(0);
    const before = await matchOf("SIM-G2A");

    // bukti IDENTIK (ID "…-rf2", status, nominal sama) di berkas lain: baris bergeser ke baris 3, tanggal 21 Jan, nama berkas lain ⇒ tidak berubah, tinjauan seq 2 tetap berlaku
    const same = await importCsv(ADMIN(), file(ln("ASING-1", J10), ln("SIM-G2A", J21, "refund", "1004440", "sim-g2a-rf2")), "a-refund-y-lagi.csv");
    expect(same.changes).toEqual([]);
    expect(await matchOf("SIM-G2A")).toEqual(before);
    // laporan lama diunduh ulang (settlement 10 Jan, jam lain): refund Y kini dari RIWAYAT, inti bukti sama
    const old = await importCsv(ADMIN(), file(ln("SIM-G2A", J10b)), "a-lama.csv");
    expect(old.changes).toEqual([]);
    expect(await matchOf("SIM-G2A")).toEqual(before);
    // berkas yang SAMA (byte per byte) dengan berkas refund Y diimpor ulang: ditolak, tidak ada yang berubah
    const dup = await err(importCsv(ADMIN(), file(ln("SIM-G2A", J20, "refund", "1004440", "sim-g2a-rf2")), "a-refund-y-salinan.csv"));
    expect(dup.extra).toMatchObject({ reason: "FILE_ALREADY_IMPORTED", batchId: y.batch.id });
    expect(await matchOf("SIM-G2A")).toEqual(before);
    expect(await unreviewed()).toBe(0);
    expect((await tab())[0]).toMatchObject({ reviewed: true });
    expect((await reviewsOf(A.paymentId)).map((r) => r.seq)).toEqual([1, 2]);
  });

  it("B (fraud): capture + challenge ber-ID c1 ditinjau → capture + challenge ber-ID c2 (alasan, fraud status, nominal sama) ⇒ ditulis ulang, tinjauan gugur; bukti identik (ID c2, tanggal lain) ⇒ tidak berubah", async () => {
    const B = await pay("SIM-G2B");
    await importCsv(ADMIN(), fileFraud(lnFraud("SIM-G2B", J10, "capture", "challenge", "sim-g2b-c1")), "b-c1.csv");
    const m1 = await matchOf("SIM-G2B");
    expect([m1.status, m1.reasonCode]).toEqual(["SELISIH", "FRAUD_BUKAN_ACCEPT"]);
    expect(m1.reasonDetail).toContain('Status capture dengan fraud status "challenge" di laporan, ID transaksi "sim-g2b-c1"');
    await rv(B, "FRAUD_BUKAN_ACCEPT", "Challenge c1 diperiksa di dashboard Midtrans");
    expect(await unreviewed()).toBe(0);

    const c2 = await importCsv(ADMIN(), fileFraud(lnFraud("SIM-G2B", J12, "capture", "challenge", "sim-g2b-c2")), "b-c2.csv");
    expect(c2.changes).toEqual([expect.objectContaining({ change: "UPDATED_SELISIH", reason: "FRAUD_BUKAN_ACCEPT" })]);
    const m2 = await matchOf("SIM-G2B");
    expect(m2.batchId).toBe(c2.batch.id);
    expect(m2.reasonDetail).toContain('ID transaksi "sim-g2b-c2"');
    expect(m2.reasonDetail).not.toContain("sim-g2b-c1");
    expect(await unreviewed()).toBe(1);
    expect(await bell()).toEqual({ "settlement-mismatch": 1 });
    await rv(B, "FRAUD_BUKAN_ACCEPT", "Challenge c2 diperiksa di dashboard Midtrans");
    expect(await unreviewed()).toBe(0);

    const same = await importCsv(ADMIN(), fileFraud(lnFraud("ASING-2", J10, "capture", "accept"), lnFraud("SIM-G2B", J13, "capture", "challenge", "sim-g2b-c2")), "b-c2-lagi.csv");
    expect(same.changes).toEqual([]);
    expect((await matchOf("SIM-G2B")).batchId).toBe(c2.batch.id);
    expect(await unreviewed()).toBe(0);
  });

  it("C (tanpa ID): berkas TANPA kolom ID transaksi ⇒ rincian tanpa ID; tanpa ID ↔ tanpa ID ⇒ sama; lalu berkas BER-kolom ID ⇒ dibandingkan konservatif (ditulis ulang)", async () => {
    const C = await pay("SIM-G2C");
    await importCsv(ADMIN(), fileNoId(lnNoId("SIM-G2C", J15, "refund")), "c-tanpa-id-1.csv");
    const m1 = await matchOf("SIM-G2C");
    expect([m1.status, m1.reasonCode]).toEqual(["SELISIH", "REFUND_CHARGEBACK"]);
    expect(m1.reasonDetail).toBe('Baris 2, tanggal 2027-01-15: Status di laporan "refund" (nominal Rp1.004.440)');
    await rv(C, "REFUND_CHARGEBACK");
    expect(await unreviewed()).toBe(0);

    const again = await importCsv(ADMIN(), fileNoId(lnNoId("SIM-G2C", J18, "refund")), "c-tanpa-id-2.csv");
    expect(again.changes).toEqual([]); // tanpa ID di kedua sisi: bukti sama
    expect((await matchOf("SIM-G2C")).batchId).toBe(m1.batchId);
    expect(await unreviewed()).toBe(0);

    const withId = await importCsv(ADMIN(), file(ln("SIM-G2C", J20, "refund", "1004440", "sim-g2c-trx")), "c-ber-id.csv");
    expect(withId.changes).toEqual([expect.objectContaining({ change: "UPDATED_SELISIH", reason: "REFUND_CHARGEBACK" })]); // ID hadir hanya di satu sisi ⇒ tulis ulang
    expect((await matchOf("SIM-G2C")).reasonDetail).toContain('ID transaksi "sim-g2c-trx"');
    expect(await unreviewed()).toBe(1);
  });

  it("E (susulan, teks fraud berpenanda): fraud status 'challenge — LENGKET: x' ber-ID e1 ditinjau → ID e2 (alasan, teks fraud, nominal sama) ⇒ ditulis ulang, tinjauan gugur; bukti identik (ID e2, tanggal/baris lain) ⇒ tidak berubah", async () => {
    const Ep = await pay("SIM-G2E");
    const marked = "challenge — LENGKET: x";
    const e1 = await importCsv(ADMIN(), fileFraud(lnFraud("SIM-G2E", J10, "capture", marked, "sim-g2e-e1")), "e-e1.csv");
    const m1 = await matchOf("SIM-G2E");
    expect([m1.status, m1.reasonCode]).toEqual(["SELISIH", "FRAUD_BUKAN_ACCEPT"]);
    expect(m1.batchId).toBe(e1.batch.id);
    expect(m1.reasonDetail).toBe('Baris 2, tanggal 2027-01-10: Status capture dengan fraud status "challenge \\— LENGKET: x" di laporan, ID transaksi "sim-g2e-e1"');
    await rv(Ep, "FRAUD_BUKAN_ACCEPT", "Challenge e1 diperiksa di dashboard Midtrans");
    expect(await unreviewed()).toBe(0);

    const e2 = await importCsv(ADMIN(), fileFraud(lnFraud("SIM-G2E", J12, "capture", marked, "sim-g2e-e2")), "e-e2.csv");
    expect(e2.changes).toEqual([expect.objectContaining({ change: "UPDATED_SELISIH", reason: "FRAUD_BUKAN_ACCEPT" })]);
    const m2 = await matchOf("SIM-G2E");
    expect(m2.batchId).toBe(e2.batch.id);
    expect(m2.reasonDetail).toContain('fraud status "challenge \\— LENGKET: x" di laporan, ID transaksi "sim-g2e-e2" (+1 baris bermasalah lain) — LENGKET: ');
    expect(m2.reasonDetail).not.toContain("sim-g2e-e1");
    expect((await reviewsOf(Ep.paymentId)).map((r) => [r.seq, r.batchIdAtReview])).toEqual([[1, e1.batch.id]]);
    expect(await unreviewed()).toBe(1);
    expect(await bell()).toEqual({ "settlement-mismatch": 1 });
    expect((await tab())[0]).toMatchObject({ reviewed: false, review: null, reason: "FRAUD_BUKAN_ACCEPT" });
    await rv(Ep, "FRAUD_BUKAN_ACCEPT", "Challenge e2 diperiksa di dashboard Midtrans");
    expect(await unreviewed()).toBe(0);

    const same = await importCsv(ADMIN(), fileFraud(lnFraud("ASING-3", J10, "capture", "accept"), lnFraud("SIM-G2E", J13, "capture", marked, "sim-g2e-e2")), "e-e2-lagi.csv");
    expect(same.changes).toEqual([]);
    expect((await matchOf("SIM-G2E")).batchId).toBe(e2.batch.id);
    expect(await unreviewed()).toBe(0);
    expect((await reviewsOf(Ep.paymentId)).map((r) => r.seq)).toEqual([1, 2]);
  });

  it("D (panjang): ID 100 em dash (di-escape menjadi 200), nama berkas 200 karakter, status 60 karakter ⇒ rincian tersimpan tepat 500 karakter dengan ID utuh dan penanda lengket; laporan lama diunduh ulang ⇒ tidak berubah", async () => {
    const Dp = await pay("SIM-G2D");
    const longName = `${"x".repeat(196)}.csv`;
    expect(longName).toHaveLength(200);
    const longId = "—".repeat(100);
    const dotted = `${".".repeat(54)}refund`; // 60 karakter; tetap refund
    // berkas 1: refund 15 Jan (ID 100 em dash, status 60 karakter) + pending 12 Jan ⇒ SELISIH REFUND_CHARGEBACK
    await importCsv(ADMIN(), file(ln("SIM-G2D", J15, dotted, "1004440", longId), ln("SIM-G2D", J12, "pending")), longName);
    // berkas 2: settlement 20 Jan menggantikan refund ⇒ COCOK; berkas 3: pending 25 Jan (lebih baru, bermasalah) ⇒ refund lengket berlaku lagi, dasarnya dari RIWAYAT berkas 1 (nama 200 karakter)
    await importCsv(ADMIN(), file(ln("SIM-G2D", J20)), "d-20jan.csv");
    expect((await matchOf("SIM-G2D")).status).toBe("COCOK");
    const back = await importCsv(ADMIN(), file(ln("SIM-G2D", J25, "pending")), "d-25jan.csv");
    expect(back.changes).toEqual([expect.objectContaining({ change: "CHANGED_TO_SELISIH", from: "COCOK", to: "SELISIH", reason: "REFUND_CHARGEBACK" })]);
    const m = await matchOf("SIM-G2D");
    const d = m.reasonDetail!;
    // HITUNG TANGAN: "Baris 2" 7 + " (berkas )" 10 + ", tanggal 2027-01-15: " 22 + inti [19 + 60 + 11 + 11 'Rp1.004.440' + 1 = 102; ', ID transaksi "' 16 + 200 + '"' 1 = 217] 319
    // + " (+2 baris bermasalah lain)" 27 + " — LENGKET: " 12 = 397 ⇒ nama berkas diberi sisa 500 − 397 = 103 = 102 karakter + "…"; penjelasan lengket terpotong seluruhnya.
    expect(d).toHaveLength(500);
    expect(d.startsWith(`Baris 2 (berkas ${"x".repeat(102)}…), tanggal 2027-01-15: Status di laporan "${dotted}" (nominal Rp1.004.440), ID transaksi "${"\\—".repeat(100)}" (+2 baris bermasalah lain) — LENGKET: `)).toBe(true);
    expect(d.endsWith(" — LENGKET: ")).toBe(true);
    const audit = (await prisma.auditLog.findMany({ where: { action: "integration.settlement.status-changed" }, orderBy: { createdAt: "desc" } }))[0]!;
    expect((audit.after as { basisFile: string }).basisFile).toBe(longName); // jejak audit: nama berkas asli utuh
    await rv(Dp, "REFUND_CHARGEBACK");
    expect(await unreviewed()).toBe(0);
    // laporan lama diunduh ulang: keputusan memakai rincian utuh (tidak terpotong) dan harus tetap SAMA dengan yang tersimpan terpotong
    const old = await importCsv(ADMIN(), file(ln("SIM-G2D", J10)), "d-lama.csv");
    expect(old.changes).toEqual([]);
    expect(await matchOf("SIM-G2D")).toEqual(m);
    expect(await unreviewed()).toBe(0);
  });
});
