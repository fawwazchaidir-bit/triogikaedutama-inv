import { execFileSync } from "node:child_process";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { prisma } from "@/server/db";
import { resetDb } from "../helpers/db";
import { D } from "../helpers/participant-payload";
import { importCsv, setPaidAt, settlementWorld, type SettlementWorld } from "../helpers/settlement";
import { getNotifications } from "@/server/services/notifications";
import { countSettlementAttention, listSettlementMatches, previewSettlementImport } from "@/server/services/integration-settlement";
import { getTrialBalance } from "@/server/services/finance-ledger";
import { AppError } from "@/server/errors";

/**
 * R7-E1 (temuan audit ulang P7R-1; keputusan #113, #121): ATURAN LENGKET pencocokan settlement.
 * Keputusan satu pembayaran dinilai dari SEMUA baris tersimpan (semua batch) DITAMBAH baris berkas baru. Refund/chargeback dan fraud selain accept LENGKET:
 * hanya baris dengan tanggal LEBIH AKHIR yang dapat menggantikannya; ketiadaan baris (berkas lama yang diunduh ulang) tidak mengubahnya. Aturan lengkap:
 * src/lib/integration/settlement-match.ts (kepala berkas) dan docs/INTEGRASI-WEB-UTAMA.md §8.11 butir 3a.
 *
 * Pembayaran web NYATA (route mesin bertanda tangan); laporan SINTETIS dengan tanggal baris eksplisit; hasil dibuktikan dengan SQL langsung, audit, lonceng, dan sidik buku.
 *
 * HITUNG TANGAN skenario 5 (empat pembayaran bruto Rp1.004.440; SIM-D tidak pernah muncul di laporan dan dibayar 10 hari lalu; SIM-E dibayar hari ini):
 *   F1 (1–10 Jan)  : A settlement 10 Jan · B settlement 10 Jan · C capture+challenge 10 Jan   → A COCOK, B COCOK, C SELISIH FRAUD_BUKAN_ACCEPT
 *   F2 (11–15 Jan) : A refund 15 Jan · C capture+accept 12 Jan                               → A SELISIH REFUND_CHARGEBACK (dibalik), C COCOK (dibalik: accept 12 Jan lebih baru dari challenge 10 Jan)
 *   F3 (unduh ulang 1–10 Jan, sidik berbeda karena satu baris asing): A settlement 10 Jan · B · C challenge 10 Jan
 *                                                                                           → TIDAK ADA yang berubah: A tetap SELISIH (refund 15 Jan lebih baru), C tetap COCOK (accept 12 Jan lebih baru dari challenge 10 Jan)
 *   Akhir: COCOK = B, C (2) · SELISIH = A (1) · BELUM_DICOCOKKAN = D, E (2; hanya D lebih dari 2 hari) → lonceng: 1 terlambat, 1 selisih; audit: matched 2, mismatch 1, status-changed 2.
 */
let w: SettlementWorld;
const ADMIN = () => w.fx.admin;
const HDR = "Order ID,Transaction ID,Payment Type,Settlement Time,Gross Amount,Status";
const HDR_FRAUD = "Order ID,Transaction ID,Settlement Time,Gross Amount,Status,Fraud Status";
/** Baris laporan dengan TANGGAL baris eksplisit (kolom Settlement Time). */
const ln = (mid: string, date: string, status = "settlement", gross = "1004440") => `${mid},${mid.toLowerCase()}-trx,bank_transfer,${date} 03:00:00,${gross},${status}`;
const file = (...rows: string[]) => [HDR, ...rows].join("\n");
const lnF = (mid: string, date: string, status: string, fraud: string, gross = "1004440") => `${mid},${mid.toLowerCase()}-trx,${date} 03:00:00,${gross},${status},${fraud}`;
const fileF = (...rows: string[]) => [HDR_FRAUD, ...rows].join("\n");
/** Baris asing (order id yang tidak ada di FMS) agar sidik berkas berbeda tanpa mengubah pembayaran mana pun. */
const noise = (n: number) => ln(`ASING-${n}`, "2027-01-05");

const matchOf = (mid: string) => prisma.integrationSettlementMatch.findFirstOrThrow({ where: { midtransOrderId: mid } });
const audits = (action: string) => prisma.auditLog.findMany({ where: { action }, orderBy: { createdAt: "asc" } });
const state = async (...mids: string[]) => Promise.all(mids.map(async (m) => { const r = await matchOf(m); return [m, r.status, r.reasonCode] as const; }));
const pay = async (mid: string, paidAt: string | null = `${D(0)}T09:00:00+07:00`) => { const p = await w.web(mid); await setPaidAt(mid, paidAt); return p; };
const bells = async () => (await getNotifications(ADMIN())).filter((n) => n.id.startsWith("settlement-")).map((n) => [n.id, n.count] as const);

