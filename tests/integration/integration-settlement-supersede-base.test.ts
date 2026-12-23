import { beforeEach, describe, expect, it } from "vitest";
import { prisma } from "@/server/db";
import { resetDb } from "../helpers/db";
import { D } from "../helpers/participant-payload";
import { importCsv, setPaidAt, settlementWorld, type SettlementWorld } from "../helpers/settlement";
import { countSettlementAttention } from "@/server/services/integration-settlement";

/**
 * R7-F2 (audit tahap 2, temuan T2-2; keputusan #113, #134a): bila baris lengket (refund/chargeback, fraud bukan accept) DIGANTIKAN oleh baris sah yang lebih baru, keputusan atas berkas BARU
 * tidak boleh dibuang. Sebelum perbaikan fungsi langsung mengembalikan COCOK sehingga baris bermasalah lain di berkas yang sama (pending tanpa tanggal, nominal beda bertanggal 14 Jan, ...) diabaikan —
 * padahal tanpa riwayat refund berkas yang sama menghasilkan SELISIH. Aturan baru: penggantian hanya membatalkan baris LENGKET; hasil = keputusan berkas baru sendiri bila itu SELISIH
 * (alasan berkas baru dipakai), dan COCOK hanya bila berkas baru juga tidak memuat baris bermasalah. Berkas koreksi sesudahnya tetap dapat membalik (berkas terakhir menentukan, #134a).
 *
 * HITUNG TANGAN (bruto Rp1.004.440 per pembayaran; semua kolom tanggal = Settlement Time; baris data bernomor 2, 3, ... karena judul kolom = baris 1):
 *   A  : berkas 1 = refund 15 Jan                                              ⇒ SELISIH REFUND_CHARGEBACK
 *        berkas 2 = settlement 20 Jan (sah) + pending TANPA tanggal            ⇒ SELISIH STATUS_BUKAN_SETTLEMENT (baris 3), BUKAN COCOK; lonceng tetap menyala; rincian baris 20 Jan: "sesuai, tetapi SELISIH karena Baris 3 …"
 *        berkas 3 = koreksi: settlement 25 Jan saja                            ⇒ COCOK (25 Jan lebih baru dari refund 15 Jan; berkas terakhir tidak memuat baris bermasalah)
 *   A0 : berkas yang sama seperti berkas 2 tanpa riwayat refund                ⇒ SELISIH STATUS_BUKAN_SETTLEMENT dengan rincian alasan yang IDENTIK dengan A
 *   N  : refund 15 Jan, lalu settlement 20 Jan + nominal Rp1.000.000 bertanggal 14 Jan ⇒ SELISIH NOMINAL_BERBEDA (baris 3)
 *   T  : refund 15 Jan, lalu settlement 20 Jan + ID transaksi lain bertanggal 14 Jan   ⇒ SELISIH TRANSAKSI_BERBEDA
 *   OK : refund 15 Jan, lalu settlement 20 Jan + settlement 14 Jan sah + settlement tanpa tanggal ⇒ COCOK (semua baris berkas baru sah)
 *   F  : challenge 10 Jan (kolom Fraud Status), lalu capture-accept 12 Jan + pending tanpa tanggal ⇒ SELISIH STATUS_BUKAN_SETTLEMENT; tanpa pending ⇒ COCOK
 *   H  : refund 15 Jan dan settlement 20 Jan sudah tersimpan (COCOK), lalu berkas yang hanya memuat pending tanpa tanggal ⇒ SELISIH STATUS_BUKAN_SETTLEMENT (penggantinya dari riwayat)
 */
let w: SettlementWorld;
const ADMIN = () => w.fx.admin;
const HDR = "Order ID,Transaction ID,Payment Type,Settlement Time,Gross Amount,Status";
const HDR_FRAUD = `${HDR},Fraud Status`;
const ln = (mid: string, dateText: string, status = "settlement", gross = "1004440", trx = `${mid.toLowerCase()}-trx`) => `${mid},${trx},bank_transfer,${dateText},${gross},${status}`;
const lnFraud = (mid: string, dateText: string, status: string, fraud: string) => `${ln(mid, dateText, status)},${fraud}`;
const file = (...rows: string[]) => [HDR, ...rows].join("\n");
const fileFraud = (...rows: string[]) => [HDR_FRAUD, ...rows].join("\n");

