import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// Kunci VAPID sungguhan harus ada SEBELUM env() pertama dibaca: ringkasan harian hanya berjalan bila notifikasi desktop aktif.
vi.hoisted(async () => {
  const webpush = (await import("web-push")).default;
  const k = webpush.generateVAPIDKeys();
  process.env.VAPID_PUBLIC_KEY = k.publicKey;
  process.env.VAPID_PRIVATE_KEY = k.privateKey;
  process.env.VAPID_SUBJECT = "mailto:admin@test.local";
});
/** Sesi pengguna untuk uji route manusia (requireApiUser dibaca dari modul auth/current). */
const session = vi.hoisted(() => ({ user: null as unknown }));
vi.mock("@/server/auth/current", () => ({ requireApiUser: async () => session.user }));

import { prisma } from "@/server/db";
import { resetDb } from "../helpers/db";
import { D } from "../helpers/participant-payload";
import { csv, csvLine, importCsv, setPaidAt, settlementWorld, type SettlementWorld } from "../helpers/settlement";
import { getNotifications } from "@/server/services/notifications";
import { countSettlementAttention, listSettlementMatches, loadSettlementAttention } from "@/server/services/integration-settlement";
import { reviewSettlementMatch } from "@/server/services/integration-settlement-review";
import { listPaymentChecks } from "@/server/services/payment-checks";
import { enqueueSettlementDigest } from "@/server/services/push";
import { getTrialBalance } from "@/server/services/finance-ledger";
import { recordPayment } from "@/server/services/payments";
import { SETTLEMENT_REVIEW_KEYS } from "@/lib/integration/settlement-review";
import * as REVIEW_ROUTE_MODULE from "@/app/api/integration/settlement/matches/[paymentId]/review/route";
import { AppError } from "@/server/errors";
import type { Actor } from "@/server/actor";

/**
 * R7-E8 (keputusan CEO #121, usulan W-5 opsi C): CATATAN TINJAUAN pembayaran web SELISIH / BELUM_DICOCOKKAN.
 *   • Tabel integrasi BARU `integration_settlement_reviews` (append-only; seq naik per pembayaran; alasan ≥ 5 karakter; pelaku manusia; waktu) — tabel lama tidak disentuh.
 *   • Lonceng, ringkasan harian, dan butir peringatan tutup buku (R7-E3) hanya menghitung yang BELUM ditinjau; tab status tetap menampilkan semuanya.
 *   • Dibuka kembali OTOMATIS (dihitung, tanpa UPDATE) bila impor berikutnya mengubah alasan selisih atau membalik keputusan; mengimpor ulang laporan lama BUKAN cara membersihkan lonceng.
 * Pembayaran web NYATA (route mesin bertanda tangan); laporan SINTETIS; hasil dibuktikan dengan SQL langsung, audit, lonceng, ringkasan harian, dan sidik buku.
 *
 * HITUNG TANGAN skenario baku (semua bruto Rp1.004.440; laporan salah = Rp1.000.000):
 *   S1, S2 SELISIH NOMINAL_BERBEDA · S3 SELISIH REFUND_CHARGEBACK (dibayar 9 hari lalu) · U1 BELUM 5 hari · U2 BELUM 10 hari · N1 BELUM 1 hari (baru) · C1 COCOK
 *   Sebelum tinjauan : lonceng "belum dicocokkan > 2 hari" = 2 (U1, U2), "selisih belum ditinjau" = 3 (S1, S2, S3)            → 5 butir
 *   Tinjau S1 dan U1 : 1 dan 2                                                                                              → turun TEPAT 2
 *   Tinjau S2        : 1 dan 1;  tinjau N1 (baru, tidak dihitung lonceng) : tetap 1 dan 1;  C1 (COCOK) ditolak
 *   Tab status tetap menampilkan semuanya: SELISIH 3 baris, BELUM 3 baris, COCOK 1 baris.
 */
let w: SettlementWorld;
const ADMIN = () => w.fx.admin;
const FIN = () => w.fx.finance;
const trx = (m: string) => `${m.toLowerCase()}-trx`;
const wrong = (m: string, amount = "1000000.00") => csvLine(m, trx(m), amount);
const ok = (m: string) => csvLine(m, trx(m), "1004440.00");
const refund = (m: string) => csvLine(m, trx(m), "1004440.00", "refund");
/** Baris laporan dengan TANGGAL baris eksplisit (kolom Settlement Time). */
const HDR = "Order ID,Transaction ID,Payment Type,Settlement Time,Gross Amount,Status";
const ln = (m: string, date: string, status = "settlement", gross = "1004440") => `${m},${trx(m)},bank_transfer,${date} 03:00:00,${gross},${status}`;
const file = (...rows: string[]) => [HDR, ...rows].join("\n");

const pay = async (mid: string, paidAt: string | null = `${D(9)}T09:00:00+07:00`) => { const p = await w.web(mid); await setPaidAt(mid, paidAt); return p; };
const rv = (actor: Actor, p: { paymentId: string }, key: string, reason = "Sudah dicek di dashboard Midtrans, dicatat manual") =>
  reviewSettlementMatch(actor, p.paymentId, { reason, reasonAtReview: key });
const bells = async (a: Actor = ADMIN()) => Object.fromEntries((await getNotifications(a)).filter((n) => n.id.startsWith("settlement-")).map((n) => [n.id, n.count]));
const attention = () => countSettlementAttention();
const matchOf = (mid: string) => prisma.integrationSettlementMatch.findFirstOrThrow({ where: { midtransOrderId: mid } });
const reviewsOf = (paymentId: string) => prisma.integrationSettlementReview.findMany({ where: { paymentId }, orderBy: { seq: "asc" } });
const audits = (action: string) => prisma.auditLog.findMany({ where: { action }, orderBy: { createdAt: "asc" } });
const err = async (p: Promise<unknown>) => (await p.then(() => null, (e: unknown) => e)) as AppError | null;
/** Pesan galat basis data (atau "TIDAK DITOLAK" bila perintah berhasil): dicocokkan dengan `toMatch` agar kegagalan = kegagalan ASSERTION, bukan galat tak terduga. */
const rej = async (p: Promise<unknown>): Promise<string> => p.then(() => "TIDAK DITOLAK", (e: unknown) => (e instanceof Error ? e.message : String(e)));
const tab = async (status: "SELISIH" | "BELUM_DICOCOKKAN" | "COCOK", extra: Record<string, unknown> = {}) => listSettlementMatches(ADMIN(), { status, pageSize: 100, ...extra });

/** Skenario baku (lihat kepala berkas). */
async function scenario() {
  const S1 = await pay("RV-S1", `${D(9)}T09:00:00+07:00`), S2 = await pay("RV-S2", `${D(9)}T10:00:00+07:00`), S3 = await pay("RV-S3", `${D(9)}T11:00:00+07:00`); // urutan daftar = waktu bayar
  const U1 = await pay("RV-U1", `${D(5)}T12:00:00+07:00`), U2 = await pay("RV-U2", `${D(10)}T08:00:00+07:00`), N1 = await pay("RV-N1", `${D(1)}T12:00:00+07:00`);
  const C1 = await pay("RV-C1");
  await importCsv(ADMIN(), csv(wrong("RV-S1"), wrong("RV-S2"), refund("RV-S3"), ok("RV-C1")));
  return { S1, S2, S3, U1, U2, N1, C1 };
}