/** Sidik jari seluruh tabel buku + neraca saldo: pencocokan settlement TIDAK BOLEH menggeser satu pun. */
async function bookFingerprint() {
  const tables = ["payments", "invoices", "invoice_items", "cash_accounts", "cash_entries", "cash_transfers", "journal_entries", "journal_lines", "coa_accounts", "bank_statements", "bank_matches"];
  const out: Record<string, string> = {};
  for (const t of tables) out[t] = (await prisma.$queryRawUnsafe<{ h: string }[]>(`SELECT md5(COALESCE(string_agg(x::text, '|' ORDER BY x::text), '')) AS h FROM ${t} x`))[0]!.h;
  out.trialBalance = JSON.stringify(await getTrialBalance(w.fx.finance));
  return out;
}
const reconcile = () => {
  try { return { code: 0, text: execFileSync("npx", ["tsx", "--conditions=react-server", "scripts/reconcile.ts"], { cwd: process.cwd(), env: { ...process.env, DATABASE_URL: process.env.TEST_DATABASE_URL }, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }) }; }
  catch (x) { const y = x as { status?: number; stdout?: string; stderr?: string }; return { code: y.status ?? 99, text: `${y.stdout ?? ""}${y.stderr ?? ""}` }; }
};

beforeEach(async () => {
  await resetDb();
  w = await settlementWorld();
});
afterEach(() => { vi.restoreAllMocks(); });