const matchOf = (mid: string) => prisma.integrationSettlementMatch.findFirstOrThrow({ where: { midtransOrderId: mid } });
const audits = (action: string) => prisma.auditLog.findMany({ where: { action }, orderBy: { createdAt: "asc" } });
const state = async (mid: string) => { const r = await matchOf(mid); return [r.status, r.reasonCode] as const; };
const paid = async (mid: string) => { const p = await w.web(mid); await setPaidAt(mid, `${D(0)}T09:00:00+07:00`); return p; };

beforeEach(async () => {
  await resetDb();
  w = await settlementWorld();
});

describe("T2-2: baris lengket digantikan ⇒ keputusan atas berkas baru tetap berlaku (baris bermasalah lain tidak diabaikan)", () => {
  it("A + A0 (contoh audit): refund 15 Jan, lalu berkas (settlement 20 Jan + pending TANPA tanggal) ⇒ SELISIH STATUS_BUKAN_SETTLEMENT seperti berkas yang sama tanpa riwayat refund; lonceng tetap menyala; koreksi sesudahnya membalik", async () => {
    await paid("SIM-A");
    await paid("SIM-A0");
    await importCsv(ADMIN(), file(ln("SIM-A", "2027-01-15 03:00:00", "refund")), "a-refund.csv");
    expect(await state("SIM-A")).toEqual(["SELISIH", "REFUND_CHARGEBACK"]);
    expect(await countSettlementAttention()).toMatchObject({ mismatch: 1 });

    const second = await importCsv(ADMIN(), file(ln("SIM-A", "2027-01-20 03:00:00"), ln("SIM-A", "", "pending")), "a-baru.csv");
    expect(await state("SIM-A")).toEqual(["SELISIH", "STATUS_BUKAN_SETTLEMENT"]); // sebelum perbaikan: ["COCOK", null]
    expect(second.changes).toEqual([expect.objectContaining({ change: "UPDATED_SELISIH", from: "SELISIH", to: "SELISIH", reason: "STATUS_BUKAN_SETTLEMENT" })]);
    expect(second.rows.map((r) => r.outcome)).toEqual(["COCOK", "SELISIH"]); // hasil per baris tidak berubah: baris 20 Jan sah, pending bermasalah
    expect(second.rows[0]!.detail).toContain("pembayaran berstatus SELISIH karena Baris 3"); // baris 20 Jan sah, tetapi pembayaran SELISIH karena baris 3 (pending)
    expect(second.rows[1]!.detail).toContain("pending");
    const a = await matchOf("SIM-A");
    expect(a.reasonDetail).toContain("Baris 3");
    expect(a.reasonDetail).not.toContain("LENGKET"); // refund sudah digantikan; alasan sekarang milik berkas baru
    expect(await countSettlementAttention()).toMatchObject({ mismatch: 1 });
    // audit: impor 1 (SELISIH baru) + impor 2 (alasan berubah, SELISIH→SELISIH) = dua catatan mismatch; tidak ada COCOK palsu (sebelum perbaikan: satu status-changed ke COCOK dan lonceng padam)
    expect(await audits("integration.settlement.mismatch")).toHaveLength(2);
    expect(await audits("integration.settlement.matched")).toHaveLength(0);
    expect(await audits("integration.settlement.status-changed")).toHaveLength(0);

    // A0: berkas yang SAMA tanpa riwayat refund ⇒ keputusan dan alasan identik
    await importCsv(ADMIN(), file(ln("SIM-A0", "2027-01-20 03:00:00"), ln("SIM-A0", "", "pending")), "a0-baru.csv");
    const a0 = await matchOf("SIM-A0");
    expect([a0.status, a0.reasonCode]).toEqual(["SELISIH", "STATUS_BUKAN_SETTLEMENT"]);
    expect((a0.reasonDetail ?? "").replaceAll("SIM-A0", "SIM-A")).toBe((a.reasonDetail ?? "").replaceAll("SIM-A0", "SIM-A"));

    // koreksi (berkas terakhir menentukan): settlement 25 Jan saja ⇒ lebih baru dari refund 15 Jan dan tidak ada baris bermasalah ⇒ COCOK
    const fix = await importCsv(ADMIN(), file(ln("SIM-A", "2027-01-25 03:00:00")), "a-koreksi.csv");
    expect(fix.changes).toEqual([expect.objectContaining({ from: "SELISIH", to: "COCOK", change: "CHANGED_TO_COCOK" })]);
    expect(await state("SIM-A")).toEqual(["COCOK", null]);
    expect(await countSettlementAttention()).toMatchObject({ mismatch: 1 }); // tinggal A0
  });

  it("N dan T: nominal beda atau ID transaksi lain bertanggal 14 Jan (lebih lama dari refund 15 Jan) di berkas yang sama dengan settlement 20 Jan ⇒ SELISIH dengan alasan berkas baru", async () => {
    await paid("SIM-N");
    await paid("SIM-T");
    await importCsv(ADMIN(), file(ln("SIM-N", "2027-01-15 03:00:00", "refund"), ln("SIM-T", "2027-01-15 03:00:00", "refund")), "refund.csv");
    const r = await importCsv(ADMIN(), file(
      ln("SIM-N", "2027-01-20 03:00:00"), ln("SIM-N", "2027-01-14 03:00:00", "settlement", "1000000"),
      ln("SIM-T", "2027-01-20 03:00:00"), ln("SIM-T", "2027-01-14 03:00:00", "settlement", "1004440", "trx-lain"),
    ), "baru.csv");
    expect(await state("SIM-N")).toEqual(["SELISIH", "NOMINAL_BERBEDA"]);
    expect(await state("SIM-T")).toEqual(["SELISIH", "TRANSAKSI_BERBEDA"]);
    expect((await matchOf("SIM-N")).reasonDetail).toContain("Baris 3");
    expect((await matchOf("SIM-N")).reportAmount).toBe(1_000_000n);
    expect(r.changes.map((c) => c.change).sort()).toEqual(["UPDATED_SELISIH", "UPDATED_SELISIH"]);
    expect(await countSettlementAttention()).toMatchObject({ mismatch: 2 });
  });

  it("OK: berkas baru yang SEMUA barisnya sah (settlement 20 Jan, settlement 14 Jan, settlement tanpa tanggal) menggantikan refund 15 Jan ⇒ COCOK, dibalik dan diaudit", async () => {
    await paid("SIM-OK");
    await importCsv(ADMIN(), file(ln("SIM-OK", "2027-01-15 03:00:00", "refund")), "ok-refund.csv");
    const r = await importCsv(ADMIN(), file(ln("SIM-OK", "2027-01-20 03:00:00"), ln("SIM-OK", "2027-01-14 03:00:00"), ln("SIM-OK", "")), "ok-baru.csv");
    expect(r.changes).toEqual([expect.objectContaining({ from: "SELISIH", to: "COCOK", change: "CHANGED_TO_COCOK" })]);
    expect(await state("SIM-OK")).toEqual(["COCOK", null]);
    expect((await matchOf("SIM-OK")).settlementDate).toEqual(new Date("2027-01-20T00:00:00.000Z"));
    expect(await audits("integration.settlement.status-changed")).toHaveLength(1);
    expect(await countSettlementAttention()).toMatchObject({ mismatch: 0 });
  });

  it("F (fraud): challenge 10 Jan, lalu capture-accept 12 Jan + pending tanpa tanggal ⇒ SELISIH STATUS_BUKAN_SETTLEMENT; capture-accept 12 Jan saja ⇒ COCOK", async () => {
    await paid("SIM-F1");
    await paid("SIM-F2");
    await importCsv(ADMIN(), fileFraud(lnFraud("SIM-F1", "2027-01-10 03:00:00", "capture", "challenge"), lnFraud("SIM-F2", "2027-01-10 03:00:00", "capture", "challenge")), "f-challenge.csv");
    expect(await state("SIM-F1")).toEqual(["SELISIH", "FRAUD_BUKAN_ACCEPT"]);
    await importCsv(ADMIN(), fileFraud(lnFraud("SIM-F1", "2027-01-12 03:00:00", "capture", "accept"), lnFraud("SIM-F1", "", "pending", ""), lnFraud("SIM-F2", "2027-01-12 03:00:00", "capture", "accept")), "f-accept.csv");
    expect(await state("SIM-F1")).toEqual(["SELISIH", "STATUS_BUKAN_SETTLEMENT"]);
    expect(await state("SIM-F2")).toEqual(["COCOK", null]);
  });

  it("H: penggantinya sudah TERSIMPAN (refund 15 Jan dan settlement 20 Jan ⇒ COCOK) dan berkas baru hanya memuat pending tanpa tanggal ⇒ SELISIH STATUS_BUKAN_SETTLEMENT; berkas baru berisi refund 15 Jan lama saja ⇒ tetap COCOK", async () => {
    await paid("SIM-H");
    await paid("SIM-H2");
    for (const mid of ["SIM-H", "SIM-H2"]) {
      await importCsv(ADMIN(), file(ln(mid, "2027-01-15 03:00:00", "refund")), `${mid}-refund.csv`);
      await importCsv(ADMIN(), file(ln(mid, "2027-01-20 03:00:00")), `${mid}-sah.csv`);
      expect(await state(mid)).toEqual(["COCOK", null]);
    }
    await importCsv(ADMIN(), file(ln("SIM-H", "", "pending")), "h-pending.csv");
    expect(await state("SIM-H")).toEqual(["SELISIH", "STATUS_BUKAN_SETTLEMENT"]);
    // aturan E1 tidak berubah: laporan lama (refund 15 Jan) diunduh ulang sesudah settlement 20 Jan tersimpan tidak menurunkan; tidak ada baris bermasalah lain di berkas itu
    const reimport = await importCsv(ADMIN(), file(ln("SIM-H2", "2027-01-15 05:00:00", "refund")), "h2-ulang.csv"); // jam beda ⇒ sidik berkas beda, hari sama (kembar)
    expect(reimport.changes).toEqual([]);
    expect(await state("SIM-H2")).toEqual(["COCOK", null]);
  });

  it("urutan impor: refund 15 Jan dan berkas (settlement 20 Jan + pending tanpa tanggal) pada KEDUA urutan ⇒ keduanya berakhir SELISIH STATUS_BUKAN_SETTLEMENT bila berkas bermasalah diimpor TERAKHIR; bila refund yang terakhir (berkas yang hanya memuat refund lama yang sudah tergantikan) ⇒ COCOK menurut berkas terakhir menentukan (#134a)", async () => {
    await paid("SIM-O1");
    await paid("SIM-O2");
    const refund = (mid: string) => file(ln(mid, "2027-01-15 03:00:00", "refund"));
    const mixed = (mid: string) => file(ln(mid, "2027-01-20 03:00:00"), ln(mid, "", "pending"));
    await importCsv(ADMIN(), refund("SIM-O1"), "o1-refund.csv");
    await importCsv(ADMIN(), mixed("SIM-O1"), "o1-mixed.csv");
    await importCsv(ADMIN(), mixed("SIM-O2"), "o2-mixed.csv");
    await importCsv(ADMIN(), refund("SIM-O2"), "o2-refund.csv");
    expect(await state("SIM-O1")).toEqual(["SELISIH", "STATUS_BUKAN_SETTLEMENT"]);
    expect(await state("SIM-O2")).toEqual(["COCOK", null]);
  });
});