/** Sidik jari seluruh tabel buku + tabel pencocokan + neraca saldo: catatan tinjauan TIDAK BOLEH menggeser satu pun. */
async function fingerprint() {
  const tables = ["payments", "invoices", "invoice_items", "cash_accounts", "cash_entries", "cash_transfers", "journal_entries", "journal_lines", "coa_accounts", "bank_statements", "bank_matches",
    "integration_settlement_matches", "integration_settlement_batches", "integration_settlement_rows"];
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
  session.user = null;
});
afterEach(() => { vi.restoreAllMocks(); session.user = null; });

// ───────────────────────────── Hitung tangan: lonceng turun tepat sebanyak yang ditinjau ─────────────────────────────

describe("lonceng hanya menghitung yang BELUM ditinjau; tab status tetap menampilkan semuanya (hitung tangan)", () => {
  it("3 SELISIH + 2 belum dicocokkan > 2 hari: tinjau 2 → lonceng turun TEPAT 2; tinjau pembayaran baru / COCOK tidak mengubah hitungan; daftar tetap lengkap", async () => {
    const p = await scenario();
    expect(await bells()).toEqual({ "settlement-unmatched": 2, "settlement-mismatch": 3 });
    expect(await attention()).toEqual({ staleUnmatched: 2, mismatch: 3, staleDays: 2 });

    const r1 = await rv(ADMIN(), p.S1, "NOMINAL_BERBEDA");
    const r2 = await rv(FIN(), p.U1, "BELUM_DICOCOKKAN"); // Finance Manager (cadangan) meninjau pembayaran yang belum dicocokkan
    expect([r1.created, r2.created]).toEqual([true, true]);
    expect(await bells()).toEqual({ "settlement-unmatched": 1, "settlement-mismatch": 2 }); // 5 → 3: turun tepat 2
    expect(await bells(FIN())).toEqual({ "settlement-unmatched": 1, "settlement-mismatch": 2 }); // Administrator dan Finance Manager melihat hitungan yang sama

    await rv(ADMIN(), p.S2, "NOMINAL_BERBEDA");
    expect(await bells()).toEqual({ "settlement-unmatched": 1, "settlement-mismatch": 1 });
    await rv(ADMIN(), p.N1, "BELUM_DICOCOKKAN"); // belum dicocokkan yang masih baru boleh ditinjau, tetapi memang tidak dihitung lonceng
    expect(await bells()).toEqual({ "settlement-unmatched": 1, "settlement-mismatch": 1 });
    expect((await err(rv(ADMIN(), p.C1, "NOMINAL_BERBEDA")))).toMatchObject({ status: 409, extra: { reason: "SETTLEMENT_ALREADY_MATCHED" } });
    expect(await bells()).toEqual({ "settlement-unmatched": 1, "settlement-mismatch": 1 });
    expect(await attention()).toEqual({ staleUnmatched: 1, mismatch: 1, staleDays: 2 });

    // Tab status tetap menampilkan SEMUANYA; yang ditinjau hanya diberi tanda.
    const selisih = await tab("SELISIH");
    expect(selisih.items.map((i) => [i.midtransOrderId, i.reviewed])).toEqual([["RV-S1", true], ["RV-S2", true], ["RV-S3", false]]);
    expect(selisih.items.map((i) => i.reason)).toEqual(["NOMINAL_BERBEDA", "NOMINAL_BERBEDA", "REFUND_CHARGEBACK"]); // statusnya sendiri tidak berubah
    const belum = await tab("BELUM_DICOCOKKAN");
    expect(belum.items.map((i) => [i.midtransOrderId, i.reviewed, i.stale])).toEqual([["RV-U2", false, true], ["RV-U1", true, true], ["RV-N1", true, false]]);
    expect((await tab("COCOK")).items.map((i) => [i.midtransOrderId, i.reviewable, i.reviewed, i.reviewKey])).toEqual([["RV-C1", false, false, null]]);
    expect(selisih.summary).toMatchObject({ selisih: 3, selisihBelumDitinjau: 1, belumDicocokkan: 3, belumLebihDari2Hari: 2, belumLebihDari2HariBelumDitinjau: 1, cocok: 1 });

    // Saringan tinjauan: belum = (belum ditinjau), sudah = (catatan terbaru masih berlaku).
    expect((await tab("SELISIH", { review: "belum" })).items.map((i) => i.midtransOrderId)).toEqual(["RV-S3"]);
    expect((await tab("SELISIH", { review: "sudah" })).items.map((i) => i.midtransOrderId)).toEqual(["RV-S1", "RV-S2"]);
    expect((await tab("BELUM_DICOCOKKAN", { review: "belum" })).items.map((i) => i.midtransOrderId)).toEqual(["RV-U2"]);
    expect((await tab("BELUM_DICOCOKKAN", { review: "sudah" })).items.map((i) => i.midtransOrderId)).toEqual(["RV-U1", "RV-N1"]);
    expect((await tab("BELUM_DICOCOKKAN", { review: "belum", staleOnly: "1" })).items.map((i) => i.midtransOrderId)).toEqual(["RV-U2"]);
    expect(await err(listSettlementMatches(ADMIN(), { review: "ngawur" }))).toMatchObject({ code: "VALIDATION" });

    // Catatan melekat pada barisnya: pelaku, waktu, alasan, keadaan yang ditinjau.
    const s1 = selisih.items[0]!;
    expect(s1.review).toMatchObject({ seq: 1, reason: "Sudah dicek di dashboard Midtrans, dicatat manual", reasonAtReview: "NOMINAL_BERBEDA", reasonAtReviewLabel: "Nominal berbeda", reviewedById: ADMIN().userId, reviewedByName: ADMIN().name, current: true });
    expect(s1.reviewKey).toBe("NOMINAL_BERBEDA");
    expect(belum.items.find((i) => i.midtransOrderId === "RV-U1")!.review).toMatchObject({ reviewedById: FIN().userId, reasonAtReview: "BELUM_DICOCOKKAN" });
  });
});

// ───────────────────────────── Dibuka kembali otomatis (dihitung, tanpa UPDATE) ─────────────────────────────

