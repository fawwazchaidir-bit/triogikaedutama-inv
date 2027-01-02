import { randomBytes } from "node:crypto";
import { beforeEach, describe, expect, it } from "vitest";
import { prisma } from "@/server/db";
import { resetDb } from "../helpers/db";
import { D } from "../helpers/participant-payload";
import { importCsv, setPaidAt, settlementWorld, type SettlementWorld } from "../helpers/settlement";
import { countSettlementAttention } from "@/server/services/integration-settlement";

/**
 * R7-F1 (audit tahap 2, temuan T2-1; keputusan #113, #121): PERAN KOLOM TANGGAL dan ZONA WAKTU pada aturan lengket pencocokan settlement.
 *
 * Aturan lengket (refund/chargeback, fraud bukan accept) membandingkan "tanggal baris". Tanggal itu dapat berasal dari kolom `settlement_time` di satu berkas dan `transaction_time` di berkas lain —
 * dua hal berbeda yang tidak boleh dibandingkan. Perbaikan: peran kolom tanggal (SETTLEMENT / TRANSACTION / UNKNOWN) diturunkan PER BATCH dari judul kolom yang terpetakan (`mapping.date` pada
 * `integration_settlement_batches`, sudah ada; tanpa kolom baru), dibawa ke setiap baris riwayat, dan baris hanya menggantikan baris lengket bila peran tanggalnya SAMA dan dikenal. Zona waktu dinormalkan
 * ke WIB (UTC+7) saat parsing; teks tanpa zona dianggap WIB. Aturan lengkap: src/lib/integration/settlement-match.ts (kepala berkas) dan docs/INTEGRASI-WEB-UTAMA.md §8.11 butir 3a.
 *
 * HITUNG TANGAN (bruto Rp1.004.440 per pembayaran; semua dibuktikan dengan SQL langsung):
 *   A  : settlement 11 Jan (kolom Settlement Time) lalu refund bertanggal TRANSAKSI 10 Jan (kolom Transaction Time) ⇒ refund lengket ⇒ SELISIH REFUND_CHARGEBACK (urutan 1, dibalik dari COCOK)
 *   B  : urutan terbalik (refund transaksi 10 Jan dulu, settlement 11 Jan kemudian)                                  ⇒ SELISIH REFUND_CHARGEBACK sejak awal dan tetap
 *   C  : refund transaksi 10 Jan, lalu baris sah bertanggal TRANSAKSI 12 Jan (peran sama)                            ⇒ COCOK (peran sama menggantikan seperti sebelumnya)
 *   Z1 : refund "2027-01-10T17:30:00Z" = 11 Jan 00:30 WIB (tersimpan 2027-01-11)
 *        settlement "2027-01-11 00:10:00" (tanpa zona = WIB; 11 Jan, hari WIB yang sama)                              ⇒ tetap SELISIH (tanggal sama = bukan lebih baru)
 *        settlement "2027-01-11T00:30:00+07:00" (titik waktu yang sama)                                               ⇒ tetap SELISIH
 *        settlement "2027-01-10T16:30:00Z" = 10 Jan 23:30 WIB (lebih awal)                                            ⇒ tetap SELISIH
 *        settlement "2027-01-11T17:30:00Z" = 12 Jan 00:30 WIB (hari WIB berikutnya)                                   ⇒ COCOK
 *   Z2 : refund "2027-01-10T16:30:00Z" = 10 Jan 23:30 WIB, settlement "2027-01-10T17:30:00Z" = 11 Jan 00:30 WIB — hanya SATU JAM berselang tetapi beda hari WIB ⇒ COCOK
 *        (bila zona dibuang keduanya "10 Jan" ⇒ SELISIH: itulah cacatnya)
 *   Z3 : refund tanpa zona "2027-01-10 17:30:00" (dianggap WIB = 10 Jan), settlement "2027-01-10T17:30:00Z" (= 11 Jan WIB) ⇒ COCOK (tanpa zona BUKAN UTC)
 */
