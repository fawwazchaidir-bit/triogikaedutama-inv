import { beforeEach, describe, expect, it } from "vitest";
import { prisma } from "@/server/db";
import { resetDb } from "../helpers/db";
import { D } from "../helpers/participant-payload";
import { importCsv, setPaidAt, settlementWorld, type SettlementWorld } from "../helpers/settlement";
import { countSettlementAttention, listSettlementMatches } from "@/server/services/integration-settlement";
import { reviewSettlementMatch } from "@/server/services/integration-settlement-review";
import { getNotifications } from "@/server/services/notifications";

/**
 * R7-F5 (audit tahap 2, temuan T2-5; keputusan #134a): `judgeRow` memeriksa ID transaksi SEBELUM status, sehingga baris refund/chargeback yang membawa ID transaksi BERBEDA dari yang dikirim web dinilai
 * TRANSAKSI_BERBEDA (non-lengket) dan dapat terhapus oleh impor ulang laporan lama. Aturan baru: status refund/chargeback (dan fraud bukan accept pada baris capture) diperiksa SEBELUM ID transaksi,
 * sehingga kabar refund selalu REFUND_CHARGEBACK dan LENGKET walau ID transaksi barisnya berbeda; baris selain itu dengan ID berbeda tetap TRANSAKSI_BERBEDA (non-lengket, berkas terakhir menentukan).
 * Seluruh alur impor (riwayat, penggantian, audit, tinjauan, lonceng) dijalankan dengan basis data nyata.
 *
 * HITUNG TANGAN (bruto Rp1.004.440 per pembayaran; ID transaksi yang dikirim web = "<order id huruf kecil>-trx", ID "lain" = "<order id huruf kecil>-trx-lain"; semua kolom tanggal = Settlement Time;
 * baris data bernomor 2, 3, ... karena judul kolom = baris 1):
 *   A  : berkas 1 = settlement 10 Jan (ID benar)                   ⇒ COCOK
 *        berkas 2 = refund 15 Jan ber-ID LAIN                      ⇒ SELISIH REFUND_CHARGEBACK (bukan TRANSAKSI_BERBEDA); COCOK→SELISIH diaudit; lonceng menyala
 *        berkas 3 = laporan lama diunduh ulang (settlement 10 Jan, jam lain ⇒ sidik berkas lain) ⇒ TETAP SELISIH REFUND_CHARGEBACK, tanpa perubahan, tanpa audit baru, lonceng tetap 1
 *   B  : urutan terbalik: refund ber-ID lain 15 Jan lebih dulu, laporan 10 Jan menyusul ⇒ SELISIH REFUND_CHARGEBACK pada kedua langkah (tanpa perubahan pada langkah 2)
 *   C  : settlement 15 Jan ber-ID LAIN (bukan refund)              ⇒ SELISIH TRANSAKSI_BERBEDA (rincian memuat kedua ID); berkas koreksi (settlement 10 Jan, ID benar) ⇒ COCOK (tidak lengket);
 *        berkas ber-ID lain lagi ⇒ SELISIH TRANSAKSI_BERBEDA lagi (berkas terakhir menentukan, #134a)
 *   D  : refund ber-ID lain 15 Jan, lalu settlement 20 Jan (ID benar) ⇒ COCOK (baris lebih baru menggantikan, satu audit status-changed); refund 15 Jan diunduh ulang ⇒ tetap COCOK
 *   E  : capture + challenge 10 Jan ber-ID LAIN                    ⇒ SELISIH FRAUD_BUKAN_ACCEPT (lengket); settlement 5 Jan menyusul ⇒ tetap; capture + accept 12 Jan (ID benar) ⇒ COCOK
 *        kontrol: settlement 10 Jan ber-ID lain dengan fraud challenge (bukan capture) ⇒ TRANSAKSI_BERBEDA (kolom fraud hanya berlaku untuk capture)
 *   F  : settlement 12 Jan ber-ID lain ⇒ SELISIH TRANSAKSI_BERBEDA, ditinjau ⇒ semua konsumen 0; refund ber-ID lain 15 Jan ⇒ alasan berubah menjadi REFUND_CHARGEBACK ⇒ ditulis ulang, tinjauan gugur ⇒ 1;
 *        ditinjau lagi ⇒ 0; laporan lama (settlement 10 Jan ID benar) diimpor ulang ⇒ tidak mengubah apa pun, tinjauan tetap berlaku
 */