describe("REFUND_CHARGEBACK lengket (P7R-1): laporan lama yang diunduh ulang tidak membalik SELISIH menjadi COCOK", () => {
  it("impor 10 Jan (settlement) → 15 Jan (refund) → ulang 1–10 Jan (sidik berbeda) ⇒ tetap SELISIH REFUND_CHARGEBACK; tidak ada perubahan, audit, atau penulisan baru pada status", async () => {
    const p = await pay("SIM-A");
    await importCsv(ADMIN(), file(ln("SIM-A", "2027-01-10")), "10jan.csv");
    expect(await state("SIM-A")).toEqual([["SIM-A", "COCOK", null]]);
    const b2 = await importCsv(ADMIN(), file(ln("SIM-A", "2027-01-15", "refund")), "15jan.csv");
    expect(b2.changes).toEqual([expect.objectContaining({ paymentId: p.paymentId, from: "COCOK", to: "SELISIH", change: "CHANGED_TO_SELISIH", reason: "REFUND_CHARGEBACK" })]);
    const afterRefund = await matchOf("SIM-A");
    expect(afterRefund).toMatchObject({ status: "SELISIH", reasonCode: "REFUND_CHARGEBACK", batchId: b2.batch.id, settlementDate: new Date("2027-01-15T00:00:00.000Z") });

    // Laporan 1–10 Jan diunduh ulang (isi berbeda satu baris asing → sidik berbeda → diproses): hanya memuat baris settlement 10 Jan.
    const b3 = await importCsv(ADMIN(), file(ln("SIM-A", "2027-01-10"), noise(1)), "ulang-1-10jan.csv");
    expect(b3.changes).toEqual([]);
    expect(b3.counts).toMatchObject({ rows: 2, matched: 0, mismatch: 1, changed: 0, unknown: 1, alreadyMatched: 0 });
    const now = await matchOf("SIM-A");
    expect(now).toMatchObject({ status: "SELISIH", reasonCode: "REFUND_CHARGEBACK", matchedAt: null, batchId: b2.batch.id }); // tidak ditulis ulang
    expect(now.updatedAt).toEqual(afterRefund.updatedAt);
    // baris settlement 10 Jan tercatat sesuai, tetapi pembayaran tetap SELISIH karena baris refund 15 Jan yang lebih baru; alasannya menyebut berkas & tanggal refund
    expect(b3.rows[0]).toMatchObject({ outcome: "COCOK", paymentId: p.paymentId });
    expect(b3.rows[0]!.detail).toContain("pembayaran berstatus SELISIH");
    expect(b3.rows[0]!.detail).toContain("15jan.csv");
    expect(b3.rows[0]!.detail).toContain("2027-01-15");
    expect(b3.rows[0]!.detail).toContain("LENGKET");
    // audit: tepat satu matched (impor 1) + satu status-changed (impor 2); impor 3 tidak menambah apa pun pada pembayaran
    expect(await audits("integration.settlement.matched")).toHaveLength(1);
    expect(await audits("integration.settlement.status-changed")).toHaveLength(1);
    expect(await audits("integration.settlement.mismatch")).toHaveLength(0);
    expect(await prisma.integrationSettlementBatch.count()).toBe(3);
  });

  it("urutan TERBALIK: 15 Jan (refund) diimpor dulu, lalu 1–10 Jan ⇒ SELISIH sejak awal dan tetap; baris yang lebih baru (settlement 20 Jan) baru dapat membalik → COCOK (diaudit sebagai dibalik)", async () => {
    await pay("SIM-A");
    const b1 = await importCsv(ADMIN(), file(ln("SIM-A", "2027-01-15", "refund")), "15jan.csv");
    expect(await state("SIM-A")).toEqual([["SIM-A", "SELISIH", "REFUND_CHARGEBACK"]]);
    const b2 = await importCsv(ADMIN(), file(ln("SIM-A", "2027-01-10")), "1-10jan.csv");
    expect(b2.changes).toEqual([]);
    expect(await matchOf("SIM-A")).toMatchObject({ status: "SELISIH", reasonCode: "REFUND_CHARGEBACK", batchId: b1.batch.id });
    // tanggal SAMA dengan refund bukan lebih baru: tetap SELISIH
    await importCsv(ADMIN(), file(ln("SIM-A", "2027-01-15")), "15jan-settlement.csv");
    expect(await state("SIM-A")).toEqual([["SIM-A", "SELISIH", "REFUND_CHARGEBACK"]]);
    // tanggal LEBIH AKHIR yang menyatakan sah: refund tergantikan → COCOK, dibalik dan diaudit
    const b4 = await importCsv(ADMIN(), file(ln("SIM-A", "2027-01-20")), "20jan.csv");
    expect(b4.changes).toEqual([expect.objectContaining({ from: "SELISIH", to: "COCOK", change: "CHANGED_TO_COCOK", reason: null })]);
    expect(await matchOf("SIM-A")).toMatchObject({ status: "COCOK", reasonCode: null, reasonDetail: null, batchId: b4.batch.id, settlementDate: new Date("2027-01-20T00:00:00.000Z") });
    expect(await audits("integration.settlement.status-changed")).toHaveLength(1);
    // impor laporan lama sesudahnya (refund 15 Jan diunduh ulang dengan sidik lain) tidak menurunkan COCOK: baris 20 Jan lebih baru dari refund 15 Jan
    const b5 = await importCsv(ADMIN(), file(ln("SIM-A", "2027-01-15", "refund"), noise(2)), "ulang-refund.csv");
    expect(b5.changes).toEqual([]);
    expect(await state("SIM-A")).toEqual([["SIM-A", "COCOK", null]]);
  });

  it("baris lebih baru yang TIDAK semuanya sah (settlement 20 Jan + pending 22 Jan) atau bernominal beda tidak menggantikan refund; baris refund sebagian (nominal lain) tetap REFUND_CHARGEBACK", async () => {
    await pay("SIM-A");
    await importCsv(ADMIN(), file(ln("SIM-A", "2027-01-15", "refund", "500000")), "refund-sebagian.csv"); // nominal beda tetap dinilai refund (status lebih dulu daripada nominal)
    expect(await state("SIM-A")).toEqual([["SIM-A", "SELISIH", "REFUND_CHARGEBACK"]]);
    await importCsv(ADMIN(), file(ln("SIM-A", "2027-01-20", "settlement", "1000000")), "nominal-beda.csv"); // lebih baru tetapi nominal beda: bukan "menyatakan lain"
    expect(await state("SIM-A")).toEqual([["SIM-A", "SELISIH", "REFUND_CHARGEBACK"]]);
    await importCsv(ADMIN(), file(ln("SIM-A", "2027-01-20"), ln("SIM-A", "2027-01-22", "pending")), "campur.csv");
    expect(await state("SIM-A")).toEqual([["SIM-A", "SELISIH", "REFUND_CHARGEBACK"]]);
    expect((await matchOf("SIM-A")).reportAmount).toBe(500_000n); // alasan sama = tidak ditulis ulang: dasar tetap baris refund sebagian 15 Jan (rincian per kasus: tes unit)
  });

  it("tanggal KOSONG: refund tanpa tanggal (berkas tanpa kolom tanggal) tidak dapat digantikan oleh apa pun; baris settlement tanpa tanggal tidak menggantikan refund bertanggal", async () => {
    await pay("SIM-A");
    await pay("SIM-B");
    await importCsv(ADMIN(), "order_id,amount,status\nSIM-A,1004440,refund", "refund-tanpa-tanggal.csv");
    await importCsv(ADMIN(), file(ln("SIM-B", "2027-01-15", "refund")), "refund-b.csv");
    expect(await state("SIM-A", "SIM-B")).toEqual([["SIM-A", "SELISIH", "REFUND_CHARGEBACK"], ["SIM-B", "SELISIH", "REFUND_CHARGEBACK"]]);
    await importCsv(ADMIN(), file(ln("SIM-A", "2027-03-01"), ln("SIM-B", "2027-03-01")), "maret.csv"); // bertanggal jauh lebih baru
    expect(await state("SIM-A", "SIM-B")).toEqual([["SIM-A", "SELISIH", "REFUND_CHARGEBACK"], ["SIM-B", "COCOK", null]]); // A terkunci (refund tanpa tanggal); B tergantikan
    await importCsv(ADMIN(), "order_id,amount,status\nSIM-B,1004440,refund", "refund-b-tanpa-tanggal.csv"); // refund baru tanpa tanggal: terkunci lagi
    expect(await state("SIM-B")).toEqual([["SIM-B", "SELISIH", "REFUND_CHARGEBACK"]]);
    await importCsv(ADMIN(), "order_id,amount,status\nSIM-B,1004440,settlement", "settlement-tanpa-tanggal.csv"); // tanpa tanggal tidak pernah "lebih baru"
    expect(await state("SIM-B")).toEqual([["SIM-B", "SELISIH", "REFUND_CHARGEBACK"]]);
  });

  it("alasan biasa TIDAK lengket (perilaku lama): berkas koreksi membalik NOMINAL_BERBEDA → COCOK walau tanggal baris sama atau lebih awal", async () => {
    await pay("SIM-A");
    await importCsv(ADMIN(), file(ln("SIM-A", "2027-01-15", "settlement", "1000000")), "salah.csv");
    expect(await state("SIM-A")).toEqual([["SIM-A", "SELISIH", "NOMINAL_BERBEDA"]]);
    await importCsv(ADMIN(), file(ln("SIM-A", "2027-01-10")), "koreksi.csv");
    expect(await state("SIM-A")).toEqual([["SIM-A", "COCOK", null]]);
  });

  it("riwayat dibaca dengan teks aslinya: id transaksi berawalan '=' (disimpan dengan tanda petik di depan) tetap dikenali sebagai transaksi yang sama, jadi refund-nya tidak hilang", async () => {
    const mid = "SIM-F";
    const trx = "=trx-formula";
    await w.web(mid, {}, trx);
    await setPaidAt(mid, `${D(0)}T09:00:00+07:00`);
    const f = (date: string, status: string) => `${mid},"${trx}",bank_transfer,${date} 03:00:00,1004440,${status}`;
    await importCsv(ADMIN(), file(f("2027-01-15", "refund")), "refund.csv");
    expect(await state(mid)).toEqual([[mid, "SELISIH", "REFUND_CHARGEBACK"]]);
    const stored = await prisma.integrationSettlementRow.findFirstOrThrow({ where: { midtransOrderId: mid } });
    expect(stored.midtransTransactionId).toBe(`'${trx}`); // bentuk aman-spreadsheet di basis data
    await importCsv(ADMIN(), file(f("2027-01-10", "settlement")), "lama.csv");
    expect(await state(mid)).toEqual([[mid, "SELISIH", "REFUND_CHARGEBACK"]]); // bukan TRANSAKSI_BERBEDA/COCOK palsu
  });
});