let w: SettlementWorld;
const ADMIN = () => w.fx.admin;
const HDR = (dateColumn: string) => `Order ID,Transaction ID,Payment Type,${dateColumn},Gross Amount,Status`;
const ln = (mid: string, dateText: string, status = "settlement", gross = "1004440") => `${mid},${mid.toLowerCase()}-trx,bank_transfer,${dateText},${gross},${status}`;
const fileS = (...rows: string[]) => [HDR("Settlement Time"), ...rows].join("\n");
const fileT = (...rows: string[]) => [HDR("Transaction Time"), ...rows].join("\n");
const fileGeneric = (...rows: string[]) => [HDR("Date"), ...rows].join("\n");
const REFUND = "refund";

const matchOf = (mid: string) => prisma.integrationSettlementMatch.findFirstOrThrow({ where: { midtransOrderId: mid } });
const audits = (action: string) => prisma.auditLog.findMany({ where: { action }, orderBy: { createdAt: "asc" } });
const state = async (mid: string) => { const r = await matchOf(mid); return [r.status, r.reasonCode] as const; };
const storedDates = async (mid: string) => (await prisma.integrationSettlementRow.findMany({ where: { midtransOrderId: mid }, orderBy: [{ batch: { importedAt: "asc" } }, { rowNo: "asc" }], select: { settlementDate: true } })).map((r) => r.settlementDate?.toISOString().slice(0, 10) ?? null);
const paid = async (mid: string) => { const p = await w.web(mid); await setPaidAt(mid, `${D(0)}T09:00:00+07:00`); return p; };

beforeEach(async () => {
  await resetDb();
  w = await settlementWorld();
});