let w: SettlementWorld;
const ADMIN = () => w.fx.admin;
const HDR = "Order ID,Transaction ID,Payment Type,Settlement Time,Gross Amount,Status";
const HDR_FRAUD = `${HDR},Fraud Status`;
const ln = (mid: string, dateText: string, status = "settlement", gross = "1004440", trx = `${mid.toLowerCase()}-trx`) => `${mid},${trx},bank_transfer,${dateText},${gross},${status}`;
const lnFraud = (mid: string, dateText: string, status: string, fraud: string, trx?: string) => `${ln(mid, dateText, status, "1004440", trx)},${fraud}`;
const other = (mid: string) => `${mid.toLowerCase()}-trx-lain`;
const file = (...rows: string[]) => [HDR, ...rows].join("\n");
const fileFraud = (...rows: string[]) => [HDR_FRAUD, ...rows].join("\n");
const J05 = "2027-01-05 03:00:00", J10 = "2027-01-10 03:00:00", J10b = "2027-01-10 04:00:00", J12 = "2027-01-12 03:00:00", J15 = "2027-01-15 03:00:00", J15b = "2027-01-15 04:00:00", J20 = "2027-01-20 03:00:00";

const matchOf = (mid: string) => prisma.integrationSettlementMatch.findFirstOrThrow({ where: { midtransOrderId: mid } });
const audits = (action: string) => prisma.auditLog.findMany({ where: { action }, orderBy: { createdAt: "asc" } });
const state = async (mid: string) => { const r = await matchOf(mid); return [r.status, r.reasonCode] as const; };
const pay = async (mid: string) => { const p = await w.web(mid); await setPaidAt(mid, `${D(9)}T09:00:00+07:00`); return p; };
const bell = async () => Object.fromEntries((await getNotifications(ADMIN())).filter((n) => n.id.startsWith("settlement-")).map((n) => [n.id, n.count]));

beforeEach(async () => {
  await resetDb();
  w = await settlementWorld();
});