describe("dibuka kembali otomatis bila impor berikutnya mengubah alasan selisih atau membalik keputusan", () => {
  it("nominal → refund, belum dicocokkan → selisih, COCOK lalu SELISIH lagi dengan alasan yang SAMA: kembali terhitung; impor yang tidak mengubah keadaan: tetap ditinjau", async () => {
    const [R1, R2, R3, R4] = [await pay("RO-1"), await pay("RO-2", `${D(9)}T09:00:00+07:00`), await pay("RO-3"), await pay("RO-4")];
    await importCsv(ADMIN(), csv(wrong("RO-1"), wrong("RO-3"), wrong("RO-4")), "a.csv");
    await rv(ADMIN(), R1, "NOMINAL_BERBEDA"); await rv(ADMIN(), R2, "BELUM_DICOCOKKAN"); await rv(ADMIN(), R3, "NOMINAL_BERBEDA"); await rv(ADMIN(), R4, "NOMINAL_BERBEDA");
    expect(await bells()).toEqual({}); // semuanya ditinjau: lonceng bersih (R2 belum dicocokkan 9 hari, ditinjau)
    expect(await attention()).toEqual({ staleUnmatched: 0, mismatch: 0, staleDays: 2 });
    const batchBefore4 = (await matchOf("RO-4")).batchId;

    // (1) SELISIH nominal → SELISIH refund: alasannya berubah, tinjauan lama tidak berlaku
    await importCsv(ADMIN(), csv(refund("RO-1")), "b.csv");
    expect((await matchOf("RO-1")).reasonCode).toBe("REFUND_CHARGEBACK");
    expect(await attention()).toEqual({ staleUnmatched: 0, mismatch: 1, staleDays: 2 });
    const ro1 = (await tab("SELISIH")).items.find((i) => i.midtransOrderId === "RO-1")!;
    expect([ro1.reviewed, ro1.review, ro1.reviews.map((r) => [r.seq, r.reasonAtReview, r.current])]).toEqual([false, null, [[1, "NOMINAL_BERBEDA", false]]]); // riwayat tetap ada, hanya tidak berlaku

    // (2) belum dicocokkan (ditinjau) → SELISIH: keadaannya lain
    await importCsv(ADMIN(), csv(wrong("RO-2")), "c.csv");
    expect(await attention()).toEqual({ staleUnmatched: 0, mismatch: 2, staleDays: 2 });

    // (3) COCOK lalu SELISIH lagi dengan alasan SAMA (NOMINAL_BERBEDA) lewat berkas lain: tinjauan lama tidak berlaku
    await importCsv(ADMIN(), csv(ok("RO-3")), "d.csv");
    expect((await matchOf("RO-3")).status).toBe("COCOK");
    expect(await attention()).toEqual({ staleUnmatched: 0, mismatch: 2, staleDays: 2 }); // COCOK keluar dari lonceng dengan sendirinya
    expect((await tab("COCOK")).items.find((i) => i.midtransOrderId === "RO-3")).toMatchObject({ reviewable: false, reviewed: false });
    await importCsv(ADMIN(), csv(wrong("RO-3", "990000.00")), "e.csv");
    const m3 = await matchOf("RO-3");
    expect([m3.status, m3.reasonCode]).toEqual(["SELISIH", "NOMINAL_BERBEDA"]);
    expect(await attention()).toEqual({ staleUnmatched: 0, mismatch: 3, staleDays: 2 });
    expect((await reviewsOf(R3.paymentId)).map((r) => [r.seq, r.reasonAtReview])).toEqual([[1, "NOMINAL_BERBEDA"]]); // catatan lama tidak diubah

    // (4) impor yang TIDAK mengubah keadaan (selisih nominal yang sama, berkas lain): tetap ditinjau
    const r4 = await importCsv(ADMIN(), csv(wrong("RO-4")), "f.csv");
    expect(r4.changes).toEqual([]);
    expect((await matchOf("RO-4")).batchId).toBe(batchBefore4);
    expect(await attention()).toEqual({ staleUnmatched: 0, mismatch: 3, staleDays: 2 }); // RO-1, RO-2, RO-3; RO-4 tetap ditinjau

    // Meninjau ulang keadaan yang baru: catatan baru (seq 2) menutupnya; yang lama tetap di riwayat.
    expect((await rv(ADMIN(), R1, "REFUND_CHARGEBACK", "Refund sudah dicatat manual pada invoice")).review).toMatchObject({ seq: 2, current: true });
    expect(await attention()).toEqual({ staleUnmatched: 0, mismatch: 2, staleDays: 2 });
    const again = (await tab("SELISIH")).items.find((i) => i.midtransOrderId === "RO-1")!;
    expect(again.reviews.map((r) => [r.seq, r.reasonAtReview, r.current])).toEqual([[2, "REFUND_CHARGEBACK", true], [1, "NOMINAL_BERBEDA", false]]); // terbaru di atas
    expect(again.review?.seq).toBe(2);
    expect((await reviewsOf(R1.paymentId)).length).toBe(2); // append-only: tidak ada baris yang berubah
  });

  it("mengimpor ulang laporan LAMA bukan cara membersihkan lonceng: refund yang belum ditinjau tetap terhitung; yang sudah ditinjau tetap ditinjau (aturan lengket R7-E1 + catatan R7-E8)", async () => {
    const a = await pay("OLD-A");
    await importCsv(ADMIN(), file(ln("OLD-A", "2027-01-10")), "10jan.csv");
    await importCsv(ADMIN(), file(ln("OLD-A", "2027-01-15", "refund")), "15jan.csv");
    expect((await matchOf("OLD-A")).reasonCode).toBe("REFUND_CHARGEBACK");
    expect(await bells()).toEqual({ "settlement-mismatch": 1 });
    // unduh ulang rentang 1–10 Jan (sidik berbeda): hanya baris settlement lama → TIDAK membalik, TIDAK membersihkan lonceng
    const old = await importCsv(ADMIN(), file(ln("OLD-A", "2027-01-10"), ln("ASING-1", "2027-01-05")), "1-10jan-lagi.csv");
    expect(old.changes).toEqual([]);
    expect([(await matchOf("OLD-A")).status, (await matchOf("OLD-A")).reasonCode]).toEqual(["SELISIH", "REFUND_CHARGEBACK"]);
    expect(await bells()).toEqual({ "settlement-mismatch": 1 });
    // satu-satunya cara menutup lonceng = catatan tinjauan atas nama manusia
    await rv(FIN(), a, "REFUND_CHARGEBACK", "Refund dicek di dashboard; dicatat manual oleh Finance");
    expect(await bells()).toEqual({});
    await importCsv(ADMIN(), file(ln("OLD-A", "2027-01-10"), ln("ASING-2", "2027-01-06")), "1-10jan-lagi-lagi.csv");
    expect(await bells()).toEqual({}); // keadaan tidak berubah → catatan tetap berlaku
    expect((await tab("SELISIH")).items[0]).toMatchObject({ midtransOrderId: "OLD-A", reviewed: true, status: "SELISIH", reason: "REFUND_CHARGEBACK" });
    // bukti yang lebih BARU yang sah (settlement 20 Jan) membalik ke COCOK: keluar dari lonceng karena COCOK, bukan karena catatan
    await importCsv(ADMIN(), file(ln("OLD-A", "2027-01-20")), "20jan.csv");
    expect((await matchOf("OLD-A")).status).toBe("COCOK");
    expect((await tab("COCOK")).items[0]).toMatchObject({ midtransOrderId: "OLD-A", reviewed: false, reviewable: false });
  });
});

// ───────────────────────────── Aturan layanan: kelayakan, validasi, idempotensi, audit, izin ─────────────────────────────