describe("FRAUD_BUKAN_ACCEPT lengket: challenge → accept yang lebih baru membalik; accept yang sama/lebih lama tidak", () => {
  it("challenge 10 Jan → ulang accept bertanggal SAMA ⇒ tetap SELISIH; accept 12 Jan ⇒ COCOK; challenge 10 Jan diunduh ulang ⇒ tetap COCOK", async () => {
    await pay("SIM-C");
    await importCsv(ADMIN(), fileF(lnF("SIM-C", "2027-01-10", "capture", "challenge")), "challenge.csv");
    expect(await state("SIM-C")).toEqual([["SIM-C", "SELISIH", "FRAUD_BUKAN_ACCEPT"]]);
    const same = await importCsv(ADMIN(), fileF(lnF("SIM-C", "2027-01-10", "capture", "accept")), "accept-sama-hari.csv");
    expect(same.changes).toEqual([]);
    expect(await state("SIM-C")).toEqual([["SIM-C", "SELISIH", "FRAUD_BUKAN_ACCEPT"]]);
    const later = await importCsv(ADMIN(), fileF(lnF("SIM-C", "2027-01-12", "capture", "accept")), "accept-12jan.csv");
    expect(later.changes).toEqual([expect.objectContaining({ from: "SELISIH", to: "COCOK", change: "CHANGED_TO_COCOK" })]);
    expect(await state("SIM-C")).toEqual([["SIM-C", "COCOK", null]]);
    const stale = await importCsv(ADMIN(), fileF(lnF("SIM-C", "2027-01-10", "capture", "challenge"), lnF("ASING-9", "2027-01-05", "capture", "accept")), "challenge-ulang.csv");
    expect(stale.changes).toEqual([]);
    expect(await state("SIM-C")).toEqual([["SIM-C", "COCOK", null]]);
    expect(await audits("integration.settlement.status-changed")).toHaveLength(1);
  });

  it("refund lebih berat daripada fraud: bila keduanya tercatat, alasan yang ditampilkan REFUND_CHARGEBACK; accept yang lebih baru dari fraud tetapi lebih lama dari refund tidak membalik", async () => {
    await pay("SIM-C");
    await importCsv(ADMIN(), fileF(lnF("SIM-C", "2027-01-10", "capture", "challenge")), "challenge.csv");
    await importCsv(ADMIN(), fileF(lnF("SIM-C", "2027-01-20", "refund", "")), "refund.csv");
    expect(await state("SIM-C")).toEqual([["SIM-C", "SELISIH", "REFUND_CHARGEBACK"]]);
    await importCsv(ADMIN(), fileF(lnF("SIM-C", "2027-01-12", "capture", "accept")), "accept-12jan.csv");
    expect(await state("SIM-C")).toEqual([["SIM-C", "SELISIH", "REFUND_CHARGEBACK"]]);
  });
});

