import { describe, expect, it } from "vitest";
import type { SettlementCsvRow } from "@/lib/integration/settlement-csv";
import {
  SETTLEMENT_REASON_DETAIL_MAX, decidePayment, decidePaymentWithHistory, evidenceCore, isSameSelisihState, judgeRow,
  type EvidenceRow, type ExpectedPayment, type PaymentDecision, type StoredSelisihState,
} from "@/lib/integration/settlement-match";

/**
 * R7-F3 (audit tahap 2, T2-3): "keadaan SELISIH yang sama" = apa yang ditinjau Finance tidak berubah. Definisi (fungsi murni, tanpa DB): KODE ALASAN sama, NOMINAL LAPORAN (baris dasar) sama, dan ISI baris
 * dasar sama (status/ID transaksi/fraud/nominal pada rincian alasan). BUKAN bagian definisi: letak baris di berkas ("Baris N"), nama berkas asal baris dasar, tanggal baris, penjelasan LENGKET, dan
 * jumlah baris bermasalah LAIN ("(+k baris bermasalah lain)"). Yang disimpan di baris pencocokan: kode alasan, rincian (dipotong 500 karakter), nominal laporan — itulah yang dibandingkan.
 *
 * HITUNG TANGAN (bruto yang di-charge Rp1.004.440; laporan Rp1.006.940 = selisih Rp2.500; Rp6.004.440 = selisih Rp5.000.000):
 *   rincian "Baris 2: Nominal di laporan Rp1.006.940, nominal yang dicharge menurut web Rp1.004.440, selisih Rp2.500"  → inti = bagian setelah "Baris 2: "
 */
const EXP: ExpectedPayment = { midtransOrderId: "ORD-1", midtransTransactionId: "trx-1", expectedAmount: 1_004_440, programAmount: 1_000_000 };
let n = 1;
const row = (over: Partial<SettlementCsvRow> = {}): SettlementCsvRow => ({
  rowNo: n++, orderId: "ORD-1", transactionId: "trx-1", grossAmount: 1_004_440, statusText: "settlement", paymentType: "bank_transfer", fraudStatusText: null, settlementDate: "2027-01-10", statusColumn: true,
  dateRole: "SETTLEMENT", ...over,
});
/** Bentuk yang dibaca dari baris pencocokan: persis yang ditulis impor (rincian dipotong 500 karakter, nominal laporan = nominal baris dasar). */
const stored = (d: PaymentDecision): StoredSelisihState => ({ reasonCode: d.reason, reasonDetail: (d.detail ?? "").slice(0, SETTLEMENT_REASON_DETAIL_MAX), reportAmount: d.basis.grossAmount });
const one = (over: Partial<SettlementCsvRow>) => decidePayment(EXP, [row(over)]);
const ev = (over: Partial<SettlementCsvRow>, fileName: string | null): EvidenceRow => ({ row: row(over), fileName });