describe("layanan tinjauan: kelayakan, validasi, idempotensi, audit", () => {
  it("COCOK ditolak (409); pembayaran non-web ditolak (422); id tak dikenal 404; id rusak 422; pembayaran web tanpa baris pencocokan 422 NO_MATCH_ROW — tidak ada yang tertulis", async () => {
    const c = await pay("EL-C");
    await importCsv(ADMIN(), csv(ok("EL-C")));
    const e1 = await err(rv(ADMIN(), c, "NOMINAL_BERBEDA"));
    expect(e1).toMatchObject({ code: "CONFLICT", status: 409, extra: { reason: "SETTLEMENT_ALREADY_MATCHED" } });
    expect(e1!.message).toMatch(/sudah COCOK/);

    const manual = await recordPayment(w.fx.finance, { cashAccountId: w.fx.bankAcctId, invoiceId: c.invoiceId, paymentDate: D(1), amount: 100_000, method: "Transfer" });
    const e2 = await err(reviewSettlementMatch(ADMIN(), manual.id, { reason: "Pembayaran manual", reasonAtReview: "BELUM_DICOCOKKAN" }));
    expect(e2).toMatchObject({ code: "VALIDATION", status: 422, extra: { reason: "NOT_WEB_PAYMENT" } });
    expect(e2!.message).toMatch(/Bukan pembayaran asal web/);

    expect(await err(reviewSettlementMatch(ADMIN(), randomUUID(), { reason: "Tidak ada", reasonAtReview: "BELUM_DICOCOKKAN" }))).toMatchObject({ code: "NOT_FOUND", status: 404 });
    expect(await err(reviewSettlementMatch(ADMIN(), "bukan-uuid", { reason: "Tidak ada", reasonAtReview: "BELUM_DICOCOKKAN" }))).toMatchObject({ code: "VALIDATION" });

    const lama = await pay("EL-LAMA"); // pembayaran web yang dicatat sebelum fitur pencocokan ada: barisnya belum dibuat
    await prisma.integrationSettlementMatch.delete({ where: { paymentId: lama.paymentId } });
    expect(await err(rv(ADMIN(), lama, "BELUM_DICOCOKKAN"))).toMatchObject({ code: "VALIDATION", extra: { reason: "NO_MATCH_ROW" } });
    expect(await prisma.integrationSettlementReview.count()).toBe(0);
    expect(await prisma.auditLog.count({ where: { action: "integration.settlement.review" } })).toBe(0);
  });

  it("alasan: minimal 5 karakter setelah dipangkas (4 ditolak, 5 diterima), maksimal 400; keadaan yang ditinjau wajib, dikenal, dan harus sama dengan keadaan sekarang (409 bila sudah berubah)", async () => {
    const s = await pay("VA-1");
    await importCsv(ADMIN(), csv(wrong("VA-1")));
    const bad = async (raw: unknown) => err(reviewSettlementMatch(ADMIN(), s.paymentId, raw));
    expect(await bad({ reason: "abcd", reasonAtReview: "NOMINAL_BERBEDA" })).toMatchObject({ code: "VALIDATION", fieldErrors: { reason: expect.stringContaining("wajib diisi") } });
    expect(await bad({ reason: "   abcd   ", reasonAtReview: "NOMINAL_BERBEDA" })).toMatchObject({ code: "VALIDATION" }); // dipangkas → 4
    expect(await bad({ reason: "     ", reasonAtReview: "NOMINAL_BERBEDA" })).toMatchObject({ code: "VALIDATION" });
    expect(await bad({ reasonAtReview: "NOMINAL_BERBEDA" })).toMatchObject({ code: "VALIDATION" });
    expect(await bad({ reason: 12345, reasonAtReview: "NOMINAL_BERBEDA" })).toMatchObject({ code: "VALIDATION" });
    expect(await bad({ reason: "x".repeat(401), reasonAtReview: "NOMINAL_BERBEDA" })).toMatchObject({ code: "VALIDATION", fieldErrors: { reason: expect.stringContaining("maksimal 400") } });
    expect(await bad({ reason: "Alasan cukup panjang" })).toMatchObject({ code: "VALIDATION", fieldErrors: { reasonAtReview: expect.stringContaining("wajib disebutkan") } });
    expect(await bad({ reason: "Alasan cukup panjang", reasonAtReview: "COCOK" })).toMatchObject({ code: "VALIDATION", fieldErrors: { reasonAtReview: expect.stringContaining("tidak dikenal") } });
    expect(await bad(null)).toMatchObject({ code: "VALIDATION" });
    expect(await prisma.integrationSettlementReview.count()).toBe(0);

    // keadaan yang dilihat peninjau sudah berubah (impor lain mengubahnya jadi refund) → ditolak, tidak ada yang tertulis
    await importCsv(ADMIN(), csv(refund("VA-1")), "refund.csv");
    const stale = await bad({ reason: "Alasan cukup panjang", reasonAtReview: "NOMINAL_BERBEDA" });
    expect(stale).toMatchObject({ code: "CONFLICT", status: 409, extra: { reason: "SETTLEMENT_STATE_CHANGED", currentKey: "REFUND_CHARGEBACK" } });
    expect(stale!.message).toMatch(/Refund \/ chargeback/);
    expect(await prisma.integrationSettlementReview.count()).toBe(0);

    const okR = await reviewSettlementMatch(ADMIN(), s.paymentId, { reason: "  Lima!  ", reasonAtReview: "REFUND_CHARGEBACK" }); // tepat 5 setelah dipangkas
    expect(okR.review.reason).toBe("Lima!");
    expect(await reviewSettlementMatch(FIN(), s.paymentId, { reason: "y".repeat(400), reasonAtReview: "REFUND_CHARGEBACK" })).toMatchObject({ created: true, review: { seq: 2 } });
  });

  it("IDEMPOTEN: alasan sama persis untuk keadaan yang sudah tertutup tidak menggandakan (klik ganda, juga serentak); alasan berbeda menambah catatan (seq + 1); satu audit per catatan baru", async () => {
    const s = await pay("ID-1");
    await importCsv(ADMIN(), csv(wrong("ID-1")));
    const a = await rv(ADMIN(), s, "NOMINAL_BERBEDA", "Dicek di dashboard Midtrans");
    const b = await rv(ADMIN(), s, "NOMINAL_BERBEDA", "Dicek di dashboard Midtrans");
    expect([a.created, b.created, b.review.id, b.review.seq]).toEqual([true, false, a.review.id, 1]);
    expect(await prisma.integrationSettlementReview.count()).toBe(1);
    expect(await prisma.auditLog.count({ where: { action: "integration.settlement.review" } })).toBe(1);
    const c = await rv(FIN(), s, "NOMINAL_BERBEDA", "Ditambah: selisih biaya sudah dibereskan saat pencairan");
    expect([c.created, c.review.seq, c.review.current]).toEqual([true, 2, true]);
    expect(await prisma.auditLog.count({ where: { action: "integration.settlement.review" } })).toBe(2);
    // alasan lama diajukan lagi setelah catatan baru: catatan TERBARU yang menentukan, jadi ini catatan baru (seq 3), bukan duplikat
    expect((await rv(ADMIN(), s, "NOMINAL_BERBEDA", "Dicek di dashboard Midtrans")).review.seq).toBe(3);

    // dua permintaan identik SERENTAK pada pembayaran lain: tepat satu catatan (baris pencocokan dikunci selama menulis)
    const t = await pay("ID-2");
    await importCsv(ADMIN(), csv(wrong("ID-2")), "kedua.csv");
    const both = await Promise.all([rv(ADMIN(), t, "NOMINAL_BERBEDA", "Klik ganda serentak"), rv(ADMIN(), t, "NOMINAL_BERBEDA", "Klik ganda serentak")]);
    expect(both.map((x) => x.created).sort()).toEqual([false, true]);
    expect((await reviewsOf(t.paymentId)).map((r) => r.seq)).toEqual([1]);
  });

  it("catatan menyimpan fakta yang benar (SQL langsung) dan audit lengkap; pelaku = yang meninjau; status pencocokan dan buku TIDAK berubah (sidik tabel identik); db:reconcile bersih", async () => {
    const p = await scenario();
    const before = await fingerprint();
    const matchBefore = await matchOf("RV-S1");
    const res = await rv(FIN(), p.S1, "NOMINAL_BERBEDA", "Selisih Rp4.440 = biaya layanan; dibereskan saat pencairan");
    await rv(ADMIN(), p.U1, "BELUM_DICOCOKKAN", "Transfer manual dicatat Finance; menunggu laporan pekan depan");
    expect(await fingerprint()).toEqual(before); // tidak ada tabel buku, pembayaran, invoice, baris pencocokan, batch, atau baris laporan yang bergeser

    const row = (await prisma.$queryRaw<Record<string, unknown>[]>`
      SELECT r."paymentId", r.seq, r.status::text AS status, r.reason, r."reasonAtReview", r."batchIdAtReview", r."reviewedById", r."createdAt" IS NOT NULL AS has_time
        FROM integration_settlement_reviews r WHERE r."paymentId" = ${p.S1.paymentId}::uuid`)[0]!;
    expect(row).toMatchObject({ paymentId: p.S1.paymentId, seq: 1, status: "REVIEWED", reason: "Selisih Rp4.440 = biaya layanan; dibereskan saat pencairan", reasonAtReview: "NOMINAL_BERBEDA", batchIdAtReview: matchBefore.batchId, reviewedById: FIN().userId, has_time: true });
    expect(matchBefore.batchId).not.toBeNull();
    const belumRow = (await reviewsOf(p.U1.paymentId))[0]!;
    expect([belumRow.reasonAtReview, belumRow.batchIdAtReview]).toEqual(["BELUM_DICOCOKKAN", null]);

    const a = await audits("integration.settlement.review");
    expect(a).toHaveLength(2);
    expect(a[0]).toMatchObject({
      actorId: FIN().userId, actorRole: "FINANCE", entityType: "Payment", entityId: p.S1.paymentId, reason: "Selisih Rp4.440 = biaya layanan; dibereskan saat pencairan",
      summary: expect.stringContaining(`${FIN().name}`),
    });
    expect(a[0]!.summary).toContain("Nominal berbeda");
    expect(a[0]!.after).toMatchObject({ reviewId: res.review.id, seq: 1, status: "REVIEWED", reasonAtReview: "NOMINAL_BERBEDA", paymentId: p.S1.paymentId, midtransOrderId: "RV-S1", matchStatus: "SELISIH", reviewedById: FIN().userId });
    expect(a[0]!.before).toMatchObject({ reviewed: false, reviewSeq: null });
    expect(a[1]).toMatchObject({ actorId: ADMIN().userId, actorRole: "ADMIN", entityId: p.U1.paymentId });
    expect(a[1]!.after).toMatchObject({ matchStatus: "BELUM_DICOCOKKAN", reasonAtReview: "BELUM_DICOCOKKAN", batchIdAtReview: null });

    const rec = reconcile();
    expect(rec.code, rec.text).toBe(0);
  }, 120_000);
});

