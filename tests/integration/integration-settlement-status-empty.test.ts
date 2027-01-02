import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { prisma } from "@/server/db";
import { resetDb } from "../helpers/db";
import { D } from "../helpers/participant-payload";
import { importCsv, setPaidAt, settlementWorld, type SettlementWorld } from "../helpers/settlement";
import { getNotifications } from "@/server/services/notifications";
import { countSettlementAttention, previewSettlementImport } from "@/server/services/integration-settlement";
import { getTrialBalance } from "@/server/services/finance-ledger";

/**
 * R7-E5 (temuan audit ulang P7R-3; keputusan #113): SEL STATUS KOSONG pada berkas yang punya kolom status BUKAN bukti → SELISIH `STATUS_TIDAK_DIKENAL`.
 * Berkas TANPA kolom status diperlakukan seperti sebelumnya (semua baris dianggap settlement; parser memberi peringatan). Aturan: src/lib/integration/settlement-match.ts
 * (`judgeRow`), penanda `SettlementCsvRow.statusColumn`; kontrak docs/INTEGRASI-WEB-UTAMA.md §8.11 butir 3 dan §14c.
 *
 * HITUNG TANGAN (lima pembayaran web, bruto Rp1.004.440 semuanya; E dibayar hari ini dan tidak pernah muncul):
 *   F1 (berkas BER-kolom Status) : A "settlement" · B sel kosong · C sel hanya spasi · F dua baris (settlement + sel kosong)
 *                                  → A COCOK; B, C, F SELISIH STATUS_TIDAK_DIKENAL (baris sah F tidak menutupi baris kosongnya). Hitungan berkas: 5 baris, 1 cocok, 3 selisih.
 *   F2 (berkas TANPA kolom Status): D 1004440                                       → D COCOK (perilaku lama) + peringatan "tidak memiliki kolom status".
 *   F3 (BER-kolom Status)         : B "settlement" (koreksi)                         → B COCOK (dibalik, diaudit); C dan F tetap SELISIH.
 *   Akhir: COCOK = A, B, D (3) · SELISIH = C, F (2) · BELUM_DICOCOKKAN = E (1) → lonceng: 2 selisih, 0 terlambat; audit: matched A, D (2), mismatch B, C, F (3), status-changed B (1).
 */
let w: SettlementWorld;
const ADMIN = () => w.fx.admin;
const HDR = "Order ID,Transaction ID,Payment Type,Settlement Time,Gross Amount,Status";
const ln = (mid: string, status: string, date = "2027-01-10", gross = "1004440") => `${mid},${mid.toLowerCase()}-trx,bank_transfer,${date} 03:00:00,${gross},${status}`;
const file = (...rows: string[]) => [HDR, ...rows].join("\n");
const noise = (n: number) => ln(`ASING-${n}`, "settlement", "2027-01-05");

const matchOf = (mid: string) => prisma.integrationSettlementMatch.findFirstOrThrow({ where: { midtransOrderId: mid } });
const audits = (action: string) => prisma.auditLog.findMany({ where: { action }, orderBy: { createdAt: "asc" } });
const state = async (...mids: string[]) => Promise.all(mids.map(async (m) => { const r = await matchOf(m); return [m, r.status, r.reasonCode] as const; }));
const pay = async (mid: string) => { const p = await w.web(mid); await setPaidAt(mid, `${D(0)}T09:00:00+07:00`); return p; };

async function bookFingerprint() {
  const tables = ["payments", "invoices", "invoice_items", "cash_accounts", "cash_entries", "cash_transfers", "journal_entries", "journal_lines", "coa_accounts", "bank_statements", "bank_matches"];
  const out: Record<string, string> = {};
  for (const t of tables) out[t] = (await prisma.$queryRawUnsafe<{ h: string }[]>(`SELECT md5(COALESCE(string_agg(x::text, '|' ORDER BY x::text), '')) AS h FROM ${t} x`))[0]!.h;
  out.trialBalance = JSON.stringify(await getTrialBalance(w.fx.finance));
  return out;
}