describe("T2-5: kabar refund/chargeback ber-ID transaksi lain tetap REFUND_CHARGEBACK dan lengket", () => {
  it("A (contoh audit): settlement 10 Jan, lalu refund 15 Jan ber-ID lain ⇒ SELISIH REFUND_CHARGEBACK; laporan lama diunduh ulang TIDAK membersihkannya (tanpa perubahan, tanpa audit baru, lonceng tetap menyala)", async () => {
    await pay("SIM-A");
    await importCsv(ADMIN(), file(ln("SIM-A", J10)), "a-10jan.csv");
    expect(await state("SIM-A")).toEqual(["COCOK", null]);

    const refund = await importCsv(ADMIN(), file(ln("SIM-A", J15, "refund", "1004440", other("SIM-A"))), "a-refund.csv");
    expect(await state("SIM-A")).toEqual(["SELISIH", "REFUND_CHARGEBACK"]); // sebelum perbaikan: ["SELISIH", "TRANSAKSI_BERBEDA"]
    expect(refund.changes).toEqual([expect.objectContaining({ change: "CHANGED_TO_SELISIH", from: "COCOK", to: "SELISIH", reason: "REFUND_CHARGEBACK" })]);
    expect(refund.rows.map((r) => r.outcome)).toEqual(["SELISIH"]);
    expect(refund.rows[0]!.detail).toContain("Refund / chargeback di laporan Midtrans");
    expect(refund.rows[0]!.detail).toContain('Status di laporan "refund"');
    const m1 = await matchOf("SIM-A");
    expect(m1.reasonDetail).toContain("Baris 2");
    expect(m1.reportAmount).toBe(1_004_440n);
    expect(await countSettlementAttention()).toMatchObject({ mismatch: 1 });
    expect(await bell()).toEqual({ "settlement-mismatch": 1 });
    expect(await audits("integration.settlement.status-changed")).toHaveLength(1);

    // laporan lama diunduh ulang: baris settlement 10 Jan yang sama (jam lain ⇒ sidik berkas lain)
    const reimport = await importCsv(ADMIN(), file(ln("SIM-A", J10b)), "a-ulang.csv");
    expect(reimport.changes).toEqual([]); // sebelum perbaikan: satu perubahan SELISIH → COCOK (kabar refund terhapus)
    expect(await state("SIM-A")).toEqual(["SELISIH", "REFUND_CHARGEBACK"]);
    const m2 = await matchOf("SIM-A");
    expect([m2.batchId, m2.reasonDetail, m2.reportAmount]).toEqual([m1.batchId, m1.reasonDetail, m1.reportAmount]); // baris pencocokan tidak disentuh
    expect(reimport.rows.map((r) => r.outcome)).toEqual(["COCOK"]); // baris 10 Jan sendiri sah; pembayaran tetap SELISIH karena refund
    expect(reimport.rows[0]!.detail).toContain("pembayaran berstatus SELISIH");
    expect(reimport.rows[0]!.detail).toContain("LENGKET");
    expect(await countSettlementAttention()).toMatchObject({ mismatch: 1 });
    expect(await bell()).toEqual({ "settlement-mismatch": 1 });
    expect(await audits("integration.settlement.status-changed")).toHaveLength(1); // tidak ada pembalikan baru
    expect(await audits("integration.settlement.matched")).toHaveLength(1); // hanya COCOK pertama (berkas 1)
  });

  it("B (urutan terbalik): refund ber-ID lain 15 Jan lebih dulu, laporan 10 Jan menyusul ⇒ SELISIH REFUND_CHARGEBACK pada kedua langkah; langkah kedua tidak mengubah apa pun", async () => {
    await pay("SIM-B");
    const first = await importCsv(ADMIN(), file(ln("SIM-B", J15, "refund", "1004440", other("SIM-B"))), "b-refund.csv");
    expect(first.changes).toEqual([expect.objectContaining({ change: "NEW_SELISIH", reason: "REFUND_CHARGEBACK" })]); // sebelum perbaikan: reason TRANSAKSI_BERBEDA
    expect(await state("SIM-B")).toEqual(["SELISIH", "REFUND_CHARGEBACK"]);
    const before = await matchOf("SIM-B");
    const second = await importCsv(ADMIN(), file(ln("SIM-B", J10)), "b-10jan.csv");
    expect(second.changes).toEqual([]); // sebelum perbaikan: SELISIH → COCOK
    expect(await state("SIM-B")).toEqual(["SELISIH", "REFUND_CHARGEBACK"]);
    expect((await matchOf("SIM-B")).batchId).toBe(before.batchId);
    expect(await countSettlementAttention()).toMatchObject({ mismatch: 1 });
  });

  it("D: refund ber-ID lain 15 Jan digantikan settlement 20 Jan (ID benar) ⇒ COCOK dengan satu audit pembalikan; refund 15 Jan diunduh ulang sesudahnya ⇒ tetap COCOK", async () => {
    await pay("SIM-D");
    await importCsv(ADMIN(), file(ln("SIM-D", J15, "refund", "1004440", other("SIM-D"))), "d-refund.csv");
    expect(await state("SIM-D")).toEqual(["SELISIH", "REFUND_CHARGEBACK"]);
    const fix = await importCsv(ADMIN(), file(ln("SIM-D", J20)), "d-20jan.csv");
    expect(fix.changes).toEqual([expect.objectContaining({ change: "CHANGED_TO_COCOK", from: "SELISIH", to: "COCOK" })]);
    expect(await state("SIM-D")).toEqual(["COCOK", null]);
    expect(await audits("integration.settlement.status-changed")).toHaveLength(1);
    const stale = await importCsv(ADMIN(), file(ln("SIM-D", J15b, "refund", "1004440", other("SIM-D"))), "d-refund-ulang.csv");
    expect(stale.changes).toEqual([]); // refund 15 Jan sudah tergantikan oleh settlement 20 Jan yang tersimpan
    expect(await state("SIM-D")).toEqual(["COCOK", null]);
    expect(await countSettlementAttention()).toMatchObject({ mismatch: 0 });
    expect(await audits("integration.settlement.status-changed")).toHaveLength(1);
  });

  it("E (fraud): capture + challenge ber-ID lain 10 Jan ⇒ SELISIH FRAUD_BUKAN_ACCEPT lengket (settlement lama menyusul tidak membersihkan); capture + accept 12 Jan ber-ID benar ⇒ COCOK; settlement + fraud challenge ber-ID lain tetap TRANSAKSI_BERBEDA", async () => {
    await pay("SIM-E");
    await pay("SIM-E2");
    await importCsv(ADMIN(), fileFraud(lnFraud("SIM-E", J10, "capture", "challenge", other("SIM-E")), lnFraud("SIM-E2", J10, "settlement", "challenge", other("SIM-E2"))), "e-challenge.csv");
    expect(await state("SIM-E")).toEqual(["SELISIH", "FRAUD_BUKAN_ACCEPT"]); // sebelum perbaikan: TRANSAKSI_BERBEDA
    expect(await state("SIM-E2")).toEqual(["SELISIH", "TRANSAKSI_BERBEDA"]); // kontrol: fraud hanya berlaku untuk baris capture
    const early = await importCsv(ADMIN(), fileFraud(lnFraud("SIM-E", J05, "settlement", "")), "e-lama.csv");
    expect(early.changes).toEqual([]);
    expect(await state("SIM-E")).toEqual(["SELISIH", "FRAUD_BUKAN_ACCEPT"]);
    const accept = await importCsv(ADMIN(), fileFraud(lnFraud("SIM-E", J12, "capture", "accept")), "e-accept.csv");
    expect(accept.changes).toEqual([expect.objectContaining({ change: "CHANGED_TO_COCOK", from: "SELISIH", to: "COCOK" })]);
    expect(await state("SIM-E")).toEqual(["COCOK", null]);
  });
});