describe("izin: Finance Manager dan Administrator boleh; Staf tidak; pengguna sistem integrasi tidak", () => {
  it("Staf FORBIDDEN lebih dulu (bahkan untuk id yang tidak ada); pengguna sistem integrasi (berperan Finance Manager) ditolak dan tidak menulis apa pun", async () => {
    const s = await pay("PR-1");
    await importCsv(ADMIN(), csv(wrong("PR-1")));
    for (const staff of [w.fx.staff, w.fx.staff2]) {
      expect(await err(rv(staff, s, "NOMINAL_BERBEDA"))).toMatchObject({ code: "FORBIDDEN", status: 403 });
      expect(await err(reviewSettlementMatch(staff, randomUUID(), { reason: "Tidak berizin", reasonAtReview: "NOMINAL_BERBEDA" }))).toMatchObject({ code: "FORBIDDEN" });
    }
    const sys = await prisma.user.findUniqueOrThrow({ where: { id: w.creds.systemUserId! } });
    expect([sys.role, sys.isSystem]).toEqual(["FINANCE", true]); // jebakan: lolos izin peran, hanya isSystem yang menahannya
    const sysActor: Actor = { userId: sys.id, email: sys.email, name: sys.name, role: sys.role, ip: "127.0.0.1", userAgent: "vitest" };
    expect(await err(rv(sysActor, s, "NOMINAL_BERBEDA"))).toMatchObject({ code: "FORBIDDEN", status: 403 });
    expect(await err(reviewSettlementMatch(sysActor, randomUUID(), { reason: "Pengguna sistem", reasonAtReview: "NOMINAL_BERBEDA" }))).toMatchObject({ code: "FORBIDDEN" });
    expect(await prisma.integrationSettlementReview.count()).toBe(0);
    expect(await prisma.auditLog.count({ where: { action: "integration.settlement.review" } })).toBe(0);
    expect((await rv(ADMIN(), s, "NOMINAL_BERBEDA")).created).toBe(true);
    expect((await rv(FIN(), s, "NOMINAL_BERBEDA", "Finance Manager menambah catatan")).created).toBe(true);
  });

  it("route manusia: 201 pertama, 200 identik; Staf 403; asal beda (CSRF) 403; tipe konten salah 400; JSON rusak 400; galat bentuk 422; COCOK/keadaan berubah 409; tanpa endpoint ubah/hapus", async () => {
    const s = await pay("RT-1");
    const c = await pay("RT-C");
    await importCsv(ADMIN(), csv(wrong("RT-1"), ok("RT-C")));
    const same = { "sec-fetch-site": "same-origin", "content-type": "application/json" };
    const post = (id: string, body: unknown, headers: Record<string, string> = same) => REVIEW_ROUTE_MODULE.POST(
      new Request(`http://app.test/api/integration/settlement/matches/${id}/review`, { method: "POST", headers, body: typeof body === "string" ? body : JSON.stringify(body) }), { params: Promise.resolve({ paymentId: id }) });
    const json = async (res: Response) => (await res.json()) as { data?: { created: boolean; review: { seq: number; reasonAtReview: string; current: boolean } }; error?: { code: string; message: string; reason?: string; fieldErrors?: Record<string, string> } };

    session.user = FIN();
    const first = await post(s.paymentId, { reason: "Sudah dicek di dashboard", reasonAtReview: "NOMINAL_BERBEDA" });
    expect(first.status).toBe(201);
    expect((await json(first)).data).toMatchObject({ created: true, review: { seq: 1, reasonAtReview: "NOMINAL_BERBEDA", current: true } });
    const repeat = await post(s.paymentId, { reason: "Sudah dicek di dashboard", reasonAtReview: "NOMINAL_BERBEDA" });
    expect(repeat.status).toBe(200);
    expect((await json(repeat)).data).toMatchObject({ created: false, review: { seq: 1 } });
    expect(await prisma.integrationSettlementReview.count()).toBe(1);

    session.user = ADMIN();
    expect((await post(s.paymentId, { reason: "Catatan tambahan Administrator", reasonAtReview: "NOMINAL_BERBEDA" })).status).toBe(201);
    const short = await post(s.paymentId, { reason: "abc", reasonAtReview: "NOMINAL_BERBEDA" });
    expect(short.status).toBe(422);
    expect((await json(short)).error).toMatchObject({ code: "VALIDATION", fieldErrors: { reason: expect.any(String) } });
    const matched = await post(c.paymentId, { reason: "Seharusnya ditolak", reasonAtReview: "NOMINAL_BERBEDA" });
    expect(matched.status).toBe(409);
    expect((await json(matched)).error).toMatchObject({ code: "CONFLICT", reason: "SETTLEMENT_ALREADY_MATCHED" });
    const moved = await post(s.paymentId, { reason: "Keadaan sudah lain", reasonAtReview: "REFUND_CHARGEBACK" });
    expect(moved.status).toBe(409);
    expect((await json(moved)).error).toMatchObject({ reason: "SETTLEMENT_STATE_CHANGED" });
    expect((await post(s.paymentId, { reason: "Asal berbeda", reasonAtReview: "NOMINAL_BERBEDA" }, { origin: "http://jahat.example", host: "app.test", "content-type": "application/json" })).status).toBe(403);
    expect((await post(s.paymentId, "x", { "sec-fetch-site": "same-origin", "content-type": "text/plain" })).status).toBe(400);
    expect((await post(s.paymentId, "{rusak")).status).toBe(400);
    session.user = w.fx.staff;
    expect((await post(s.paymentId, { reason: "Staf tidak berizin", reasonAtReview: "NOMINAL_BERBEDA" })).status).toBe(403);
    expect(await prisma.integrationSettlementReview.count()).toBe(2);
    // catatan append-only: modul route hanya mengekspor POST (tidak ada PUT/PATCH/DELETE/GET)
    expect(Object.keys(REVIEW_ROUTE_MODULE).filter((k) => /^(GET|PUT|PATCH|DELETE|HEAD)$/.test(k))).toEqual([]);
  });
});