beforeEach(async () => {
  await resetDb();
  w = await settlementWorld();
});
afterEach(() => { vi.restoreAllMocks(); });

describe("sel status kosong pada berkas ber-kolom status = SELISIH STATUS_TIDAK_DIKENAL", () => {
  it("hitung tangan F1 → F2 → F3: sel kosong/spasi bukan bukti, baris sah tidak menutupinya, berkas tanpa kolom status tetap COCOK, koreksi membalik; lonceng, audit, dan buku", async () => {
    for (const m of ["SIM-A", "SIM-B", "SIM-C", "SIM-D", "SIM-E", "SIM-F"]) await pay(m);
    const books = await bookFingerprint();

    const f1 = await importCsv(ADMIN(), file(ln("SIM-A", "settlement"), ln("SIM-B", ""), ln("SIM-C", "   "), ln("SIM-F", "settlement"), ln("SIM-F", "")), "F1.csv");
    // F: dua baris dengan isi yang sama kecuali status; baris kedua (sel kosong) BUKAN kembar baris pertama
    expect(f1.counts).toEqual({ rows: 5, errors: 0, matched: 1, mismatch: 3, changed: 0, unknown: 0, alreadyMatched: 0, duplicate: 0, ambiguous: 0 });
    expect(f1.issues).toEqual([]); // berkas punya kolom status: tanpa peringatan
    expect(await state("SIM-A", "SIM-B", "SIM-C", "SIM-F")).toEqual([
      ["SIM-A", "COCOK", null], ["SIM-B", "SELISIH", "STATUS_TIDAK_DIKENAL"], ["SIM-C", "SELISIH", "STATUS_TIDAK_DIKENAL"], ["SIM-F", "SELISIH", "STATUS_TIDAK_DIKENAL"],
    ]);
    expect(f1.rows.map((r) => [r.midtransOrderId, r.outcome])).toEqual([["SIM-A", "COCOK"], ["SIM-B", "SELISIH"], ["SIM-C", "SELISIH"], ["SIM-F", "COCOK"], ["SIM-F", "SELISIH"]]);
    expect(f1.rows[1]!.detail).toContain("Sel status kosong");
    expect(f1.rows[3]!.detail).toContain("pembayaran berstatus SELISIH"); // baris sah F tercatat sesuai, tetapi pembayarannya SELISIH
    expect((await matchOf("SIM-B")).reasonDetail).toContain("Sel status kosong");
    // teks yang disimpan: status kosong = NULL di basis data (bukan string kosong)
    const stored = await prisma.$queryRaw<{ o: string; s: string | null }[]>`SELECT "midtransOrderId" AS o, "statusText" AS s FROM integration_settlement_rows ORDER BY "rowNo"`;
    expect(stored.map((r) => [r.o, r.s])).toEqual([["SIM-A", "settlement"], ["SIM-B", null], ["SIM-C", null], ["SIM-F", "settlement"], ["SIM-F", null]]);

    // F2: tanpa kolom status → perilaku lama
    const f2 = await importCsv(ADMIN(), "order_id,amount\nSIM-D,1004440", "F2.csv");
    expect(f2.counts).toMatchObject({ rows: 1, matched: 1, mismatch: 0 });
    expect(f2.issues).toEqual([expect.objectContaining({ severity: "WARNING", message: expect.stringContaining("tidak memiliki kolom status") })]);
    expect(await state("SIM-D")).toEqual([["SIM-D", "COCOK", null]]);

    // F3: koreksi B → COCOK (dibalik, diaudit); C dan F tetap
    const f3 = await importCsv(ADMIN(), file(ln("SIM-B", "settlement"), noise(1)), "F3.csv");
    expect(f3.counts).toMatchObject({ rows: 2, matched: 1, mismatch: 0, changed: 1, unknown: 1 });
    expect(f3.changes).toEqual([expect.objectContaining({ from: "SELISIH", to: "COCOK", change: "CHANGED_TO_COCOK" })]);
    expect(await state("SIM-A", "SIM-B", "SIM-C", "SIM-D", "SIM-E", "SIM-F")).toEqual([
      ["SIM-A", "COCOK", null], ["SIM-B", "COCOK", null], ["SIM-C", "SELISIH", "STATUS_TIDAK_DIKENAL"], ["SIM-D", "COCOK", null], ["SIM-E", "BELUM_DICOCOKKAN", null], ["SIM-F", "SELISIH", "STATUS_TIDAK_DIKENAL"],
    ]);

    expect((await audits("integration.settlement.matched")).map((a) => a.entityId).sort()).toEqual([(await matchOf("SIM-A")).paymentId, (await matchOf("SIM-D")).paymentId].sort());
    expect((await audits("integration.settlement.mismatch")).map((a) => a.entityId).sort()).toEqual([(await matchOf("SIM-B")).paymentId, (await matchOf("SIM-C")).paymentId, (await matchOf("SIM-F")).paymentId].sort());
    expect(await audits("integration.settlement.status-changed")).toHaveLength(1);
    expect(await countSettlementAttention()).toEqual({ staleUnmatched: 0, mismatch: 2, staleDays: 2 });
    expect((await getNotifications(ADMIN())).filter((n) => n.id.startsWith("settlement-")).map((n) => [n.id, n.count])).toEqual([["settlement-mismatch", 2]]);
    expect(await bookFingerprint()).toEqual(books); // buku tidak bergeser sedikit pun
  }, 120_000);

  it("pratinjau memakai aturan yang sama dan tidak menulis apa pun", async () => {
    await pay("SIM-A");
    const pv = await previewSettlementImport(ADMIN(), { fileName: "p.csv", text: file(ln("SIM-A", "")) });
    expect(pv.counts).toMatchObject({ rows: 1, matched: 0, mismatch: 1 });
    expect(pv.changes).toEqual([expect.objectContaining({ to: "SELISIH", reason: "STATUS_TIDAK_DIKENAL", change: "NEW_SELISIH" })]);
    expect(pv.rows[0]).toMatchObject({ outcome: "SELISIH", statusText: null });
    expect(await prisma.integrationSettlementBatch.count()).toBe(0);
    expect(await state("SIM-A")).toEqual([["SIM-A", "BELUM_DICOCOKKAN", null]]);
  });

  it("riwayat membaca penanda kolom status dari berkas asalnya: baris kosong 20 Jan (berkas ber-kolom status) tidak menggantikan refund 15 Jan walau berkas lama diimpor sesudahnya", async () => {
    await pay("SIM-R");
    await importCsv(ADMIN(), file(ln("SIM-R", "refund", "2027-01-15")), "R1-refund.csv");
    await importCsv(ADMIN(), file(ln("SIM-R", "", "2027-01-20")), "R2-kosong.csv"); // lebih baru tetapi bukan bukti
    expect(await state("SIM-R")).toEqual([["SIM-R", "SELISIH", "REFUND_CHARGEBACK"]]);
    const r3 = await importCsv(ADMIN(), file(ln("SIM-R", "settlement", "2027-01-12"), noise(2)), "R3-lama.csv"); // laporan lama sah; baris 20 Jan di riwayat tetap bukan bukti
    expect(r3.changes).toEqual([]);
    expect(await state("SIM-R")).toEqual([["SIM-R", "SELISIH", "REFUND_CHARGEBACK"]]);
    // sebaliknya: berkas TANPA kolom status bertanggal lebih akhir membuktikan dan menggantikan refund
    await pay("SIM-S");
    await importCsv(ADMIN(), file(ln("SIM-S", "refund", "2027-01-15")), "S1.csv");
    await importCsv(ADMIN(), "order_id,amount,settlement_time\nSIM-S,1004440,2027-01-20", "S2-tanpa-status.csv");
    expect(await state("SIM-S")).toEqual([["SIM-S", "COCOK", null]]);
  });
});
