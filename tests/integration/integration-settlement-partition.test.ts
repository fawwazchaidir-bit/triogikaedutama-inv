import { beforeEach, describe, expect, it } from "vitest";
import { prisma } from "@/server/db";
import { resetDb } from "../helpers/db";
import { importCsv, settlementWorld, type SettlementWorld } from "../helpers/settlement";

/**
 * R7-E1 (tinjauan adversarial tahap 2): hasil pencocokan TIDAK boleh bergantung pada apakah baris-baris yang sama datang dalam SATU berkas atau terpecah di beberapa berkas.
 * Cacat yang ditemukan: dua refund beraturan isi sama bertanggal berbeda (10 Jan dan 15 Jan) di berkas yang sama — baris kedua dibuang sebagai DUPLIKAT (kunci kembar tanpa tanggal), jadi
 * baris settlement bertanggal 12 Jan tampak "lebih baru dari refund terakhir" dan membalik pembayaran menjadi COCOK; bila ketiga baris datang di tiga berkas, hasilnya SELISIH.
 * Perbaikan: kembar di dalam satu berkas = isi sama DAN tanggal sama (sama dengan kunci bukti antar-berkas).
 *
 * HITUNG TANGAN (bruto Rp1.004.440; urutan tanggal: refund 10 Jan, settlement 12 Jan, refund 15 Jan):
 *   baris lengket terakhir = refund 15 Jan; baris "lebih baru" dari 15 Jan = tidak ada ⇒ SELISIH REFUND_CHARGEBACK — di berkas tunggal MAUPUN terpecah.
 *   kebalikannya: settlement 8 Jan, refund 10 Jan, settlement 12 Jan (isi settlement sama, tanggal berbeda): settlement 12 Jan lebih baru dari refund ⇒ COCOK — di berkas tunggal MAUPUN terpecah.
 */
const HDR = "Order ID,Transaction ID,Payment Type,Settlement Time,Gross Amount,Status";
const ln = (mid: string, date: string, status = "settlement", gross = "1004440") => `${mid},${mid.toLowerCase()}-trx,bank_transfer,${date} 03:00:00,${gross},${status}`;
const file = (...rows: string[]) => [HDR, ...rows].join("\n");
let w: SettlementWorld;
beforeEach(async () => { await resetDb(); w = await settlementWorld(); });
const st = async (m: string) => { const r = await prisma.integrationSettlementMatch.findFirstOrThrow({ where: { midtransOrderId: m } }); return [r.status, r.reasonCode] as const; };
const rowsOf = (m: string) => prisma.integrationSettlementRow.findMany({ where: { midtransOrderId: m }, orderBy: [{ batchId: "asc" }, { rowNo: "asc" }], select: { outcome: true, settlementDate: true } });

describe("partisi berkas tidak mengubah hasil (R7-E1)", () => {
  it("refund 10 Jan + refund 15 Jan (isi sama, tanggal beda) + settlement 12 Jan: berkas tunggal = tiga berkas = SELISIH REFUND_CHARGEBACK", async () => {
    await w.web("P-ONE"); await w.web("P-THREE");
    await importCsv(w.fx.admin, file(ln("P-ONE", "2027-01-10", "refund"), ln("P-ONE", "2027-01-15", "refund"), ln("P-ONE", "2027-01-12")), "satu.csv");
    await importCsv(w.fx.admin, file(ln("P-THREE", "2027-01-10", "refund")), "tiga-a.csv");
    await importCsv(w.fx.admin, file(ln("P-THREE", "2027-01-15", "refund")), "tiga-b.csv");
    await importCsv(w.fx.admin, file(ln("P-THREE", "2027-01-12")), "tiga-c.csv");
    expect(await st("P-ONE")).toEqual(["SELISIH", "REFUND_CHARGEBACK"]);
    expect(await st("P-THREE")).toEqual(["SELISIH", "REFUND_CHARGEBACK"]);
    // kedua refund tersimpan sebagai baris pencocokan (bukti), tidak ada yang dibuang sebagai kembar
    expect((await rowsOf("P-ONE")).map((r) => [r.outcome, r.settlementDate?.toISOString().slice(0, 10)])).toEqual([["SELISIH", "2027-01-10"], ["SELISIH", "2027-01-15"], ["COCOK", "2027-01-12"]]);
  });

  it("kebalikannya: settlement 8 Jan + refund 10 Jan + settlement 12 Jan (isi settlement sama): berkas tunggal = tiga berkas = COCOK (settlement 12 Jan lebih baru dari refund)", async () => {
    await w.web("Q-ONE"); await w.web("Q-THREE");
    await importCsv(w.fx.admin, file(ln("Q-ONE", "2027-01-08"), ln("Q-ONE", "2027-01-10", "refund"), ln("Q-ONE", "2027-01-12")), "satu.csv");
    await importCsv(w.fx.admin, file(ln("Q-THREE", "2027-01-08")), "tiga-a.csv");
    await importCsv(w.fx.admin, file(ln("Q-THREE", "2027-01-10", "refund")), "tiga-b.csv");
    await importCsv(w.fx.admin, file(ln("Q-THREE", "2027-01-12")), "tiga-c.csv");
    expect(await st("Q-ONE")).toEqual(["COCOK", null]);
    expect(await st("Q-THREE")).toEqual(["COCOK", null]);
  });

  it("kembar sungguhan (isi dan tanggal sama) tetap DUPLIKAT dan dihitung sekali", async () => {
    await w.web("R-ONE");
    const res = await importCsv(w.fx.admin, file(ln("R-ONE", "2027-01-10"), ln("R-ONE", "2027-01-10"), ln("R-ONE", "2027-01-10")), "kembar.csv");
    expect(res.rows.map((r) => r.outcome)).toEqual(["COCOK", "DUPLIKAT", "DUPLIKAT"]);
    expect(res.counts).toMatchObject({ rows: 3, matched: 1, duplicate: 2 });
  });
});
