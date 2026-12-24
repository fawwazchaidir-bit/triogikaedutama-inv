import { beforeEach, describe, expect, it } from "vitest";
import { prisma } from "@/server/db";
import { resetDb } from "../helpers/db";
import { D } from "../helpers/participant-payload";
import { importCsv, setPaidAt, settlementWorld, type SettlementWorld } from "../helpers/settlement";
import { countSettlementAttention } from "@/server/services/integration-settlement";
import { reviewSettlementMatch } from "@/server/services/integration-settlement-review";

/**
 * R7-F3 (tinjauan adversarial tahap 3): impor ulang bukti yang SAMA tidak boleh menggugurkan catatan tinjauan, juga bila NAMA BERKAS asal baris dasar memuat tanda kurung.
 *
 * Rincian alasan lengket yang berasal dari RIWAYAT memuat penanda letak "Baris N (berkas NAMA), tanggal D: …"; `evidenceCore` membuangnya dengan ekspresi reguler yang berhenti di tanda kurung
 * penutup pertama yang diikuti ": ". Nama "Settlement (jan): v1.csv" menghentikannya di dalam nama, sehingga rincian dari riwayat (memuat nama) berbeda "inti"-nya dari rincian pertama (tanpa nama)
 * dan impor laporan lama menulis ulang baris pencocokan: lonceng menyala lagi padahal buktinya tidak berubah.
 *
 * HITUNG TANGAN (bruto Rp1.004.440):
 *   impor 1 "Settlement (jan): v1.csv" = refund 15 Jan ⇒ SELISIH REFUND_CHARGEBACK (rincian tanpa nama berkas); Finance meninjau ⇒ lonceng 0
 *   impor 2 "laporan lama (1).csv"      = settlement 10 Jan (laporan lama; bukan lebih baru daripada refund) ⇒ tetap SELISIH, rincian kini dari RIWAYAT (memuat nama berkas), BUKTI SAMA
 *            ⇒ TIDAK ditulis ulang (changes kosong, batchId tetap batch 1), tinjauan tetap berlaku ⇒ lonceng 0
 *   impor 3 refund Rp500.000 bertanggal 20 Jan di "lain (2): x.csv" ⇒ baris dasar menjadi refund yang lebih akhir dengan nominal BERBEDA ⇒ bukti BERBEDA ⇒ ditulis ulang, tinjauan gugur ⇒ lonceng 1
 */
let w: SettlementWorld;
const ADMIN = () => w.fx.admin;
const FIN = () => w.fx.finance;
const HDR = "Order ID,Transaction ID,Payment Type,Settlement Time,Gross Amount,Status";
const ln = (mid: string, dateText: string, status = "settlement", gross = "1004440") => `${mid},${mid.toLowerCase()}-trx,bank_transfer,${dateText},${gross},${status}`;
const file = (...rows: string[]) => [HDR, ...rows].join("\n");
const matchOf = (mid: string) => prisma.integrationSettlementMatch.findFirstOrThrow({ where: { midtransOrderId: mid } });
const J10 = "2027-01-10 03:00:00", J15 = "2027-01-15 03:00:00", J20 = "2027-01-20 03:00:00";

beforeEach(async () => {
  await resetDb();
  w = await settlementWorld();
});

describe("nama berkas bertanda kurung: bukti yang sama tidak membuka tinjauan; bukti yang berbeda tetap membukanya", () => {
  it.each([["Settlement (jan): v1.csv", "laporan lama (1).csv"], ["a), tanggal 2027-01-15: b.csv", "x) y): z.csv"]])("berkas %j lalu %j", async (name1, name2) => {
    const p = await w.web("FN-1");
    await setPaidAt("FN-1", `${D(9)}T09:00:00+07:00`);
    await importCsv(ADMIN(), file(ln("FN-1", J15, "refund")), name1);
    const first = await matchOf("FN-1");
    expect([first.status, first.reasonCode]).toEqual(["SELISIH", "REFUND_CHARGEBACK"]);
    await reviewSettlementMatch(FIN(), p.paymentId, { reason: "Refund dicek di dashboard Midtrans, dicatat manual", reasonAtReview: "REFUND_CHARGEBACK" });
    expect(await countSettlementAttention()).toMatchObject({ mismatch: 0 });

    const old = await importCsv(ADMIN(), file(ln("FN-1", J10, "settlement"), ln("ASING-1", J10)), name2);
    expect(old.changes, "bukti dasar sama (refund 15 Jan dari riwayat) ⇒ tidak ada perubahan").toEqual([]);
    const after = await matchOf("FN-1");
    expect([after.batchId, after.reasonDetail, after.reportAmount]).toEqual([first.batchId, first.reasonDetail, first.reportAmount]);
    expect(await countSettlementAttention(), "tinjauan tetap berlaku").toMatchObject({ mismatch: 0 });

    const other = await importCsv(ADMIN(), file(ln("FN-1", J20, "refund", "500000")), "lain (2): x.csv");
    expect(other.changes).toEqual([expect.objectContaining({ change: "UPDATED_SELISIH", reason: "REFUND_CHARGEBACK" })]);
    expect(await countSettlementAttention(), "bukti berbeda ⇒ tinjauan gugur").toMatchObject({ mismatch: 1 });
  });
});