// ───────────────────────────── SQL langsung: pagar basis data ─────────────────────────────

describe("pagar basis data (SQL langsung, melewati layanan)", () => {
  /** SELISIH (SQ-S), BELUM (SQ-B), COCOK (SQ-C), pembayaran manual non-web. */
  async function world() {
    const S = await pay("SQ-S"), B = await pay("SQ-B"), C = await pay("SQ-C");
    await importCsv(ADMIN(), csv(wrong("SQ-S"), ok("SQ-C")));
    const manual = await recordPayment(w.fx.finance, { cashAccountId: w.fx.bankAcctId, invoiceId: C.invoiceId, paymentDate: D(1), amount: 100_000, method: "Transfer" });
    const m = await matchOf("SQ-S");
    return { S, B, C, manualId: manual.id, batchId: m.batchId! };
  }
  const ins = (o: { paymentId: string; seq?: number; reason?: string; key: string; batch: string | null; by?: string }) => prisma.$executeRaw`
    INSERT INTO integration_settlement_reviews ("id", "paymentId", "seq", "reason", "reasonAtReview", "batchIdAtReview", "reviewedById")
    VALUES (${randomUUID()}::uuid, ${o.paymentId}::uuid, ${o.seq ?? 1}, ${o.reason ?? "Alasan sah dari SQL"}, ${o.key}, ${o.batch}::uuid, ${o.by ?? w.fx.finance.userId}::uuid)`;
  const disableCheckTrigger = async <T>(fn: () => Promise<T>) => {
    await prisma.$executeRawUnsafe(`ALTER TABLE integration_settlement_reviews DISABLE TRIGGER integration_settlement_reviews_check`);
    try { return await fn(); } finally { await prisma.$executeRawUnsafe(`ALTER TABLE integration_settlement_reviews ENABLE TRIGGER integration_settlement_reviews_check`); }
  };

  it("INSERT sah diterima; UPDATE dan DELETE ditolak trigger append-only (tidak ada jalan mengubah/menghapus catatan)", async () => {
    const t = await world();
    expect(await ins({ paymentId: t.S.paymentId, key: "NOMINAL_BERBEDA", batch: t.batchId })).toBe(1);
    expect(await ins({ paymentId: t.B.paymentId, key: "BELUM_DICOCOKKAN", batch: null })).toBe(1);
    expect(await rej(prisma.$executeRawUnsafe(`UPDATE integration_settlement_reviews SET reason = 'Diubah diam-diam' WHERE "paymentId" = '${t.S.paymentId}'`))).toMatch(/append-only/);
    expect(await rej(prisma.$executeRawUnsafe(`UPDATE integration_settlement_reviews SET "reviewedById" = '${w.fx.admin.userId}' WHERE "paymentId" = '${t.S.paymentId}'`))).toMatch(/append-only/);
    expect(await rej(prisma.$executeRawUnsafe(`DELETE FROM integration_settlement_reviews WHERE "paymentId" = '${t.S.paymentId}'`))).toMatch(/append-only/);
    expect(await rej(prisma.$executeRawUnsafe(`DELETE FROM integration_settlement_reviews`))).toMatch(/append-only/);
    // lewat Prisma pun sama
    expect(await rej(prisma.integrationSettlementReview.updateMany({ data: { reason: "Diubah lewat Prisma" } }))).toMatch(/append-only/);
    expect(await rej(prisma.integrationSettlementReview.deleteMany({}))).toMatch(/append-only/);
    expect((await reviewsOf(t.S.paymentId)).map((r) => r.reason)).toEqual(["Alasan sah dari SQL"]);
  });

  it("CHECK alasan: kurang dari 5 karakter (setelah spasi ujung dibuang) dan lebih dari 400 ditolak; tepat 5 dan tepat 400 diterima", async () => {
    const t = await world();
    const base = { paymentId: t.S.paymentId, key: "NOMINAL_BERBEDA", batch: t.batchId };
    expect(await rej(ins({ ...base, reason: "abcd" }))).toMatch(/integration_settlement_reviews_reason_min5/);
    expect(await rej(ins({ ...base, reason: "  abc  " }))).toMatch(/integration_settlement_reviews_reason_min5/);
    expect(await rej(ins({ ...base, reason: "" }))).toMatch(/integration_settlement_reviews_reason_min5/);
    expect(await rej(ins({ ...base, reason: "x".repeat(401) }))).toMatch(/integration_settlement_reviews_reason_max/);
    expect(await ins({ ...base, seq: 1, reason: "lima!" })).toBe(1);
    expect(await ins({ ...base, seq: 2, reason: "y".repeat(400) })).toBe(1);
    expect((await reviewsOf(t.S.paymentId)).map((r) => r.seq)).toEqual([1, 2]);
  });

  it("pagar saat dimasukkan: COCOK, keadaan yang sudah berubah, berkas penetap yang salah, pembayaran non-web, seq tidak berurutan/ganda, dan pengguna sistem — semuanya ditolak dengan pesan jelas", async () => {
    const t = await world();
    expect(await rej(ins({ paymentId: t.C.paymentId, key: "NOMINAL_BERBEDA", batch: t.batchId }))).toMatch(/sudah COCOK/);
    expect(await rej(ins({ paymentId: t.C.paymentId, key: "BELUM_DICOCOKKAN", batch: null }))).toMatch(/sudah COCOK/);
    expect(await rej(ins({ paymentId: t.S.paymentId, key: "REFUND_CHARGEBACK", batch: t.batchId }))).toMatch(/sudah berubah \(kini NOMINAL_BERBEDA\)/); // alasan lain
    expect(await rej(ins({ paymentId: t.S.paymentId, key: "BELUM_DICOCOKKAN", batch: null }))).toMatch(/sudah berubah/);
    expect(await rej(ins({ paymentId: t.B.paymentId, key: "NOMINAL_BERBEDA", batch: t.batchId }))).toMatch(/sudah berubah \(kini BELUM_DICOCOKKAN\)/);
    const other = await prisma.integrationSettlementBatch.findFirstOrThrow({ where: { NOT: { id: t.batchId } } }).catch(() => null);
    expect(other).toBeNull(); // hanya satu berkas: uji berkas salah memakai berkas kedua di bawah
    await importCsv(ADMIN(), csv(wrong("SQ-B")), "kedua.csv"); // SQ-B kini SELISIH lewat berkas kedua
    const second = (await matchOf("SQ-B")).batchId!;
    expect(second).not.toBe(t.batchId);
    expect(await rej(ins({ paymentId: t.B.paymentId, key: "NOMINAL_BERBEDA", batch: t.batchId }))).toMatch(/sudah berubah/); // berkas penetap bukan berkas ini
    expect(await ins({ paymentId: t.B.paymentId, key: "NOMINAL_BERBEDA", batch: second })).toBe(1);
    expect(await rej(ins({ paymentId: t.manualId, key: "BELUM_DICOCOKKAN", batch: null }))).toMatch(/hanya untuk pembayaran web/);
    expect(await rej(ins({ paymentId: randomUUID(), key: "BELUM_DICOCOKKAN", batch: null }))).toMatch(/hanya untuk pembayaran web/);
    expect(await rej(ins({ paymentId: t.S.paymentId, seq: 2, key: "NOMINAL_BERBEDA", batch: t.batchId }))).toMatch(/berurutan.*seq berikutnya.*= 1/); // melompat
    expect(await ins({ paymentId: t.S.paymentId, seq: 1, key: "NOMINAL_BERBEDA", batch: t.batchId })).toBe(1);
    expect(await rej(ins({ paymentId: t.S.paymentId, seq: 1, key: "NOMINAL_BERBEDA", batch: t.batchId }))).toMatch(/berurutan.*= 2/); // ganda
    expect(await rej(ins({ paymentId: t.S.paymentId, seq: 0, key: "NOMINAL_BERBEDA", batch: t.batchId }))).toMatch(/berurutan/);
    expect(await ins({ paymentId: t.S.paymentId, seq: 2, key: "NOMINAL_BERBEDA", batch: t.batchId })).toBe(1);
    expect(await rej(ins({ paymentId: t.S.paymentId, seq: 3, key: "NOMINAL_BERBEDA", batch: t.batchId, by: w.creds.systemUserId! }))).toMatch(/keputusan manusia/);
  });

  it("CHECK bentuk (dengan pagar penyisipan dimatikan sementara agar CHECK-nya sendiri teruji): keadaan tak dikenal, seq < 1, BELUM dengan berkas, SELISIH tanpa berkas", async () => {
    const t = await world();
    await disableCheckTrigger(async () => {
      expect(await rej(ins({ paymentId: t.S.paymentId, key: "COCOK", batch: t.batchId }))).toMatch(/integration_settlement_reviews_state_known/);
      expect(await rej(ins({ paymentId: t.S.paymentId, key: "NGAWUR", batch: null }))).toMatch(/integration_settlement_reviews_state_known/);
      expect(await rej(ins({ paymentId: t.S.paymentId, seq: 0, key: "NOMINAL_BERBEDA", batch: t.batchId }))).toMatch(/integration_settlement_reviews_seq_positive/);
      expect(await rej(ins({ paymentId: t.S.paymentId, key: "BELUM_DICOCOKKAN", batch: t.batchId }))).toMatch(/integration_settlement_reviews_state_shape/);
      expect(await rej(ins({ paymentId: t.S.paymentId, key: "NOMINAL_BERBEDA", batch: null }))).toMatch(/integration_settlement_reviews_state_shape/);
      expect(await ins({ paymentId: t.S.paymentId, key: "NOMINAL_BERBEDA", batch: t.batchId })).toBe(1); // bentuk sah tetap lolos
    });
    // pagar kembali menyala
    expect(await rej(ins({ paymentId: t.S.paymentId, seq: 2, key: "REFUND_CHARGEBACK", batch: t.batchId }))).toMatch(/sudah berubah/);
  });

  it("kunci asing RESTRICT (pembayaran, berkas, pengguna); pelaku yang tidak ada ditolak; katalog keadaan di CHECK = katalog TypeScript (tidak ada alasan yang tertinggal)", async () => {
    const t = await world();
    const fks = await prisma.$queryRaw<{ name: string; del: string; ref: string }[]>`
      SELECT conname AS name, confdeltype::text AS del, confrelid::regclass::text AS ref FROM pg_constraint WHERE conrelid = 'integration_settlement_reviews'::regclass AND contype = 'f' ORDER BY conname`;
    expect(fks).toEqual([
      { name: "integration_settlement_reviews_batchIdAtReview_fkey", del: "r", ref: "integration_settlement_batches" },
      { name: "integration_settlement_reviews_paymentId_fkey", del: "r", ref: "payments" },
      { name: "integration_settlement_reviews_reviewedById_fkey", del: "r", ref: "users" },
    ]);
    expect(await rej(ins({ paymentId: t.S.paymentId, key: "NOMINAL_BERBEDA", batch: t.batchId, by: randomUUID() }))).toMatch(/foreign key/i);
    await ins({ paymentId: t.S.paymentId, key: "NOMINAL_BERBEDA", batch: t.batchId });
    expect(await rej(prisma.$executeRawUnsafe(`DELETE FROM users WHERE id = '${w.fx.finance.userId}'`))).toMatch(/foreign key|violates|restrict/i); // dirujuk catatan ini (dan tabel lain)
    const def = (await prisma.$queryRaw<{ d: string }[]>`SELECT pg_get_constraintdef(oid) AS d FROM pg_constraint WHERE conname = 'integration_settlement_reviews_state_known'`)[0]!.d;
    expect([...def.matchAll(/'([A-Z_]+)'/g)].map((m) => m[1]!).sort()).toEqual([...SETTLEMENT_REVIEW_KEYS].sort());
  });

  it("hanya tabel baru yang diberi pagar: trigger catatan tinjauan hanya ada di integration_settlement_reviews (tidak ada trigger baru di tabel lama)", async () => {
    const rows = await prisma.$queryRaw<{ tbl: string; name: string }[]>`
      SELECT tgrelid::regclass::text AS tbl, tgname AS name FROM pg_trigger WHERE NOT tgisinternal AND (tgname LIKE 'integration_settlement_reviews%') ORDER BY tgname`;
    expect(rows).toEqual([
      { tbl: "integration_settlement_reviews", name: "integration_settlement_reviews_append_only" },
      { tbl: "integration_settlement_reviews", name: "integration_settlement_reviews_check" },
    ]);
  });
});