describe("T2-1: peran kolom tanggal berbeda tidak dibandingkan — refund bertanggal transaksi tidak hilang oleh settlement bertanggal settlement", () => {
  it("A dan B: settlement 11 Jan (Settlement Time) + refund 10 Jan (Transaction Time) ⇒ SELISIH REFUND_CHARGEBACK pada KEDUA urutan impor; batch menyimpan judul kolom tanggal (peran diturunkan darinya)", async () => {
    const a = await paid("SIM-A");
    await paid("SIM-B");
    // urutan 1 (A): settlement dulu → COCOK; refund bertanggal transaksi datang kemudian → dibalik menjadi SELISIH (settlement 11 Jan BUKAN lebih baru dari refund yang tanggalnya tanggal transaksi)
    await importCsv(ADMIN(), fileS(ln("SIM-A", "2027-01-11 03:00:00")), "a-settlement.csv");
    expect(await state("SIM-A")).toEqual(["COCOK", null]);
    const refundA = await importCsv(ADMIN(), fileT(ln("SIM-A", "2027-01-10 03:00:00", REFUND)), "a-refund-transaksi.csv");
    expect(refundA.changes).toEqual([expect.objectContaining({ paymentId: a.paymentId, from: "COCOK", to: "SELISIH", change: "CHANGED_TO_SELISIH", reason: "REFUND_CHARGEBACK" })]);
    // urutan 2 (B): refund bertanggal transaksi dulu → SELISIH; settlement 11 Jan datang kemudian → TETAP SELISIH, tanpa perubahan dan tanpa penulisan baru
    await importCsv(ADMIN(), fileT(ln("SIM-B", "2027-01-10 03:00:00", REFUND)), "b-refund-transaksi.csv");
    expect(await state("SIM-B")).toEqual(["SELISIH", "REFUND_CHARGEBACK"]);
    const before = await matchOf("SIM-B");
    const settleB = await importCsv(ADMIN(), fileS(ln("SIM-B", "2027-01-11 03:00:00")), "b-settlement.csv");
    expect(settleB.changes).toEqual([]);
    const after = await matchOf("SIM-B");
    expect(after).toMatchObject({ status: "SELISIH", reasonCode: "REFUND_CHARGEBACK", batchId: before.batchId });
    expect(after.updatedAt).toEqual(before.updatedAt);
    // keduanya SELISIH REFUND_CHARGEBACK dan alasannya menjelaskan perbedaan peran tanggal kepada Finance (A: alasan yang ditulis saat refund tiba; B: rincian baris settlement yang tiba kemudian)
    expect(await state("SIM-A")).toEqual(["SELISIH", "REFUND_CHARGEBACK"]);
    for (const detail of [(await matchOf("SIM-A")).reasonDetail ?? "", settleB.rows[0]!.detail ?? ""]) {
      expect(detail).toContain("tanggal transaksi");
      expect(detail).toContain("tanggal settlement");
      expect(detail).toContain("tidak dapat dibandingkan");
    }
    // rincian impor: baris settlement 11 Jan sah tetapi pembayaran SELISIH karena refund
    expect(settleB.rows[0]!.detail).toContain("pembayaran berstatus SELISIH");
    // audit: A matched (impor 1) + status-changed (impor 2); B mismatch (impor 1) — impor 4 tidak menambah apa pun
    expect(await audits("integration.settlement.matched")).toHaveLength(1);
    expect(await audits("integration.settlement.status-changed")).toHaveLength(1);
    expect(await audits("integration.settlement.mismatch")).toHaveLength(1);
    // peran per batch disimpan sebagai judul kolom tanggal yang terpetakan (kolom JSON `mapping` yang sudah ada)
    const mappings = await prisma.integrationSettlementBatch.findMany({ orderBy: { importedAt: "asc" }, select: { fileName: true, mapping: true } });
    expect(mappings.map((m) => [m.fileName, (m.mapping as Record<string, string>).date])).toEqual([
      ["a-settlement.csv", "Settlement Time"], ["a-refund-transaksi.csv", "Transaction Time"], ["b-refund-transaksi.csv", "Transaction Time"], ["b-settlement.csv", "Settlement Time"],
    ]);
    // lonceng: keduanya SELISIH belum ditinjau
    expect(await countSettlementAttention()).toMatchObject({ mismatch: 2 });
  });

  it("peran lain tidak pernah menggantikan, berapa pun jauhnya tanggal: refund 10 Jan (transaksi) tetap berlaku terhadap settlement 20 Jan (settlement); hanya baris bertanggal TRANSAKSI yang lebih akhir menggantikan", async () => {
    await paid("SIM-B");
    await importCsv(ADMIN(), fileT(ln("SIM-B", "2027-01-10 03:00:00", REFUND)), "refund-transaksi.csv");
    await importCsv(ADMIN(), fileS(ln("SIM-B", "2027-01-20 03:00:00")), "settlement-20jan.csv");
    expect(await state("SIM-B")).toEqual(["SELISIH", "REFUND_CHARGEBACK"]);
    await importCsv(ADMIN(), fileGeneric(ln("SIM-B", "2027-02-20 03:00:00")), "tanggal-generik.csv"); // kolom "Date" = peran tak dikenal
    expect(await state("SIM-B")).toEqual(["SELISIH", "REFUND_CHARGEBACK"]);
    // peran sama (transaksi) tetapi TANGGAL SAMA: bukan lebih baru
    await importCsv(ADMIN(), fileT(ln("SIM-B", "2027-01-10 15:00:00")), "transaksi-hari-sama.csv");
    expect(await state("SIM-B")).toEqual(["SELISIH", "REFUND_CHARGEBACK"]);
    const flip = await importCsv(ADMIN(), fileT(ln("SIM-B", "2027-01-12 03:00:00")), "transaksi-12jan.csv");
    expect(flip.changes).toEqual([expect.objectContaining({ from: "SELISIH", to: "COCOK", change: "CHANGED_TO_COCOK" })]);
    expect(await state("SIM-B")).toEqual(["COCOK", null]);
  });

  it("C: peran SAMA menggantikan seperti sebelumnya — transaksi/transaksi dan settlement/settlement (lebih akhir ⇒ COCOK, dibalik dan diaudit)", async () => {
    await paid("SIM-C");
    await paid("SIM-S");
    await importCsv(ADMIN(), fileT(ln("SIM-C", "2027-01-10 03:00:00", REFUND)), "c-refund.csv");
    await importCsv(ADMIN(), fileS(ln("SIM-S", "2027-01-10 03:00:00", REFUND)), "s-refund.csv");
    expect([await state("SIM-C"), await state("SIM-S")]).toEqual([["SELISIH", "REFUND_CHARGEBACK"], ["SELISIH", "REFUND_CHARGEBACK"]]);
    const c = await importCsv(ADMIN(), fileT(ln("SIM-C", "2027-01-12 03:00:00")), "c-sah.csv");
    const s = await importCsv(ADMIN(), fileS(ln("SIM-S", "2027-01-12 03:00:00")), "s-sah.csv");
    for (const r of [c, s]) expect(r.changes).toEqual([expect.objectContaining({ from: "SELISIH", to: "COCOK", change: "CHANGED_TO_COCOK" })]);
    expect([await state("SIM-C"), await state("SIM-S")]).toEqual([["COCOK", null], ["COCOK", null]]);
    expect(await audits("integration.settlement.status-changed")).toHaveLength(2);
  });

  it("urutan impor tidak berpengaruh: tiga berkas (settlement 11 Jan, refund transaksi 10 Jan, sah transaksi 12 Jan) dalam keenam urutan menghasilkan status akhir yang sama (COCOK karena sah transaksi 12 Jan peran sama)", async () => {
    const orders = [[0, 1, 2], [0, 2, 1], [1, 0, 2], [1, 2, 0], [2, 0, 1], [2, 1, 0]];
    for (const [i] of orders.entries()) await paid(`PERM-${i}`);
    const text = (mid: string) => [fileS(ln(mid, "2027-01-11 03:00:00")), fileT(ln(mid, "2027-01-10 03:00:00", REFUND)), fileT(ln(mid, "2027-01-12 03:00:00"))];
    for (const [i, order] of orders.entries()) {
      const mid = `PERM-${i}`;
      const t = text(mid);
      for (const f of order) await importCsv(ADMIN(), t[f]!, `${mid}-f${f}.csv`);
    }
    const got = await Promise.all(orders.map((_, i) => state(`PERM-${i}`)));
    expect(got).toEqual(orders.map(() => ["COCOK", null]));
    // tanpa berkas sah transaksi 12 Jan: semua urutan SELISIH
    for (const [i] of orders.entries()) await paid(`PERN-${i}`);
    for (const [i, order] of orders.entries()) {
      const mid = `PERN-${i}`;
      const t = [fileS(ln(mid, "2027-01-11 03:00:00")), fileT(ln(mid, "2027-01-10 03:00:00", REFUND)), fileS(ln(mid, "2027-01-20 03:00:00"))];
      for (const f of order) await importCsv(ADMIN(), t[f]!, `${mid}-f${f}.csv`);
    }
    expect(await Promise.all(orders.map((_, i) => state(`PERN-${i}`)))).toEqual(orders.map(() => ["SELISIH", "REFUND_CHARGEBACK"]));
  }, 120_000);
});