describe("T2-5: baris BUKAN refund ber-ID lain tetap TRANSAKSI_BERBEDA (non-lengket)", () => {
  it("C: settlement ber-ID lain ⇒ SELISIH TRANSAKSI_BERBEDA dengan kedua ID di rincian; berkas koreksi membalik ke COCOK; berkas ber-ID lain berikutnya membalik lagi (berkas terakhir menentukan, #134a)", async () => {
    await pay("SIM-C");
    const first = await importCsv(ADMIN(), file(ln("SIM-C", J15, "settlement", "1004440", other("SIM-C"))), "c-lain.csv");
    expect(first.changes).toEqual([expect.objectContaining({ change: "NEW_SELISIH", reason: "TRANSAKSI_BERBEDA" })]);
    expect(first.rows[0]!.detail).toContain("ID transaksi berbeda");
    const m = await matchOf("SIM-C");
    expect(m.reasonDetail).toContain(`"${other("SIM-C")}"`);
    expect(m.reasonDetail).toContain('"sim-c-trx"');
    const fix = await importCsv(ADMIN(), file(ln("SIM-C", J10)), "c-koreksi.csv");
    expect(fix.changes).toEqual([expect.objectContaining({ change: "CHANGED_TO_COCOK", from: "SELISIH", to: "COCOK" })]); // tidak lengket: koreksi bertanggal lebih awal pun membalik
    expect(await state("SIM-C")).toEqual(["COCOK", null]);
    const again = await importCsv(ADMIN(), file(ln("SIM-C", J15b, "settlement", "1004440", other("SIM-C"))), "c-lain-lagi.csv");
    expect(again.changes).toEqual([expect.objectContaining({ change: "CHANGED_TO_SELISIH", from: "COCOK", to: "SELISIH", reason: "TRANSAKSI_BERBEDA" })]);
    expect(await state("SIM-C")).toEqual(["SELISIH", "TRANSAKSI_BERBEDA"]);
  });
});

describe("T2-5 × tinjauan (#121): alasan yang berubah menjadi REFUND_CHARGEBACK membuka tinjauan; impor ulang laporan lama tidak", () => {
  it("F: TRANSAKSI_BERBEDA ditinjau ⇒ 0; refund ber-ID lain ⇒ alasan berubah, tinjauan gugur ⇒ 1; ditinjau lagi ⇒ 0; laporan lama diimpor ulang ⇒ tetap 0 dan tidak ada perubahan", async () => {
    const f = await pay("SIM-F");
    await importCsv(ADMIN(), file(ln("SIM-F", J12, "settlement", "1004440", other("SIM-F"))), "f-lain.csv");
    expect(await state("SIM-F")).toEqual(["SELISIH", "TRANSAKSI_BERBEDA"]);
    await reviewSettlementMatch(ADMIN(), f.paymentId, { reason: "ID transaksi pengganti dicek di dashboard", reasonAtReview: "TRANSAKSI_BERBEDA" });
    expect(await countSettlementAttention()).toMatchObject({ mismatch: 0 });

    const refund = await importCsv(ADMIN(), file(ln("SIM-F", J15, "refund", "1004440", other("SIM-F"))), "f-refund.csv");
    expect(refund.changes).toEqual([expect.objectContaining({ change: "UPDATED_SELISIH", from: "SELISIH", to: "SELISIH", reason: "REFUND_CHARGEBACK" })]); // sebelum perbaikan: UNCHANGED (ID lain yang sama, tinjauan tetap berlaku)
    expect(await state("SIM-F")).toEqual(["SELISIH", "REFUND_CHARGEBACK"]);
    expect(await countSettlementAttention()).toMatchObject({ mismatch: 1 });
    expect(await bell()).toEqual({ "settlement-mismatch": 1 });
    expect((await listSettlementMatches(ADMIN(), { status: "SELISIH", pageSize: 100 })).items.map((x) => x.reason)).toEqual(["REFUND_CHARGEBACK"]);

    await reviewSettlementMatch(ADMIN(), f.paymentId, { reason: "Refund diperiksa di dashboard Midtrans, ditangani manual", reasonAtReview: "REFUND_CHARGEBACK" });
    expect(await countSettlementAttention()).toMatchObject({ mismatch: 0 });
    const m = await matchOf("SIM-F");
    const old = await importCsv(ADMIN(), file(ln("SIM-F", J10)), "f-lama.csv"); // laporan lama (ID benar, lebih awal) bukan cara membersihkan
    expect(old.changes).toEqual([]);
    const after = await matchOf("SIM-F");
    expect([after.status, after.reasonCode, after.batchId]).toEqual(["SELISIH", "REFUND_CHARGEBACK", m.batchId]);
    expect(await countSettlementAttention()).toMatchObject({ mismatch: 0 }); // tinjauan seq 2 tetap berlaku
  });
});