describe("evidenceCore: inti bukti pada rincian alasan (tanpa letak baris, berkas, tanggal, penjelasan lengket, jumlah baris lain)", () => {
  const CORE = "Nominal di laporan Rp1.006.940, nominal yang dicharge menurut web Rp1.004.440, selisih Rp2.500";
  it("bentuk-bentuk rincian yang ditulis mesin → inti yang sama", () => {
    expect(evidenceCore(`Baris 2: ${CORE}`)).toBe(CORE);
    expect(evidenceCore(`Baris 12345: ${CORE}`)).toBe(CORE);
    expect(evidenceCore(`Baris 2: ${CORE} (+3 baris bermasalah lain)`)).toBe(CORE);
    expect(evidenceCore(`Baris 4, tanggal 2027-01-15: ${CORE}`)).toBe(CORE);
    expect(evidenceCore(`Baris 4 (berkas laporan-15jan.csv), tanggal 2027-01-15: ${CORE} (+1 baris bermasalah lain) — LENGKET: belum ada baris bertanggal setelah 2027-01-15 yang menyatakan lain`)).toBe(CORE);
    expect(evidenceCore(`Baris 4, tanggal 2027-01-15: ${CORE} — LENGKET: ada 2 baris bertanggal setelah 2027-01-15 tetapi tidak semuanya sah`)).toBe(CORE);
  });
  it("nama berkas boleh memuat titik dua, kurung, koma, dan teks mirip tanggal", () => {
    expect(evidenceCore(`Baris 4 (berkas a: b) c, tanggal 2020-01-01: d.csv), tanggal 2027-01-15: ${CORE}`)).toBe(CORE);
    expect(evidenceCore(`Baris 4 (berkas laporan (1).csv), tanggal 2027-01-15: ${CORE}`)).toBe(CORE);
  });
  it("rincian tanpa awalan dikenal tidak diubah; null/kosong → teks kosong; isi yang berbeda tetap berbeda", () => {
    expect(evidenceCore(CORE)).toBe(CORE);
    expect(evidenceCore(null)).toBe("");
    expect(evidenceCore("")).toBe("");
    expect(evidenceCore(`Baris 2: ${CORE}`)).not.toBe(evidenceCore("Baris 2: Nominal di laporan Rp6.004.440, nominal yang dicharge menurut web Rp1.004.440, selisih Rp5.000.000"));
  });
  it("inti yang dihitung dari rincian TULISAN MESIN = rincian penilaian baris dasar (judgeRow) pada semua alasan, tanpa riwayat maupun dengan riwayat lengket", () => {
    const cases: [string, Partial<SettlementCsvRow>][] = [
      ["NOMINAL_BERBEDA", { grossAmount: 1_006_940 }], ["STATUS_BUKAN_SETTLEMENT", { statusText: "deny" }], ["STATUS_TIDAK_DIKENAL", { statusText: "lorem ipsum" }],
      ["TRANSAKSI_BERBEDA", { transactionId: "trx-lain" }], ["REFUND_CHARGEBACK", { statusText: "refund" }], ["FRAUD_BUKAN_ACCEPT", { statusText: "capture", fraudStatusText: "challenge" }],
    ];
    for (const [reason, over] of cases) {
      const fresh = row({ ...over, rowNo: 7 });
      const d = decidePayment(EXP, [fresh]);
      expect(d.reason, reason).toBe(reason);
      expect(evidenceCore(d.detail), reason).toBe(judgeRow(EXP, fresh).detail);
      // dengan riwayat (hanya alasan LENGKET yang menghasilkan keputusan dari riwayat: tampil dengan "(berkas …)", tanggal, dan penjelasan lengket)
      if (reason === "REFUND_CHARGEBACK" || reason === "FRAUD_BUKAN_ACCEPT") {
        const hist = row({ ...over, rowNo: 3, settlementDate: "2027-01-12" });
        const dh = decidePaymentWithHistory(EXP, [row({ statusText: "settlement", settlementDate: "2027-01-05" })], [{ row: hist, fileName: "lama.csv" }]);
        expect(dh.reason, reason).toBe(reason);
        expect(dh.detail, reason).toContain("(berkas lama.csv)");
        expect(evidenceCore(dh.detail), reason).toBe(judgeRow(EXP, hist).detail);
      }
    }
  });
});