describe("T2-1: zona waktu dinormalkan ke WIB dan dibandingkan sebagai tanggal WIB (bukan teks); tanpa zona dianggap WIB", () => {
  it("Z1: refund 2027-01-10T17:30:00Z (= 11 Jan 00:30 WIB) tersimpan sebagai 11 Jan; baris 11 Jan WIB (tanpa zona, atau +07:00) dan 10 Jan 23:30 WIB tidak menggantikan; 12 Jan WIB menggantikan", async () => {
    await paid("SIM-Z1");
    await importCsv(ADMIN(), fileS(ln("SIM-Z1", "2027-01-10T17:30:00Z", REFUND)), "z1-refund.csv");
    expect(await storedDates("SIM-Z1")).toEqual(["2027-01-11"]); // tanggal kalender WIB hasil normalisasi
    expect((await matchOf("SIM-Z1")).settlementDate).toEqual(new Date("2027-01-11T00:00:00.000Z"));
    await importCsv(ADMIN(), fileS(ln("SIM-Z1", "2027-01-11 00:10:00")), "z1-tanpa-zona.csv"); // tanpa zona = WIB: 11 Jan (hari yang sama)
    expect(await state("SIM-Z1")).toEqual(["SELISIH", "REFUND_CHARGEBACK"]);
    await importCsv(ADMIN(), fileS(ln("SIM-Z1", "2027-01-11T00:30:00+07:00")), "z1-offset-wib.csv"); // titik waktu yang sama dengan refund
    expect(await state("SIM-Z1")).toEqual(["SELISIH", "REFUND_CHARGEBACK"]);
    await importCsv(ADMIN(), fileS(ln("SIM-Z1", "2027-01-10T16:30:00Z")), "z1-lebih-awal.csv"); // 10 Jan 23:30 WIB
    expect(await state("SIM-Z1")).toEqual(["SELISIH", "REFUND_CHARGEBACK"]);
    expect(await storedDates("SIM-Z1")).toEqual(["2027-01-11", "2027-01-11", "2027-01-11", "2027-01-10"]);
    const flip = await importCsv(ADMIN(), fileS(ln("SIM-Z1", "2027-01-11T17:30:00Z")), "z1-hari-berikutnya.csv"); // 12 Jan 00:30 WIB
    expect(flip.changes).toEqual([expect.objectContaining({ from: "SELISIH", to: "COCOK" })]);
    expect((await matchOf("SIM-Z1")).settlementDate).toEqual(new Date("2027-01-12T00:00:00.000Z"));
  });

  it("Z2: dua baris UTC berselang SATU JAM di sekitar tengah malam WIB (10 Jan 23:30 dan 11 Jan 00:30 WIB) beda hari WIB ⇒ yang kedua menggantikan refund pertama; sebaliknya tidak", async () => {
    await paid("SIM-Z2");
    await paid("SIM-Z2B");
    await importCsv(ADMIN(), fileS(ln("SIM-Z2", "2027-01-10T16:30:00Z", REFUND)), "z2-refund.csv");
    await importCsv(ADMIN(), fileS(ln("SIM-Z2", "2027-01-10T17:30:00Z")), "z2-sah.csv");
    expect(await state("SIM-Z2")).toEqual(["COCOK", null]);
    // kebalikannya: refund sesudah tengah malam WIB, baris sah sebelum tengah malam WIB ⇒ refund lebih baru ⇒ SELISIH
    await importCsv(ADMIN(), fileS(ln("SIM-Z2B", "2027-01-10T17:30:00Z", REFUND)), "z2b-refund.csv");
    await importCsv(ADMIN(), fileS(ln("SIM-Z2B", "2027-01-10T16:30:00Z")), "z2b-sah.csv");
    expect(await state("SIM-Z2B")).toEqual(["SELISIH", "REFUND_CHARGEBACK"]);
  });

  it("Z3: teks tanpa zona dianggap WIB, bukan UTC: refund '2027-01-10 17:30:00' tersimpan 10 Jan; baris 2027-01-10T17:30:00Z (11 Jan WIB) lebih baru ⇒ COCOK", async () => {
    await paid("SIM-Z3");
    await importCsv(ADMIN(), fileS(ln("SIM-Z3", "2027-01-10 17:30:00", REFUND)), "z3-refund.csv");
    expect(await storedDates("SIM-Z3")).toEqual(["2027-01-10"]);
    await importCsv(ADMIN(), fileS(ln("SIM-Z3", "2027-01-10T17:30:00Z")), "z3-sah.csv");
    expect(await state("SIM-Z3")).toEqual(["COCOK", null]);
  });

  it("zona pada peran transaksi sama berlakunya: refund transaksi UTC 10 Jan 17:30Z (11 Jan WIB) dan baris sah transaksi 2027-01-11 10:00 WIB = hari yang sama ⇒ SELISIH; 12 Jan ⇒ COCOK", async () => {
    await paid("SIM-Z4");
    await importCsv(ADMIN(), fileT(ln("SIM-Z4", "2027-01-10T17:30:00Z", REFUND)), "z4-refund.csv");
    await importCsv(ADMIN(), fileT(ln("SIM-Z4", "2027-01-11 10:00:00")), "z4-hari-sama.csv");
    expect(await state("SIM-Z4")).toEqual(["SELISIH", "REFUND_CHARGEBACK"]);
    await importCsv(ADMIN(), fileT(ln("SIM-Z4", "2027-01-12 10:00:00")), "z4-hari-berikutnya.csv");
    expect(await state("SIM-Z4")).toEqual(["COCOK", null]);
  });
});