describe("pratinjau, idempotensi berkas, dan buku", () => {
  it("pratinjau memakai aturan yang sama (SELISIH tetap, tidak ada perubahan) dan tidak menulis apa pun; impor ulang berkas identik tetap 409 tanpa efek", async () => {
    await pay("SIM-A");
    await importCsv(ADMIN(), file(ln("SIM-A", "2027-01-10")), "10jan.csv");
    await importCsv(ADMIN(), file(ln("SIM-A", "2027-01-15", "refund")), "15jan.csv");
    const batches = await prisma.integrationSettlementBatch.count();
    const text = file(ln("SIM-A", "2027-01-10"), noise(3));
    const pv = await previewSettlementImport(ADMIN(), { fileName: "ulang.csv", text });
    expect(pv.changes).toEqual([]);
    expect(pv.counts).toMatchObject({ mismatch: 1, matched: 0, changed: 0 });
    expect(await prisma.integrationSettlementBatch.count()).toBe(batches);
    await importCsv(ADMIN(), text, "ulang.csv");
    const dup = (await importCsv(ADMIN(), text, "ulang-lagi.csv").then(() => null, (e: unknown) => e)) as AppError;
    expect(dup).toBeInstanceOf(AppError);
    expect(dup.status).toBe(409);
    expect(dup.extra).toMatchObject({ reason: "FILE_ALREADY_IMPORTED" });
    expect(await state("SIM-A")).toEqual([["SIM-A", "SELISIH", "REFUND_CHARGEBACK"]]);
    expect(await prisma.integrationSettlementBatch.count()).toBe(batches + 1);
  });
});