describe("isSameSelisihState: nominal laporan berubah ⇒ tidak sama; bukti yang sama (letak/berkas/tanggal/penjelasan berbeda) ⇒ sama", () => {
  it("contoh audit: selisih Rp2.500 → Rp5.000.000 pada alasan yang sama TIDAK sama; Rp2.500 lagi di baris 9 berkas lain bertanggal lain SAMA", () => {
    const old = stored(one({ grossAmount: 1_006_940, rowNo: 2 }));
    expect(old).toMatchObject({ reasonCode: "NOMINAL_BERBEDA", reportAmount: 1_006_940 });
    expect(isSameSelisihState(old, one({ grossAmount: 6_004_440, rowNo: 2 }))).toBe(false);
    expect(isSameSelisihState(old, one({ grossAmount: 1_006_940, rowNo: 9, settlementDate: "2027-01-20" }))).toBe(true);
    expect(isSameSelisihState(old, one({ grossAmount: 1_006_940, rowNo: 2 }))).toBe(true);
  });

  it("nominal laporan dibandingkan TERPISAH dari teks: nominal berbeda dengan teks yang (diandaikan) sama tetap tidak sama; teks berbeda dengan nominal yang sama pun tidak sama", () => {
    const d = one({ grossAmount: 1_006_940 });
    expect(isSameSelisihState({ ...stored(d), reportAmount: 6_004_440 }, d)).toBe(false);
    expect(isSameSelisihState({ ...stored(d), reportAmount: null }, d)).toBe(false);
    expect(isSameSelisihState({ ...stored(d), reasonDetail: "Baris 2: Nominal di laporan Rp1.006.940, nominal yang dicharge menurut web Rp1.004.440, selisih Rp2.499" }, d)).toBe(false);
    expect(isSameSelisihState({ ...stored(d), reasonDetail: null }, d)).toBe(false);
    expect(isSameSelisihState(stored(d), d)).toBe(true);
  });

  it("kode alasan berbeda ⇒ tidak sama (walau nominal sama); keputusan COCOK ⇒ tidak pernah 'keadaan selisih yang sama'", () => {
    const refund = one({ statusText: "refund" }); // nominal laporan 1.004.440
    const pending = one({ statusText: "pending" }); // nominal laporan 1.004.440
    expect(refund.basis.grossAmount).toBe(pending.basis.grossAmount);
    expect(isSameSelisihState(stored(refund), pending)).toBe(false);
    const cocok = decidePayment(EXP, [row()]);
    expect(cocok.status).toBe("COCOK");
    expect(isSameSelisihState({ reasonCode: null, reasonDetail: null, reportAmount: 1_004_440 }, cocok)).toBe(false);
    expect(isSameSelisihState(stored(refund), cocok)).toBe(false);
    // kolom kode alasan dibandingkan SENDIRI (bukan hanya lewat teks rincian): kode tersimpan lain dengan rincian dan nominal yang sama ⇒ tidak sama
    expect(isSameSelisihState({ ...stored(refund), reasonCode: "NOMINAL_BERBEDA" }, refund)).toBe(false);
    expect(isSameSelisihState(stored(refund), refund)).toBe(true);
  });

  it("isi baris dasar pada alasan dan nominal yang sama: teks status, ID transaksi, status fraud — berbeda ⇒ tidak sama; sama ⇒ sama", () => {
    const pending = stored(one({ statusText: "pending" }));
    expect(isSameSelisihState(pending, one({ statusText: "deny" }))).toBe(false);
    expect(isSameSelisihState(pending, one({ statusText: "pending", rowNo: 40 }))).toBe(true);
    const trx = stored(one({ transactionId: "trx-lain-1" }));
    expect(isSameSelisihState(trx, one({ transactionId: "trx-lain-2" }))).toBe(false);
    expect(isSameSelisihState(trx, one({ transactionId: "trx-lain-1", rowNo: 3 }))).toBe(true);
    const fraud = (f: string) => one({ statusText: "capture", fraudStatusText: f });
    expect(isSameSelisihState(stored(fraud("challenge")), fraud("deny"))).toBe(false);
    expect(isSameSelisihState(stored(fraud("challenge")), fraud("challenge"))).toBe(true);
  });

  it("alasan LENGKET: rincian pertama ditulis dari berkas BARU (tanpa nama berkas, tanpa penjelasan), impor ulang laporan lama menghasilkan rincian dari RIWAYAT (dengan nama berkas dan penjelasan) — tetap SAMA", () => {
    // impor 1 (berkas 15jan.csv): riwayat = settlement 10 Jan; berkas baru = refund 15 Jan
    const first = decidePaymentWithHistory(EXP, [row({ statusText: "refund", settlementDate: "2027-01-15", rowNo: 2 })], [ev({ statusText: "settlement", settlementDate: "2027-01-10", rowNo: 2 }, "10jan.csv")]);
    expect(first.detail).toMatch(/^Baris 2, tanggal 2027-01-15: .* — LENGKET: /);
    expect(first.detail).not.toContain("(berkas");
    // impor 2 (laporan lama 1–10 Jan diunduh ulang): riwayat memuat refund 15 Jan dari 15jan.csv
    const again = decidePaymentWithHistory(EXP, [row({ statusText: "settlement", settlementDate: "2027-01-10", rowNo: 5 })], [
      ev({ statusText: "settlement", settlementDate: "2027-01-10", rowNo: 2 }, "10jan.csv"), ev({ statusText: "refund", settlementDate: "2027-01-15", rowNo: 2 }, "15jan.csv"),
    ]);
    expect(again.detail).toContain("(berkas 15jan.csv)");
    expect(again.detail).not.toBe(first.detail);
    expect(isSameSelisihState(stored(first), again)).toBe(true);
  });

  it("penjelasan lengket tidak ikut: rincian pertama (tanpa riwayat sama sekali ⇒ tanpa penjelasan) vs impor berikutnya (riwayat ada ⇒ penjelasan muncul, lebih panjang karena baris berperan tanggal lain) — SAMA", () => {
    const solo = decidePaymentWithHistory(EXP, [row({ statusText: "refund", settlementDate: "2027-01-15", rowNo: 2 })], []);
    expect(solo.detail).not.toContain("LENGKET");
    const later = decidePaymentWithHistory(EXP, [row({ statusText: "settlement", settlementDate: "2027-01-10" })], [
      ev({ statusText: "refund", settlementDate: "2027-01-15", rowNo: 2 }, "r.csv"), ev({ statusText: "settlement", settlementDate: "2027-01-16", dateRole: "TRANSACTION" }, "t.csv"),
    ]);
    expect(later.status).toBe("SELISIH");
    expect(later.detail).toContain(" — LENGKET: ");
    expect(later.detail).toContain("tanggal transaksi");
    expect(isSameSelisihState(stored(solo), later)).toBe(true);
    expect(isSameSelisihState(stored(later), solo)).toBe(true);
  });

  it("LENGKET: bukti lengket yang BERBEDA (fraud challenge → deny; refund Rp1.004.440 → refund Rp500.000) ⇒ tidak sama", () => {
    const ch = decidePaymentWithHistory(EXP, [row({ statusText: "capture", fraudStatusText: "challenge", settlementDate: "2027-01-10" })], []);
    const dn = decidePaymentWithHistory(EXP, [row({ statusText: "capture", fraudStatusText: "deny", settlementDate: "2027-01-12" })], [ev({ statusText: "capture", fraudStatusText: "challenge", settlementDate: "2027-01-10" }, "f1.csv")]);
    expect([ch.reason, dn.reason]).toEqual(["FRAUD_BUKAN_ACCEPT", "FRAUD_BUKAN_ACCEPT"]);
    expect(isSameSelisihState(stored(ch), dn)).toBe(false);
    const r1 = decidePaymentWithHistory(EXP, [row({ statusText: "refund", settlementDate: "2027-01-15" })], []);
    const r2 = decidePaymentWithHistory(EXP, [row({ statusText: "refund", grossAmount: 500_000, settlementDate: "2027-01-20" })], [ev({ statusText: "refund", settlementDate: "2027-01-15" }, "r1.csv")]);
    expect([r1.basis.grossAmount, r2.basis.grossAmount]).toEqual([1_004_440, 500_000]);
    expect(isSameSelisihState(stored(r1), r2)).toBe(false);
  });

  it("jumlah baris bermasalah LAIN tidak ikut definisi (batas yang disengaja): baris dasar dan nominal sama, baris kedua yang bermasalah ditambahkan ⇒ tetap sama", () => {
    const single = decidePayment(EXP, [row({ grossAmount: 1_006_940, rowNo: 2 })]);
    const two = decidePayment(EXP, [row({ grossAmount: 1_006_940, rowNo: 2 }), row({ grossAmount: 6_004_440, rowNo: 3 })]);
    expect(two.detail).toContain("(+1 baris bermasalah lain)");
    expect(two.basis.rowNo).toBe(2);
    expect(isSameSelisihState(stored(single), two)).toBe(true);
    expect(isSameSelisihState(stored(two), single)).toBe(true);
  });

  it("rincian dipotong 500 karakter saat disimpan: nama berkas terpanjang (200) + fraud status 60 karakter + penjelasan lengket panjang ⇒ inti selalu muat dalam 500 karakter pertama, jadi tetap SAMA terhadap rincian penuh; isi yang berbeda tetap terdeteksi", () => {
    const longName = `${"x".repeat(196)}.csv`; // 200 karakter (batas nama berkas)
    const fraud60 = (c: string) => c.repeat(60);
    const hist = (fraud: string, rowNo: number): EvidenceRow[] => [
      ev({ statusText: "settlement", settlementDate: "2027-01-05", rowNo: 2 }, longName),
      ev({ statusText: "capture", fraudStatusText: fraud, settlementDate: "2027-01-15", rowNo }, longName),
      ev({ statusText: "settlement", settlementDate: "2027-01-16", dateRole: "TRANSACTION", rowNo: 4 }, longName), // peran tanggal lain: memperpanjang penjelasan lengket
    ];
    const fresh = () => [row({ statusText: "settlement", settlementDate: "2027-01-05", rowNo: 8 })];
    const a = decidePaymentWithHistory(EXP, fresh(), hist(fraud60("y"), 99999));
    expect(a.reason).toBe("FRAUD_BUKAN_ACCEPT");
    expect((a.detail ?? "").length).toBeGreaterThan(SETTLEMENT_REASON_DETAIL_MAX); // memang terpotong saat disimpan
    expect(stored(a).reasonDetail!.length).toBe(SETTLEMENT_REASON_DETAIL_MAX);
    expect(stored(a).reasonDetail).toContain("y".repeat(60)); // inti utuh di dalam bagian yang tersimpan
    const b = decidePaymentWithHistory(EXP, fresh(), hist(fraud60("y"), 5)); // letak baris lain (jumlah digit berbeda menggeser titik potong)
    expect(isSameSelisihState(stored(a), b)).toBe(true);
    expect(isSameSelisihState(stored(b), a)).toBe(true);
    const c = decidePaymentWithHistory(EXP, fresh(), hist(fraud60("z"), 99999));
    expect(isSameSelisihState(stored(a), c)).toBe(false);
  });
});