describe("T2-1: batch lama yang perannya tak dapat ditentukan diperlakukan sebagai peran tak dikenal (tidak dapat menggantikan dan tidak dapat digantikan)", () => {
  /** Batch + baris refund seperti yang tersimpan sebelum peran ada: `mapping` tanpa kunci `date` atau berjudul generik. */
  async function legacyRefund(mid: string, mapping: Record<string, string>, date: string): Promise<void> {
    const m = await matchOf(mid);
    const batch = await prisma.integrationSettlementBatch.create({
      data: {
        fileName: `lama-${mid}.csv`, fileSha256: randomBytes(32).toString("hex"), rowCount: 1, errorCount: 0, matchedCount: 0, mismatchCount: 1, changedCount: 0, unknownCount: 0, alreadyMatchedCount: 0, duplicateCount: 0, ambiguousCount: 0,
        mapping, errors: [], importedById: w.fx.admin.userId, importedAt: new Date("2027-01-16T00:00:00.000Z"),
      },
    });
    await prisma.integrationSettlementRow.create({
      data: { batchId: batch.id, rowNo: 2, midtransOrderId: mid, midtransTransactionId: m.midtransTransactionId, grossAmount: 1004440n, statusText: "refund", settlementDate: new Date(`${date}T00:00:00.000Z`), outcome: "SELISIH", matchId: m.id, detail: "baris lama" },
    });
  }
  const NO_DATE = { orderId: "Order ID", grossAmount: "Gross Amount", status: "Status" };

  it("mapping tanpa kolom tanggal, atau berjudul generik/asing: refund tersimpan 15 Jan tidak tergantikan oleh settlement 20 Jan peran apa pun (settlement, transaksi, bahkan tak dikenal)", async () => {
    const files = [fileS, fileT, fileGeneric];
    for (const [i, variant] of [{ mapping: NO_DATE, label: "tanpa-date" }, { mapping: { ...NO_DATE, date: "Tanggal" }, label: "tanggal-generik" }, { mapping: { ...NO_DATE, date: "Kolom Aneh" }, label: "judul-asing" }].entries()) {
      for (const [j, make] of files.entries()) {
        const mid = `LEG-${i}-${j}`;
        await paid(mid);
        await legacyRefund(mid, variant.mapping, "2027-01-15");
        const r = await importCsv(ADMIN(), make(ln(mid, "2027-01-20 03:00:00")), `${mid}.csv`);
        expect(await state(mid), `${variant.label} / berkas ${j}`).toEqual(["SELISIH", "REFUND_CHARGEBACK"]);
        expect(r.rows[0], mid).toMatchObject({ outcome: "COCOK" });
        expect(r.rows[0]!.detail, mid).toContain("tidak dikenal");
      }
    }
  });

  it("batch lama yang judul kolom tanggalnya JELAS (Settlement Time) tetap dikenal sebagai peran settlement: peran diturunkan dari mapping, bukan dari kapan batch dibuat", async () => {
    await paid("SIM-L1");
    await legacyRefund("SIM-L1", { ...NO_DATE, date: "Settlement Time" }, "2027-01-15");
    await importCsv(ADMIN(), fileT(ln("SIM-L1", "2027-01-20 03:00:00")), "l1-transaksi.csv"); // peran lain: tidak menggantikan
    expect(await state("SIM-L1")).toEqual(["SELISIH", "REFUND_CHARGEBACK"]);
    await importCsv(ADMIN(), fileS(ln("SIM-L1", "2027-01-20 03:00:00")), "l1-settlement.csv"); // peran sama: menggantikan
    expect(await state("SIM-L1")).toEqual(["COCOK", null]);
  });
});