// ───────────────────────────── Ringkasan harian, butir tutup buku (R7-E3), pemeriksaan pembayaran ─────────────────────────────

describe("ringkasan harian, hitungan bersama untuk tutup buku, dan pemeriksaan pembayaran", () => {
  const THU = new Date("2026-11-12T03:00:00Z"); // Kamis 12 Nov 2026 10:00 WIB
  const FRI = new Date("2026-11-13T03:00:00Z");
  const MON = new Date("2026-11-16T03:00:00Z");
  const KEY = { p256dh: "BNcRdreALRFXTkOOUHK1EtK2wtaz5Ry4YfYCA_0QTpQtUbVlUls0VJXg7A8u-Ts1XbjhazAkj7I99e8QcYP7DkM", auth: "tBHItJI5svbpez7KI4CCXg" };
  const device = (userId: string) => prisma.pushSubscription.create({ data: { userId, endpoint: `https://fcm.googleapis.com/fcm/send/${randomUUID()}`, ...KEY, label: "Chrome di Windows" } });
  const digests = () => prisma.notificationOutbox.findMany({ where: { category: "integration.settlement" }, orderBy: [{ createdAt: "asc" }, { userId: "asc" }] });

  it("ringkasan harian hanya menghitung yang belum ditinjau: Kamis 2 terlambat + 1 selisih; sesudah A dan F ditinjau, Jumat 1 terlambat; sesudah C ditinjau, hari kerja berikutnya tidak mengirim apa pun", async () => {
    const A = await pay("DG-A", "2026-11-08T05:00:00Z"), C = await pay("DG-C", "2026-11-01T05:00:00Z"), F = await pay("DG-F", "2026-11-05T05:00:00Z");
    await importCsv(ADMIN(), csv(wrong("DG-F")));
    for (const u of [ADMIN(), FIN()]) await device(u.userId);
    expect(await enqueueSettlementDigest(THU)).toBe(2);
    expect((await digests())[0]!.body).toBe("2 pembayaran web belum dicocokkan lebih dari 2 hari; 1 selisih settlement belum ditinjau. Impor laporan settlement terbaru dan tinjau daftarnya.");
    await rv(ADMIN(), A, "BELUM_DICOCOKKAN"); await rv(FIN(), F, "NOMINAL_BERBEDA");
    expect(await countSettlementAttention(prisma, FRI)).toEqual({ staleUnmatched: 1, mismatch: 0, staleDays: 2 });
    expect(await enqueueSettlementDigest(FRI)).toBe(2);
    const fri = (await digests()).filter((x) => x.dedupeKey === "settlement-digest:2026-11-13");
    expect(fri[0]!.body).toBe("1 pembayaran web belum dicocokkan lebih dari 2 hari. Impor laporan settlement terbaru dan tinjau daftarnya.");
    expect(fri[0]!.url).toBe("/integration-settlement?tab=BELUM_DICOCOKKAN&stale=1");
    await rv(FIN(), C, "BELUM_DICOCOKKAN");
    expect(await countSettlementAttention(prisma, MON)).toEqual({ staleUnmatched: 0, mismatch: 0, staleDays: 2 });
    expect(await enqueueSettlementDigest(MON)).toBe(0);
    expect(await digests()).toHaveLength(4); // hanya Kamis dan Jumat (dua penerima)
  });

  it("hitungan bersama untuk butir tutup buku (R7-E3): SELISIH atau belum dicocokkan > 2 hari, belum ditinjau, bertanggal bayar ≤ akhir bulan MENURUT WIB; waktu bayar tak diketahui tetap dihitung (gagal-aman)", async () => {
    const NOW = new Date("2027-02-20T05:00:00Z");
    const J1 = await pay("TB-J1", "2027-01-15T12:00:00+07:00"); // SELISIH, Jan
    const J2 = await pay("TB-J2", "2027-01-31T23:30:00+07:00"); // BELUM, 31 Jan 23:30 WIB → Januari
    await pay("TB-J3", "2027-02-01T00:10:00+07:00");           // BELUM, 31 Jan 17:10 UTC tetapi 1 Feb WIB → Februari
    await pay("TB-J4", "2027-02-05T12:00:00+07:00");           // SELISIH, Feb
    const J5 = await pay("TB-J5", "2027-01-20T12:00:00+07:00"); // SELISIH, Jan, sudah ditinjau
    await pay("TB-J6", null);                                   // SELISIH, waktu bayar tak diketahui
    await importCsv(ADMIN(), csv(wrong("TB-J1"), wrong("TB-J4"), wrong("TB-J5"), wrong("TB-J6")));
    await rv(FIN(), J5, "NOMINAL_BERBEDA");
    expect(await countSettlementAttention(prisma, NOW)).toEqual({ staleUnmatched: 2, mismatch: 3, staleDays: 2 }); // tanpa batas tanggal: J2, J3 | J1, J4, J6 (J5 ditinjau)
    expect(await countSettlementAttention(prisma, NOW, { paidThrough: "2027-01-31" })).toEqual({ staleUnmatched: 1, mismatch: 2, staleDays: 2 }); // J2 | J1, J6
    const rows = await loadSettlementAttention(prisma, NOW, { paidThrough: "2027-01-31" });
    expect(rows.filter((r) => r.needsAttention).map((r) => r.paymentId).sort()).toEqual([J1.paymentId, J2.paymentId, (await matchOf("TB-J6")).paymentId].sort());
    expect(rows.find((r) => r.paymentId === J5.paymentId)).toMatchObject({ reviewed: true, needsAttention: false, status: "SELISIH" });
    expect(await countSettlementAttention(prisma, NOW, { paidThrough: "2027-02-28" })).toEqual({ staleUnmatched: 2, mismatch: 3, staleDays: 2 });
    expect(await countSettlementAttention(prisma, NOW, { paidThrough: "2026-12-31" })).toEqual({ staleUnmatched: 0, mismatch: 1, staleDays: 2 }); // hanya yang tanpa waktu bayar
  });

  it("pemeriksaan pembayaran (payment-checks) menampilkan catatan tinjauan TANPA mengubah angka: bendera, 'perlu perhatian', ringkasan, dan bukti rekening sama seperti sebelum ditinjau", async () => {
    const s = await pay("PC-1");
    await pay("PC-2");
    await importCsv(ADMIN(), csv(wrong("PC-1")));
    const before = await listPaymentChecks(FIN(), {});
    const itemOf = (r: typeof before, id: string) => r.items.find((i) => i.paymentId === id)!;
    expect(itemOf(before, s.paymentId).settlement).toMatchObject({ status: "SELISIH", review: null, reviews: [] });
    await rv(FIN(), s, "NOMINAL_BERBEDA", "Selisih biaya layanan Rp4.440 sudah dibereskan");
    const after = await listPaymentChecks(FIN(), {});
    const it1 = itemOf(after, s.paymentId);
    expect(it1.settlement!.review).toMatchObject({ reason: "Selisih biaya layanan Rp4.440 sudah dibereskan", reviewedByName: FIN().name, current: true });
    expect(it1.settlement!.reviews).toHaveLength(1);
    expect(it1.notes.some((n) => n.includes("Catatan tinjauan settlement") && n.includes("Selisih biaya layanan Rp4.440 sudah dibereskan"))).toBe(true);
    const strip = (r: typeof before) => ({ summary: r.summary, items: r.items.map((i) => ({ id: i.paymentId, flags: i.flags, open: i.open, needsAttention: i.needsAttention, accountProof: i.accountProof, st: i.settlement?.status })) });
    expect(strip(after)).toEqual(strip(before)); // angka dan bendera identik: selisih tetap dicatat dan dilihat
    expect(it1.needsAttention).toBe(true);
    expect(after.summary.settlement).toEqual({ pending: 1, mismatch: 1, matched: 0 });
  });
});