describe("skenario hitung tangan: rangkaian impor, lonceng/ringkasan, buku tidak bergeser, db:reconcile bersih", () => {
  it("F1 → F2 → F3 (lihat kepala berkas): status akhir, hitungan per impor, audit, lonceng, ringkasan halaman, sidik buku, dan db:reconcile", async () => {
    await pay("SIM-A");
    await pay("SIM-B");
    await pay("SIM-C");
    await pay("SIM-D", `${D(10)}T08:00:00+07:00`);
    await pay("SIM-E", `${D(0)}T09:00:00+07:00`);
    const books = await bookFingerprint();

    const f1 = await importCsv(ADMIN(), fileF(lnF("SIM-A", "2027-01-10", "settlement", ""), lnF("SIM-B", "2027-01-10", "settlement", ""), lnF("SIM-C", "2027-01-10", "capture", "challenge")), "F1.csv");
    expect(f1.counts).toEqual({ rows: 3, errors: 0, matched: 2, mismatch: 1, changed: 0, unknown: 0, alreadyMatched: 0, duplicate: 0, ambiguous: 0 });
    expect(await state("SIM-A", "SIM-B", "SIM-C")).toEqual([["SIM-A", "COCOK", null], ["SIM-B", "COCOK", null], ["SIM-C", "SELISIH", "FRAUD_BUKAN_ACCEPT"]]);

    const f2 = await importCsv(ADMIN(), fileF(lnF("SIM-A", "2027-01-15", "refund", ""), lnF("SIM-C", "2027-01-12", "capture", "accept")), "F2.csv");
    expect(f2.counts).toEqual({ rows: 2, errors: 0, matched: 1, mismatch: 1, changed: 2, unknown: 0, alreadyMatched: 0, duplicate: 0, ambiguous: 0 });
    expect(await state("SIM-A", "SIM-B", "SIM-C")).toEqual([["SIM-A", "SELISIH", "REFUND_CHARGEBACK"], ["SIM-B", "COCOK", null], ["SIM-C", "COCOK", null]]);

    const f3 = await importCsv(ADMIN(), fileF(lnF("SIM-A", "2027-01-10", "settlement", ""), lnF("SIM-B", "2027-01-10", "settlement", ""), lnF("SIM-C", "2027-01-10", "capture", "challenge"), lnF("ASING-1", "2027-01-05", "settlement", "")), "F3.csv");
    expect(f3.counts).toEqual({ rows: 4, errors: 0, matched: 0, mismatch: 1, changed: 0, unknown: 1, alreadyMatched: 1, duplicate: 0, ambiguous: 0 });
    expect(f3.changes).toEqual([]);
    expect(f3.rows.map((r) => r.outcome)).toEqual(["COCOK", "SUDAH_COCOK", "SELISIH", "TAK_DIKENAL"]);
    expect(await state("SIM-A", "SIM-B", "SIM-C", "SIM-D", "SIM-E")).toEqual([
      ["SIM-A", "SELISIH", "REFUND_CHARGEBACK"], ["SIM-B", "COCOK", null], ["SIM-C", "COCOK", null], ["SIM-D", "BELUM_DICOCOKKAN", null], ["SIM-E", "BELUM_DICOCOKKAN", null],
    ]);

    // audit (SQL langsung): matched A,B (F1) · mismatch C (F1) · status-changed A (COCOK→SELISIH) dan C (SELISIH→COCOK) (F2) · F3 tidak menambah apa pun
    expect((await audits("integration.settlement.matched")).map((a) => a.entityId).sort()).toEqual([(await matchOf("SIM-A")).paymentId, (await matchOf("SIM-B")).paymentId].sort());
    expect(await audits("integration.settlement.mismatch")).toHaveLength(1);
    expect(await audits("integration.settlement.status-changed")).toHaveLength(2);
    expect(await audits("integration.settlement.import")).toHaveLength(3);
    expect(await prisma.$queryRaw<{ s: string; n: bigint }[]>`SELECT status::text AS s, count(*)::bigint AS n FROM integration_settlement_matches GROUP BY status ORDER BY status`).toEqual([
      { s: "BELUM_DICOCOKKAN", n: 2n }, { s: "COCOK", n: 2n }, { s: "SELISIH", n: 1n },
    ]);

    // lonceng dan ringkasan: HANYA D (belum dicocokkan > 2 hari) dan A (selisih); E baru dibayar tidak dihitung; B, C COCOK tidak dihitung
    expect(await countSettlementAttention()).toEqual({ staleUnmatched: 1, mismatch: 1, staleDays: 2 });
    expect(await bells()).toEqual([["settlement-unmatched", 1], ["settlement-mismatch", 1]]);
    expect((await listSettlementMatches(ADMIN(), {})).summary).toMatchObject({ total: 5, belumDicocokkan: 2, cocok: 2, selisih: 1, belumLebihDari2Hari: 1 });

    // buku kas/akrual tidak bergeser sedikit pun dan rekonsiliasi bersih
    expect(await bookFingerprint()).toEqual(books);
    const rec = reconcile();
    expect(rec.code, rec.text).toBe(0);
  }, 120_000);
});
