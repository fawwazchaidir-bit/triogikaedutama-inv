import { describe, expect, it } from "vitest";
import type { SettlementCsvRow } from "@/lib/integration/settlement-csv";
import {
  SETTLEMENT_REASONS, SETTLEMENT_REASON_ORDER, STICKY_REASONS, decidePayment, decidePaymentWithHistory, duplicateKey, isSettlementReason, isStickyReason, judgeRow, type EvidenceRow, type ExpectedPayment,
} from "@/lib/integration/settlement-match";

/** R7-C2 (#113): aturan keputusan pencocokan (murni). Nominal TIDAK ditoleransi; status tidak dikenal TIDAK dianggap bukti. */
const EXP: ExpectedPayment = { midtransOrderId: "ORD-1", midtransTransactionId: "trx-1", expectedAmount: 1_004_440, programAmount: 1_000_000 };
let n = 1;
const row = (over: Partial<SettlementCsvRow> = {}): SettlementCsvRow => ({
  rowNo: n++, orderId: "ORD-1", transactionId: "trx-1", grossAmount: 1_004_440, statusText: "settlement", paymentType: "bank_transfer", fraudStatusText: null, settlementDate: "2027-02-02", statusColumn: false,
  // R7-F1: bawaan = kolom tanggal settlement (semua tes E1 di bawah memakai SATU peran, persis seperti sebelum peran ada); tes peran memakai TXN/UNK di bawah.
  dateRole: "SETTLEMENT", ...over,
});

describe("judgeRow", () => {
  it("settlement + nominal sama + transaksi sama = sah", () => {
    expect(judgeRow(EXP, row())).toEqual({ ok: true, reason: null, detail: null });
  });

  it("id transaksi di baris boleh kosong (tidak ada kolomnya) tetapi bila ada harus sama", () => {
    expect(judgeRow(EXP, row({ transactionId: null })).ok).toBe(true);
    expect(judgeRow(EXP, row({ transactionId: "trx-LAIN" }))).toMatchObject({ ok: false, reason: "TRANSAKSI_BERBEDA" });
  });

  it("nominal beda Rp1 pun SELISIH (tanpa toleransi); detail memuat kedua nominal dan selisihnya", () => {
    const v = judgeRow(EXP, row({ grossAmount: 1_004_439 }));
    expect(v).toMatchObject({ ok: false, reason: "NOMINAL_BERBEDA" });
    expect(v.detail).toContain("Rp1.004.439");
    expect(v.detail).toContain("Rp1.004.440");
    expect(v.detail).toContain("Rp-1");
  });

  it("nominal laporan = nominal program TANPA biaya layanan → petunjuk khusus (laporan memakai nominal bersih?)", () => {
    expect(judgeRow(EXP, row({ grossAmount: 1_000_000 })).detail).toContain("TANPA biaya layanan");
    expect(judgeRow({ ...EXP, programAmount: null }, row({ grossAmount: 1_000_000 })).detail).not.toContain("TANPA biaya layanan");
  });

  it("status: refund/chargeback, expire/cancel/pending/deny, dan teks asing semuanya SELISIH dengan alasan berbeda", () => {
    expect(judgeRow(EXP, row({ statusText: "refund" }))).toMatchObject({ ok: false, reason: "REFUND_CHARGEBACK" });
    expect(judgeRow(EXP, row({ statusText: "Chargeback" }))).toMatchObject({ ok: false, reason: "REFUND_CHARGEBACK" });
    for (const s of ["expire", "cancel", "pending", "deny", "failure"]) expect(judgeRow(EXP, row({ statusText: s })), s).toMatchObject({ ok: false, reason: "STATUS_BUKAN_SETTLEMENT" });
    expect(judgeRow(EXP, row({ statusText: "lorem ipsum" }))).toMatchObject({ ok: false, reason: "STATUS_TIDAK_DIKENAL" });
  });

  it("berkas TANPA kolom status: status tidak ada tidak membatalkan bukti (laporan settlement hanya memuat yang diselesaikan)", () => {
    expect(judgeRow(EXP, row({ statusText: null })).ok).toBe(true);
    expect(judgeRow(EXP, row({ statusText: null, statusColumn: false })).ok).toBe(true);
  });

  it("R7-E5 (P7R-3): berkas PUNYA kolom status tetapi selnya kosong → SELISIH STATUS_TIDAK_DIKENAL (bukan bukti); sel terisi tidak terpengaruh", () => {
    const v = judgeRow(EXP, row({ statusText: null, statusColumn: true }));
    expect(v).toMatchObject({ ok: false, reason: "STATUS_TIDAK_DIKENAL" });
    expect(v.detail).toContain("Sel status kosong");
    expect(judgeRow(EXP, row({ statusText: "settlement", statusColumn: true })).ok).toBe(true);
    expect(judgeRow(EXP, row({ statusText: "capture", fraudStatusText: "accept", statusColumn: true })).ok).toBe(true);
    // urutan prioritas dalam satu baris tidak berubah: id transaksi berbeda didahulukan; nominal/fraud tidak menutupi sel kosong (status diperiksa sebelum nominal)
    expect(judgeRow(EXP, row({ statusText: null, statusColumn: true, transactionId: "x" })).reason).toBe("TRANSAKSI_BERBEDA");
    expect(judgeRow(EXP, row({ statusText: null, statusColumn: true, grossAmount: 1 })).reason).toBe("STATUS_TIDAK_DIKENAL");
  });

  it("capture hanya sah bila fraud accept (kolom fraud ada); capture tanpa kolom fraud sah; settlement dengan fraud lain tidak memengaruhi", () => {
    expect(judgeRow(EXP, row({ statusText: "capture", fraudStatusText: "accept" })).ok).toBe(true);
    expect(judgeRow(EXP, row({ statusText: "capture", fraudStatusText: null })).ok).toBe(true);
    expect(judgeRow(EXP, row({ statusText: "capture", fraudStatusText: "challenge" }))).toMatchObject({ ok: false, reason: "FRAUD_BUKAN_ACCEPT" });
    expect(judgeRow(EXP, row({ statusText: "capture", fraudStatusText: "deny" }))).toMatchObject({ ok: false, reason: "FRAUD_BUKAN_ACCEPT" });
    expect(judgeRow(EXP, row({ statusText: "settlement", fraudStatusText: "challenge" })).ok).toBe(true);
  });

  // R7-F5 (T2-5, #134a): tes lama milik PR #7 mengunci urutan LAMA "transaksi berbeda → status → fraud → nominal" (baris refund ber-ID transaksi lain = TRANSAKSI_BERBEDA, non-lengket) — itulah
  // cacat T2-5 (kabar refund dapat terhapus oleh impor ulang laporan lama). Urutan baru: refund/chargeback → fraud bukan accept → transaksi berbeda → status lain → nominal. Assertion lain pada tes ini
  // tidak berubah; assertion yang berubah diganti dengan yang SAMA KETATNYA untuk aturan baru (kedua sisi urutan dikunci: refund menang atas ID lain, ID lain menang atas status bukan-refund).
  it("prioritas pemeriksaan dalam satu baris: refund/chargeback → fraud bukan accept → transaksi berbeda → status lain → nominal (R7-F5)", () => {
    expect(judgeRow(EXP, row({ transactionId: "x", statusText: "refund", grossAmount: 1 })).reason).toBe("REFUND_CHARGEBACK"); // sebelum R7-F5: TRANSAKSI_BERBEDA
    expect(judgeRow(EXP, row({ transactionId: "x", statusText: "pending", grossAmount: 1 })).reason).toBe("TRANSAKSI_BERBEDA"); // bukan refund: ID lain tetap didahulukan atas status dan nominal
    expect(judgeRow(EXP, row({ statusText: "refund", grossAmount: 1 })).reason).toBe("REFUND_CHARGEBACK");
    expect(judgeRow(EXP, row({ statusText: "capture", fraudStatusText: "deny", grossAmount: 1 })).reason).toBe("FRAUD_BUKAN_ACCEPT");
    expect(judgeRow(EXP, row({ transactionId: "x", statusText: "capture", fraudStatusText: "deny", grossAmount: 1 })).reason).toBe("FRAUD_BUKAN_ACCEPT"); // R7-F5: fraud juga didahulukan atas ID lain
  });
});

describe("decidePayment", () => {
  it("semua baris sah → COCOK (dasar = baris pertama)", () => {
    const rows = [row({ rowNo: 10 }), row({ rowNo: 11 })];
    const d = decidePayment(EXP, rows);
    expect(d).toMatchObject({ status: "COCOK", reason: null, detail: null });
    expect(d.basis.rowNo).toBe(10);
  });

  it("satu baris bermasalah cukup untuk SELISIH; baris yang sah tidak menutupinya (settlement lalu refund)", () => {
    const d = decidePayment(EXP, [row({ rowNo: 3 }), row({ rowNo: 4, statusText: "refund", grossAmount: 1_004_440 })]);
    expect(d.status).toBe("SELISIH");
    expect(d.reason).toBe("REFUND_CHARGEBACK");
    expect(d.basis.rowNo).toBe(4);
    expect(d.detail).toContain("Baris 4");
  });

  it("beberapa alasan → alasan terberat menurut SETTLEMENT_REASON_ORDER; jumlah baris bermasalah lain disebut", () => {
    const d = decidePayment(EXP, [row({ rowNo: 1, grossAmount: 5 }), row({ rowNo: 2, statusText: "expire" }), row({ rowNo: 3, statusText: "refund" })]);
    expect(d.reason).toBe("REFUND_CHARGEBACK");
    expect(d.detail).toContain("+2 baris bermasalah lain");
    expect(decidePayment(EXP, [row({ grossAmount: 5 }), row({ statusText: "expire" })]).reason).toBe("NOMINAL_BERBEDA");
  });

  it("tanpa baris → galat pemrograman (keputusan tidak pernah dibuat dari ketiadaan bukti)", () => {
    expect(() => decidePayment(EXP, [])).toThrow();
  });

  it("R7-E5: satu baris bersel status kosong (berkas ber-kolom status) cukup untuk SELISIH STATUS_TIDAK_DIKENAL; baris sah di sampingnya tidak menutupinya; tanpa kolom status → COCOK", () => {
    const d = decidePayment(EXP, [row({ rowNo: 2, statusColumn: true }), row({ rowNo: 3, statusText: null, statusColumn: true })]);
    expect(d).toMatchObject({ status: "SELISIH", reason: "STATUS_TIDAK_DIKENAL" });
    expect(d.basis.rowNo).toBe(3);
    expect(d.detail).toContain("Baris 3");
    expect(decidePayment(EXP, [row({ statusText: null, statusColumn: false })]).status).toBe("COCOK");
  });
});

describe("katalog alasan & baris kembar", () => {
  it("setiap alasan punya label & petunjuk, urutan prioritas memuat semuanya sekali, dan cocok dengan CHECK basis data", () => {
    expect([...SETTLEMENT_REASON_ORDER].sort()).toEqual(Object.keys(SETTLEMENT_REASONS).sort());
    for (const r of SETTLEMENT_REASON_ORDER) { expect(SETTLEMENT_REASONS[r].label.length).toBeGreaterThan(5); expect(SETTLEMENT_REASONS[r].hint.length).toBeGreaterThan(20); expect(isSettlementReason(r)).toBe(true); }
    expect(isSettlementReason("NGAWUR")).toBe(false);
    expect(isSettlementReason(null)).toBe(false);
  });

  it("duplicateKey: isi sama = kembar walau tanggal/jenis pembayaran berbeda; nominal/status/transaksi berbeda = bukan kembar", () => {
    const a = row();
    expect(duplicateKey(a)).toBe(duplicateKey(row({ settlementDate: "2027-03-01", paymentType: "qris", rowNo: 99 })));
    expect(duplicateKey(a)).toBe(duplicateKey(row({ statusText: "SETTLEMENT" })));
    for (const o of [{ grossAmount: 1 }, { statusText: "refund" }, { transactionId: "t2" }, { orderId: "ORD-2" }, { fraudStatusText: "deny" }] as Partial<SettlementCsvRow>[]) expect(duplicateKey(a)).not.toBe(duplicateKey(row(o)));
  });
});

// ───────────────────────────── R7-E1: aturan LENGKET (P7R-1) ─────────────────────────────

/** Baris tersimpan dari impor sebelumnya (nama berkas = asal). */
const old = (file: string, over: Partial<SettlementCsvRow> = {}): EvidenceRow => ({ row: row(over), fileName: file });
const REFUND = { statusText: "refund" };
const CHALLENGE = { statusText: "capture", fraudStatusText: "challenge" };
const ACCEPT = { statusText: "capture", fraudStatusText: "accept" };

describe("decidePaymentWithHistory — alasan lengket (REFUND_CHARGEBACK, FRAUD_BUKAN_ACCEPT)", () => {
  it("katalog: tepat dua alasan lengket dan keduanya paling berat dalam urutan prioritas", () => {
    expect([...STICKY_REASONS]).toEqual(["REFUND_CHARGEBACK", "FRAUD_BUKAN_ACCEPT"]);
    expect(SETTLEMENT_REASON_ORDER.slice(0, 2)).toEqual([...STICKY_REASONS]);
    expect(STICKY_REASONS.every((r) => isStickyReason(r))).toBe(true);
    for (const r of SETTLEMENT_REASON_ORDER.slice(2)) expect(isStickyReason(r), r).toBe(false);
    expect(isStickyReason(null)).toBe(false);
  });

  it("settlement 10 Jan + refund 15 Jan tersimpan, lalu berkas 1–10 Jan diimpor ulang ⇒ tetap SELISIH REFUND_CHARGEBACK; dasar = baris refund dari berkas aslinya; alasan menyebut berkas & tanggal", () => {
    const d = decidePaymentWithHistory(EXP, [row({ settlementDate: "2027-01-10" })], [old("10jan.csv", { settlementDate: "2027-01-10" }), old("15jan.csv", { ...REFUND, settlementDate: "2027-01-15", rowNo: 7 })]);
    expect(d).toMatchObject({ status: "SELISIH", reason: "REFUND_CHARGEBACK", basisFile: "15jan.csv" });
    expect(d.basis).toMatchObject({ rowNo: 7, settlementDate: "2027-01-15" });
    expect(d.detail).toContain("Baris 7 (berkas 15jan.csv), tanggal 2027-01-15");
    expect(d.detail).toContain("LENGKET");
    expect(d.verdicts).toHaveLength(1); // penilaian per baris hanya untuk baris berkas baru
    expect(d.verdicts[0]!.verdict.ok).toBe(true);
  });

  it("urutan terbalik (refund tersimpan dulu, lalu berkas lama) ⇒ SELISIH; urutan impor tidak berpengaruh, hanya tanggal baris", () => {
    const a = decidePaymentWithHistory(EXP, [row({ settlementDate: "2027-01-10" })], [old("15jan.csv", { ...REFUND, settlementDate: "2027-01-15" })]);
    const b = decidePaymentWithHistory(EXP, [row({ ...REFUND, settlementDate: "2027-01-15" })], [old("10jan.csv", { settlementDate: "2027-01-10" })]);
    for (const d of [a, b]) expect(d).toMatchObject({ status: "SELISIH", reason: "REFUND_CHARGEBACK" });
    expect(a.basisFile).toBe("15jan.csv");
    expect(b.basisFile).toBeNull(); // refund ada di berkas yang sedang diimpor
  });

  it("baris yang LEBIH BARU dan sah menggantikan refund/fraud ⇒ COCOK (dasar = baris terbaru); tanggal SAMA tidak menggantikan", () => {
    const hist = [old("15jan.csv", { ...REFUND, settlementDate: "2027-01-15" })];
    const later = decidePaymentWithHistory(EXP, [row({ settlementDate: "2027-01-20" })], hist);
    expect(later).toMatchObject({ status: "COCOK", reason: null, detail: null, basisFile: null });
    expect(later.basis.settlementDate).toBe("2027-01-20");
    expect(decidePaymentWithHistory(EXP, [row({ settlementDate: "2027-01-15" })], hist)).toMatchObject({ status: "SELISIH", reason: "REFUND_CHARGEBACK" }); // tanggal sama
    expect(decidePaymentWithHistory(EXP, [row({ settlementDate: "2027-01-14" })], hist)).toMatchObject({ status: "SELISIH", reason: "REFUND_CHARGEBACK" }); // lebih lama
    // fraud: challenge 10 Jan → accept 12 Jan = COCOK; accept 10 Jan (hari sama) = tetap SELISIH FRAUD
    const fraud = [old("challenge.csv", { ...CHALLENGE, settlementDate: "2027-01-10" })];
    expect(decidePaymentWithHistory(EXP, [row({ ...ACCEPT, settlementDate: "2027-01-12" })], fraud)).toMatchObject({ status: "COCOK" });
    expect(decidePaymentWithHistory(EXP, [row({ ...ACCEPT, settlementDate: "2027-01-10" })], fraud)).toMatchObject({ status: "SELISIH", reason: "FRAUD_BUKAN_ACCEPT" });
    // challenge lama diunduh ulang SESUDAH accept yang lebih baru tersimpan: tidak menurunkan (accept 12 Jan lebih baru dari challenge 10 Jan)
    expect(decidePaymentWithHistory(EXP, [row({ ...CHALLENGE, settlementDate: "2027-01-10" })], [old("accept.csv", { ...ACCEPT, settlementDate: "2027-01-12" })])).toMatchObject({ status: "COCOK", basisFile: "accept.csv" });
  });

  it("SEMUA baris yang lebih baru harus sah: satu yang bermasalah (pending 22 Jan) atau bernominal beda mempertahankan alasan lengket; detail menyebut jumlahnya", () => {
    const hist = [old("15jan.csv", { ...REFUND, settlementDate: "2027-01-15" })];
    const mixed = decidePaymentWithHistory(EXP, [row({ settlementDate: "2027-01-20" }), row({ statusText: "pending", settlementDate: "2027-01-22" })], hist);
    expect(mixed).toMatchObject({ status: "SELISIH", reason: "REFUND_CHARGEBACK" });
    expect(mixed.detail).toContain("ada 2 baris bertanggal setelah 2027-01-15 tetapi tidak semuanya sah");
    expect(mixed.detail).toContain("(+1 baris bermasalah lain)");
    const wrongAmount = decidePaymentWithHistory(EXP, [row({ grossAmount: 1_000_000, settlementDate: "2027-01-20" })], hist);
    expect(wrongAmount).toMatchObject({ status: "SELISIH", reason: "REFUND_CHARGEBACK" });
  });

  it("tanggal KOSONG: baris lengket tanpa tanggal tidak dapat digantikan; baris tanpa tanggal tidak pernah dihitung lebih baru", () => {
    const undatedRefund = decidePaymentWithHistory(EXP, [row({ settlementDate: "2027-03-01" })], [old("tanpa-tanggal.csv", { ...REFUND, settlementDate: null })]);
    expect(undatedRefund).toMatchObject({ status: "SELISIH", reason: "REFUND_CHARGEBACK", basisFile: "tanpa-tanggal.csv" });
    expect(undatedRefund.detail).toContain("tanpa tanggal");
    // refund bertanggal + settlement tanpa tanggal: tidak menggantikan
    expect(decidePaymentWithHistory(EXP, [row({ settlementDate: null })], [old("15jan.csv", { ...REFUND, settlementDate: "2027-01-15" })])).toMatchObject({ status: "SELISIH", reason: "REFUND_CHARGEBACK" });
    // refund tanpa tanggal bersama refund bertanggal: tetap terkunci walau ada baris sah yang lebih baru dari yang bertanggal
    expect(decidePaymentWithHistory(EXP, [row({ settlementDate: "2027-02-01" })], [old("a.csv", { ...REFUND, settlementDate: "2027-01-15" }), old("b.csv", { ...REFUND, settlementDate: null })])).toMatchObject({ status: "SELISIH" });
  });

  it("baris kembar (isi + tanggal sama) di berbagai berkas dihitung sekali; isi sama dengan tanggal lebih akhir adalah bukti baru yang lebih baru", () => {
    const hist = [old("a.csv", { settlementDate: "2027-01-10" }), old("b.csv", { ...REFUND, settlementDate: "2027-01-15" })];
    const dup = decidePaymentWithHistory(EXP, [row({ settlementDate: "2027-01-10" }), row({ ...REFUND, settlementDate: "2027-01-15" })], hist);
    expect(dup.detail).not.toContain("+"); // tidak ada "baris bermasalah lain": refund kembar dihitung sekali
    expect(dup.basisFile).toBe("b.csv");
    // settlement dengan isi yang sama persis seperti baris 10 Jan tetapi bertanggal 20 Jan: bukan kembar → lebih baru dari refund → COCOK
    expect(decidePaymentWithHistory(EXP, [row({ settlementDate: "2027-01-20" })], hist)).toMatchObject({ status: "COCOK" });
  });

  it("refund dan fraud sekaligus: REFUND_CHARGEBACK yang tampil; accept yang melewati fraud tetapi lebih lama dari refund tidak membalik; yang melewati refund membalik", () => {
    const hist = [old("c.csv", { ...CHALLENGE, settlementDate: "2027-01-10" }), old("r.csv", { ...REFUND, settlementDate: "2027-01-20" })];
    expect(decidePaymentWithHistory(EXP, [row({ ...ACCEPT, settlementDate: "2027-01-12" })], hist)).toMatchObject({ status: "SELISIH", reason: "REFUND_CHARGEBACK", basisFile: "r.csv" });
    expect(decidePaymentWithHistory(EXP, [row({ ...ACCEPT, settlementDate: "2027-01-21" })], hist)).toMatchObject({ status: "COCOK" });
    // alasan yang tampil mengikuti prioritas (REFUND lebih berat), bukan tanggal: fraud 20 Jan lebih baru dari refund 10 Jan tetapi refund tetap tampil
    expect(decidePaymentWithHistory(EXP, [row({ ...REFUND, settlementDate: "2027-01-10" })], [old("c.csv", { ...CHALLENGE, settlementDate: "2027-01-20" })])).toMatchObject({ status: "SELISIH", reason: "REFUND_CHARGEBACK", basisFile: null });
  });

  it("TANPA baris lengket: perilaku lama — hanya baris berkas baru yang menentukan (berkas koreksi membalik); riwayat bermasalah biasa tidak ikut", () => {
    const hist = [old("salah.csv", { grossAmount: 1, settlementDate: "2027-02-02" }), old("pending.csv", { statusText: "pending", settlementDate: "2027-02-02" })];
    expect(decidePaymentWithHistory(EXP, [row()], hist)).toMatchObject({ status: "COCOK", basisFile: null });
    expect(decidePaymentWithHistory(EXP, [row({ grossAmount: 5 })], [old("ok.csv")])).toMatchObject({ status: "SELISIH", reason: "NOMINAL_BERBEDA", basisFile: null });
    // riwayat kosong + tanpa lengket = persis decidePayment
    const r1 = row({ rowNo: 3 }), r2 = row({ rowNo: 4, statusText: "expire" });
    expect(decidePaymentWithHistory(EXP, [r1, r2], [])).toEqual(decidePayment(EXP, [r1, r2]));
  });

  it("tanpa riwayat: aturan tanggal berlaku juga di dalam satu berkas (refund 10 Jan lalu settlement 15 Jan = COCOK; hari sama = SELISIH); tanpa ekor 'LENGKET' karena tidak ada riwayat", () => {
    const inFile = decidePaymentWithHistory(EXP, [row({ ...REFUND, settlementDate: "2027-01-10" }), row({ settlementDate: "2027-01-15" })], []);
    expect(inFile).toMatchObject({ status: "COCOK", basisFile: null });
    const same = decidePaymentWithHistory(EXP, [row({ settlementDate: "2027-01-10" }), row({ ...REFUND, settlementDate: "2027-01-10", rowNo: 99 })], []);
    expect(same).toMatchObject({ status: "SELISIH", reason: "REFUND_CHARGEBACK" });
    expect(same.detail).toContain("Baris 99");
    expect(same.detail).not.toContain("LENGKET");
  });

  // R7-F5 (T2-5, #134a): tes lama milik PR #7 (E1) mengunci "refund ber-ID transaksi lain = TRANSAKSI_BERBEDA, bukan lengket ⇒ riwayatnya tidak menahan COCOK" — aturan itulah yang diganti paket ini
  // (kabar refund selalu lengket walau ID transaksi baris berbeda). Assertion pertama dibalik menjadi SELISIH REFUND_CHARGEBACK dari berkas aslinya (sama ketatnya: status, alasan, dan berkas dasar);
  // assertion kedua (nominal refund sebagian) tidak berubah.
  it("refund dengan id transaksi lain TETAP REFUND_CHARGEBACK dan lengket (R7-F5); nominal refund sebagian tetap REFUND (status didahulukan atas nominal)", () => {
    expect(decidePaymentWithHistory(EXP, [row()], [old("x.csv", { ...REFUND, transactionId: "trx-lain" })])).toMatchObject({ status: "SELISIH", reason: "REFUND_CHARGEBACK", basisFile: "x.csv" }); // sebelum R7-F5: COCOK
    expect(decidePaymentWithHistory(EXP, [row()], [old("x.csv", { ...REFUND, grossAmount: 500_000, settlementDate: "2027-03-01" })])).toMatchObject({ status: "SELISIH", reason: "REFUND_CHARGEBACK" });
  });

  it("tanpa baris berkas baru → galat pemrograman (seperti decidePayment)", () => {
    expect(() => decidePaymentWithHistory(EXP, [], [old("a.csv", REFUND)])).toThrow();
  });

  it("R7-E5 + lengket: baris lebih baru bersel status kosong (berkas ber-kolom status) BUKAN bukti sehingga tidak menggantikan refund; tanpa kolom status ia menggantikan", () => {
    const hist = [old("15jan.csv", { ...REFUND, settlementDate: "2027-01-15" })];
    expect(decidePaymentWithHistory(EXP, [row({ statusText: null, statusColumn: true, settlementDate: "2027-01-20" })], hist)).toMatchObject({ status: "SELISIH", reason: "REFUND_CHARGEBACK" });
    expect(decidePaymentWithHistory(EXP, [row({ statusText: null, statusColumn: false, settlementDate: "2027-01-20" })], hist)).toMatchObject({ status: "COCOK" });
    // riwayat tersimpan dengan sel kosong (berkas ber-kolom status) juga bukan bukti: baris lama 12 Jan yang diimpor sesudahnya tidak membuat 20 Jan yang kosong menjadi pengganti
    const histEmpty = [...hist, old("20jan.csv", { statusText: null, statusColumn: true, settlementDate: "2027-01-20" })];
    expect(decidePaymentWithHistory(EXP, [row({ settlementDate: "2027-01-12" })], histEmpty)).toMatchObject({ status: "SELISIH", reason: "REFUND_CHARGEBACK" });
  });
});

// ───────────────────────────── R7-F1 (T2-1): peran kolom tanggal ─────────────────────────────

const TXN = { dateRole: "TRANSACTION" } as const;
const UNK = { dateRole: "UNKNOWN" } as const;

describe("R7-F1 (T2-1): baris hanya menggantikan baris lengket bila PERAN TANGGAL SAMA", () => {
  it("contoh audit: settlement 11 Jan (kolom settlement_time) + refund bertanggal TRANSAKSI 10 Jan (kolom transaction_time) ⇒ refund TETAP lengket, apa pun urutan impornya", () => {
    // urutan 1: refund sudah tersimpan, berkas settlement datang kemudian
    const a = decidePaymentWithHistory(EXP, [row({ settlementDate: "2027-01-11" })], [old("refund-transaksi.csv", { ...REFUND, ...TXN, settlementDate: "2027-01-10" })]);
    // urutan 2: settlement tersimpan, berkas refund datang kemudian
    const b = decidePaymentWithHistory(EXP, [row({ ...REFUND, ...TXN, settlementDate: "2027-01-10" })], [old("settlement.csv", { settlementDate: "2027-01-11" })]);
    for (const d of [a, b]) {
      expect(d).toMatchObject({ status: "SELISIH", reason: "REFUND_CHARGEBACK" });
      expect(d.detail).toContain("tanggal transaksi");
      expect(d.detail).toContain("tanggal settlement");
      expect(d.detail).toContain("tidak dapat dibandingkan");
    }
    expect(a.basisFile).toBe("refund-transaksi.csv");
    expect(b.basisFile).toBeNull();
    // arah sebaliknya: refund bertanggal SETTLEMENT 15 Jan, baris sah bertanggal TRANSAKSI 20 Jan — juga tidak menggantikan
    const c = decidePaymentWithHistory(EXP, [row({ ...TXN, settlementDate: "2027-01-20" })], [old("refund.csv", { ...REFUND, settlementDate: "2027-01-15" })]);
    expect(c).toMatchObject({ status: "SELISIH", reason: "REFUND_CHARGEBACK" });
    // fraud lengket: challenge (settlement) tidak digantikan accept bertanggal transaksi
    expect(decidePaymentWithHistory(EXP, [row({ ...ACCEPT, ...TXN, settlementDate: "2027-01-12" })], [old("c.csv", { ...CHALLENGE, settlementDate: "2027-01-10" })])).toMatchObject({ status: "SELISIH", reason: "FRAUD_BUKAN_ACCEPT" });
  });

  it("peran SAMA menggantikan seperti sebelumnya: settlement/settlement dan transaksi/transaksi (lebih akhir ⇒ COCOK; sama/lebih lama ⇒ tetap SELISIH)", () => {
    for (const role of [{ dateRole: "SETTLEMENT" }, TXN] as const) {
      const hist = [old("refund.csv", { ...REFUND, ...role, settlementDate: "2027-01-15" })];
      expect(decidePaymentWithHistory(EXP, [row({ ...role, settlementDate: "2027-01-20" })], hist), role.dateRole).toMatchObject({ status: "COCOK", reason: null });
      expect(decidePaymentWithHistory(EXP, [row({ ...role, settlementDate: "2027-01-15" })], hist), role.dateRole).toMatchObject({ status: "SELISIH", reason: "REFUND_CHARGEBACK" });
      expect(decidePaymentWithHistory(EXP, [row({ ...role, settlementDate: "2027-01-14" })], hist), role.dateRole).toMatchObject({ status: "SELISIH", reason: "REFUND_CHARGEBACK" });
    }
  });

  it("peran TAK DIKENAL tidak pernah menggantikan dan tidak pernah digantikan (juga oleh sesama peran tak dikenal); baris lengket berperan tak dikenal terkunci seperti baris tanpa tanggal", () => {
    // pengganti berperan tak dikenal
    expect(decidePaymentWithHistory(EXP, [row({ ...UNK, settlementDate: "2027-03-01" })], [old("refund.csv", { ...REFUND, settlementDate: "2027-01-15" })])).toMatchObject({ status: "SELISIH", reason: "REFUND_CHARGEBACK" });
    // lengket berperan tak dikenal (mis. batch lama tanpa peran) digantikan oleh peran yang dikenal: tidak
    for (const by of [{ dateRole: "SETTLEMENT" }, TXN, UNK] as const) {
      const d = decidePaymentWithHistory(EXP, [row({ ...by, settlementDate: "2027-03-01" })], [old("lama.csv", { ...REFUND, ...UNK, settlementDate: "2027-01-15" })]);
      expect(d, by.dateRole).toMatchObject({ status: "SELISIH", reason: "REFUND_CHARGEBACK", basisFile: "lama.csv" });
      expect(d.detail, by.dateRole).toContain("tidak dikenal");
    }
  });

  it("peran lengket CAMPUR (challenge bertanggal settlement + refund bertanggal transaksi): tidak ada baris yang peran tanggalnya sama dengan keduanya ⇒ tetap SELISIH, bahkan oleh baris yang jauh lebih baru", () => {
    const hist = [old("c.csv", { ...CHALLENGE, settlementDate: "2027-01-09" }), old("r.csv", { ...REFUND, ...TXN, settlementDate: "2027-01-10" })];
    for (const by of [{ dateRole: "SETTLEMENT" }, TXN] as const) {
      expect(decidePaymentWithHistory(EXP, [row({ ...ACCEPT, ...by, settlementDate: "2027-02-01" })], hist), by.dateRole).toMatchObject({ status: "SELISIH", reason: "REFUND_CHARGEBACK" });
    }
  });

  it("baris peran lain di antara bukti tidak menghalangi maupun membantu: refund transaksi 10 Jan + sah transaksi 12 Jan = COCOK walau ada baris settlement bermasalah 11 Jan; tanpa baris sah berperan sama tetap SELISIH walau ada banyak baris peran lain", () => {
    const hist = [old("r.csv", { ...REFUND, ...TXN, settlementDate: "2027-01-10" }), old("s.csv", { statusText: "pending", settlementDate: "2027-01-11" })];
    expect(decidePaymentWithHistory(EXP, [row({ ...TXN, settlementDate: "2027-01-12" })], hist)).toMatchObject({ status: "COCOK" });
    expect(decidePaymentWithHistory(EXP, [row({ settlementDate: "2027-01-12" })], hist)).toMatchObject({ status: "SELISIH", reason: "REFUND_CHARGEBACK" });
  });

  it("baris kembar dengan PERAN berbeda bukan kembar (isi dan tanggal sama): dua refund 10 Jan, satu per peran, tidak dilebur — hasilnya tidak bergantung pada urutan tiba", () => {
    const rs = { ...REFUND, settlementDate: "2027-01-10" };
    const okT = { ...TXN, settlementDate: "2027-01-12" };
    // refund peran settlement tiba lebih dulu atau lebih belakangan: bukti yang sama, hasil yang sama (campur ⇒ terkunci)
    const first = decidePaymentWithHistory(EXP, [row({ ...okT })], [old("a.csv", rs), old("b.csv", { ...rs, ...TXN })]);
    const second = decidePaymentWithHistory(EXP, [row({ ...okT })], [old("b.csv", { ...rs, ...TXN }), old("a.csv", rs)]);
    expect(first).toMatchObject({ status: "SELISIH", reason: "REFUND_CHARGEBACK" });
    expect(second).toMatchObject({ status: "SELISIH", reason: "REFUND_CHARGEBACK" });
    // kembar sungguhan (isi, tanggal, DAN peran sama) tetap dihitung sekali
    const dup = decidePaymentWithHistory(EXP, [row({ ...REFUND, settlementDate: "2027-01-10" })], [old("a.csv", rs)]);
    expect(dup.detail).not.toContain("+");
  });

  it("tanpa baris lengket peran tanggal tidak berpengaruh (berkas terakhir menentukan seperti semula)", () => {
    expect(decidePaymentWithHistory(EXP, [row({ ...TXN })], [old("x.csv", { grossAmount: 1, ...UNK })])).toMatchObject({ status: "COCOK" });
    expect(decidePaymentWithHistory(EXP, [row({ grossAmount: 5, ...UNK })], [old("x.csv", TXN)])).toMatchObject({ status: "SELISIH", reason: "NOMINAL_BERBEDA" });
  });
});

// ───────────────────────────── R7-F2 (T2-2): penggantian baris lengket tidak membuang keputusan atas berkas baru ─────────────────────────────

describe("R7-F2 (T2-2): bila baris lengket DIGANTIKAN, baris bermasalah lain di berkas baru tetap menentukan — hasil = keputusan berkas baru sendiri", () => {
  const refundHist = () => [old("refund-15jan.csv", { ...REFUND, settlementDate: "2027-01-15" })];
  const ok20 = (over: Partial<SettlementCsvRow> = {}) => row({ settlementDate: "2027-01-20", ...over });
  const pendingUndated = (over: Partial<SettlementCsvRow> = {}) => row({ statusText: "pending", settlementDate: null, ...over });

  it("contoh audit: riwayat refund 15 Jan + berkas baru (settlement 20 Jan sah + baris pending TANPA tanggal) ⇒ SELISIH STATUS_BUKAN_SETTLEMENT, persis hasil berkas yang sama tanpa riwayat refund", () => {
    const fresh = [ok20({ rowNo: 1 }), pendingUndated({ rowNo: 2 })];
    const without = decidePaymentWithHistory(EXP, fresh, []);
    expect(without).toMatchObject({ status: "SELISIH", reason: "STATUS_BUKAN_SETTLEMENT" });
    const withRefund = decidePaymentWithHistory(EXP, fresh, refundHist());
    expect(withRefund).toMatchObject({ status: "SELISIH", reason: "STATUS_BUKAN_SETTLEMENT", basisFile: null });
    expect(withRefund.basis.rowNo).toBe(2);
    expect(withRefund.detail).toContain("Baris 2");
    expect(withRefund).toEqual(without); // hasil = base (keputusan atas berkas baru sendiri), termasuk dasar, rincian, dan penilaian per baris
    expect(withRefund.verdicts.map((v) => v.verdict.ok)).toEqual([true, false]);
  });

  it("varian: NOMINAL_BERBEDA bertanggal 14 Jan di berkas baru bersama settlement 20 Jan sah ⇒ SELISIH NOMINAL_BERBEDA (baris 14 Jan lebih lama dari refund 15 Jan tetapi tetap bagian dari berkas baru)", () => {
    const fresh = [ok20({ rowNo: 1 }), row({ rowNo: 2, grossAmount: 1_000_000, settlementDate: "2027-01-14" })];
    const d = decidePaymentWithHistory(EXP, fresh, refundHist());
    expect(d).toMatchObject({ status: "SELISIH", reason: "NOMINAL_BERBEDA", basisFile: null });
    expect(d.basis.rowNo).toBe(2);
    expect(d.detail).toContain("Baris 2");
    expect(d).toEqual(decidePaymentWithHistory(EXP, fresh, []));
  });

  it("setiap alasan non-lengket pada baris berkas baru yang tidak ikut menentukan penggantian tetap SELISIH dengan alasannya sendiri (bukan REFUND_CHARGEBACK yang sudah digantikan)", () => {
    const cases: [string, Partial<SettlementCsvRow>, string][] = [
      ["status expire tanpa tanggal", { statusText: "expire", settlementDate: null }, "STATUS_BUKAN_SETTLEMENT"],
      ["status asing 14 Jan", { statusText: "sedang-diperiksa", settlementDate: "2027-01-14" }, "STATUS_TIDAK_DIKENAL"],
      ["sel status kosong pada berkas ber-kolom status, tanpa tanggal", { statusText: null, statusColumn: true, settlementDate: null }, "STATUS_TIDAK_DIKENAL"],
      ["ID transaksi lain 14 Jan", { transactionId: "trx-lain", settlementDate: "2027-01-14" }, "TRANSAKSI_BERBEDA"],
      ["nominal beda tanpa tanggal", { grossAmount: 5, settlementDate: null }, "NOMINAL_BERBEDA"],
      ["pending bertanggal TRANSAKSI 22 Jan (peran lain: tidak dibandingkan, tetapi bagian dari berkas)", { ...TXN, statusText: "pending", settlementDate: "2027-01-22" }, "STATUS_BUKAN_SETTLEMENT"],
      ["pending berperan tak dikenal 22 Jan", { ...UNK, statusText: "pending", settlementDate: "2027-01-22" }, "STATUS_BUKAN_SETTLEMENT"],
    ];
    for (const [label, over, reason] of cases) {
      const fresh = [ok20({ rowNo: 1 }), row({ rowNo: 2, ...over })];
      const d = decidePaymentWithHistory(EXP, fresh, refundHist());
      expect(d, label).toMatchObject({ status: "SELISIH", reason, basisFile: null });
      expect(d.basis.rowNo, label).toBe(2);
      expect(d, label).toEqual(decidePaymentWithHistory(EXP, fresh, []));
    }
  });

  it("varian semua sah ⇒ COCOK: settlement 20 Jan, capture-accept 21 Jan, baris lama 14 Jan sah, baris sah tanpa tanggal, dan baris sah berperan lain (dasar = baris terbaru berperan sama)", () => {
    const fresh = [ok20({ rowNo: 1 }), row({ rowNo: 2, ...ACCEPT, settlementDate: "2027-01-21" }), row({ rowNo: 3, settlementDate: "2027-01-14" }), row({ rowNo: 4, settlementDate: null }), row({ rowNo: 5, ...TXN, settlementDate: "2027-01-25" })];
    expect(decidePayment(EXP, fresh).status).toBe("COCOK"); // base COCOK
    const d = decidePaymentWithHistory(EXP, fresh, refundHist());
    expect(d).toMatchObject({ status: "COCOK", reason: null, detail: null, basisFile: null });
    expect(d.basis.rowNo).toBe(2);
    expect(d.basis.settlementDate).toBe("2027-01-21");
    expect(d.verdicts.every((v) => v.verdict.ok)).toBe(true);
  });

  it("fraud: challenge 10 Jan tersimpan + berkas baru (accept 12 Jan + pending tanpa tanggal) ⇒ SELISIH; hanya accept 12 Jan ⇒ COCOK", () => {
    const hist = [old("c.csv", { ...CHALLENGE, settlementDate: "2027-01-10" })];
    expect(decidePaymentWithHistory(EXP, [row({ ...ACCEPT, settlementDate: "2027-01-12" }), pendingUndated()], hist)).toMatchObject({ status: "SELISIH", reason: "STATUS_BUKAN_SETTLEMENT" });
    expect(decidePaymentWithHistory(EXP, [row({ ...ACCEPT, settlementDate: "2027-01-12" })], hist)).toMatchObject({ status: "COCOK" });
  });

  it("penggantinya datang dari RIWAYAT (settlement 20 Jan tersimpan) dan berkas baru hanya memuat baris bermasalah ⇒ SELISIH dengan alasan berkas baru; berkas baru yang hanya memuat baris lengket lama tetap COCOK", () => {
    const hist = [...refundHist(), old("20jan.csv", { settlementDate: "2027-01-20" })];
    expect(decidePaymentWithHistory(EXP, [pendingUndated()], hist)).toMatchObject({ status: "SELISIH", reason: "STATUS_BUKAN_SETTLEMENT", basisFile: null });
    expect(decidePaymentWithHistory(EXP, [row({ grossAmount: 5, settlementDate: "2027-01-14" })], hist)).toMatchObject({ status: "SELISIH", reason: "NOMINAL_BERBEDA", basisFile: null });
    // berkas baru = refund 15 Jan yang diunduh ulang (sudah digantikan settlement 20 Jan tersimpan): tidak ada baris bermasalah lain ⇒ COCOK (aturan E1 tidak berubah)
    expect(decidePaymentWithHistory(EXP, [row({ ...REFUND, settlementDate: "2027-01-15" })], hist)).toMatchObject({ status: "COCOK", basisFile: "20jan.csv" });
  });

  it("baris lengket yang digantikan DI DALAM berkas baru tidak dihitung sebagai 'baris bermasalah': refund 15 Jan + settlement 20 Jan ⇒ COCOK; ditambah pending tanpa tanggal ⇒ SELISIH STATUS_BUKAN_SETTLEMENT (bukan REFUND_CHARGEBACK) dan tanpa '+1 baris bermasalah lain'", () => {
    expect(decidePaymentWithHistory(EXP, [row({ ...REFUND, settlementDate: "2027-01-15" }), ok20()], [])).toMatchObject({ status: "COCOK" });
    const d = decidePaymentWithHistory(EXP, [row({ rowNo: 1, ...REFUND, settlementDate: "2027-01-15" }), ok20({ rowNo: 2 }), pendingUndated({ rowNo: 3 })], []);
    expect(d).toMatchObject({ status: "SELISIH", reason: "STATUS_BUKAN_SETTLEMENT", basisFile: null });
    expect(d.basis.rowNo).toBe(3);
    expect(d.detail).toContain("Baris 3");
    expect(d.detail).not.toContain("+");
    expect(d.detail).not.toContain("LENGKET");
    // penilaian per baris mencakup SEMUA baris berkas baru (dasar rincian impor), termasuk refund yang sudah tergantikan
    expect(d.verdicts.map((v) => [v.row.rowNo, v.verdict.ok])).toEqual([[1, false], [2, true], [3, false]]);
    // dua baris bermasalah non-lengket: alasan terberat menurut urutan prioritas; hanya baris non-lengket yang dihitung pada "+N"
    const two = decidePaymentWithHistory(EXP, [row({ rowNo: 1, ...REFUND, settlementDate: "2027-01-15" }), ok20({ rowNo: 2 }), pendingUndated({ rowNo: 3 }), row({ rowNo: 4, grossAmount: 5, settlementDate: "2027-01-14" })], refundHist());
    expect(two).toMatchObject({ status: "SELISIH", reason: "NOMINAL_BERBEDA" });
    expect(two.basis.rowNo).toBe(4);
    expect(two.detail).toContain("(+1 baris bermasalah lain)");
  });

  it("baris bermasalah LEBIH BARU dari baris lengket tetap mempertahankan alasan lengket (aturan E1, tidak berubah oleh F2): pending 22 Jan berperan sama ⇒ SELISIH REFUND_CHARGEBACK", () => {
    const d = decidePaymentWithHistory(EXP, [ok20({ rowNo: 1 }), row({ rowNo: 2, statusText: "pending", settlementDate: "2027-01-22" })], refundHist());
    expect(d).toMatchObject({ status: "SELISIH", reason: "REFUND_CHARGEBACK", basisFile: "refund-15jan.csv" });
  });

  it("EKSHAUSTIF: riwayat refund 15 Jan (peran settlement) × SEMUA himpunan bagian tak kosong dari 12 jenis baris berkas baru (4.095 himpunan; R7-F5 menambah refund dan fraud ber-ID transaksi lain) = aturan yang ditulis terpisah dari mesin", () => {
    type Kind = { key: string; make: (rowNo: number) => SettlementCsvRow; bad: "none" | "sticky" | "plain"; newerSame: boolean };
    const kinds: Kind[] = [
      { key: "S20", make: (rowNo) => row({ rowNo, settlementDate: "2027-01-20" }), bad: "none", newerSame: true },
      { key: "CAP21", make: (rowNo) => row({ rowNo, ...ACCEPT, settlementDate: "2027-01-21" }), bad: "none", newerSame: true },
      { key: "S14", make: (rowNo) => row({ rowNo, settlementDate: "2027-01-14" }), bad: "none", newerSame: false },
      { key: "SNODATE", make: (rowNo) => row({ rowNo, settlementDate: null }), bad: "none", newerSame: false },
      { key: "OKTXN22", make: (rowNo) => row({ rowNo, ...TXN, settlementDate: "2027-01-22" }), bad: "none", newerSame: false },
      { key: "PENDNODATE", make: (rowNo) => row({ rowNo, statusText: "pending", settlementDate: null }), bad: "plain", newerSame: false },
      { key: "NOM14", make: (rowNo) => row({ rowNo, grossAmount: 5, settlementDate: "2027-01-14" }), bad: "plain", newerSame: false },
      { key: "PENDTXN22", make: (rowNo) => row({ rowNo, ...TXN, statusText: "pending", settlementDate: "2027-01-22" }), bad: "plain", newerSame: false },
      { key: "NOM20", make: (rowNo) => row({ rowNo, grossAmount: 5, settlementDate: "2027-01-20" }), bad: "plain", newerSame: true },
      { key: "REF14", make: (rowNo) => row({ rowNo, ...REFUND, settlementDate: "2027-01-14" }), bad: "sticky", newerSame: false },
      // R7-F5 (T2-5): kabar refund dan fraud bukan accept bertanggal 14 Jan yang membawa ID transaksi LAIN tetap LENGKET (dulu TRANSAKSI_BERBEDA = "plain": ikut menentukan hasil berkas baru)
      { key: "REFID14", make: (rowNo) => row({ rowNo, ...REFUND, transactionId: "trx-lain", settlementDate: "2027-01-14" }), bad: "sticky", newerSame: false },
      { key: "CHID14", make: (rowNo) => row({ rowNo, ...CHALLENGE, transactionId: "trx-lain", settlementDate: "2027-01-14" }), bad: "sticky", newerSame: false },
    ];
    let cocok = 0, selisihHeld = 0, selisihOwn = 0;
    for (let mask = 1; mask < 1 << kinds.length; mask++) {
      const chosen = kinds.filter((_, i) => (mask >> i) & 1);
      const fresh = chosen.map((k, i) => k.make(i + 1));
      // aturan (tertulis terpisah): refund 15 Jan adalah baris lengket TERAKHIR (REF14 lebih lama); pengganti = baris berkas baru bertanggal setelah 15 Jan berperan settlement
      const newer = chosen.filter((k) => k.newerSame);
      const replaced = newer.length > 0 && newer.every((k) => k.bad === "none");
      const ownBad = chosen.filter((k) => k.bad === "plain");
      const got = decidePaymentWithHistory(EXP, fresh, refundHist());
      const label = chosen.map((k) => k.key).join("+");
      if (!replaced) {
        expect(got, label).toMatchObject({ status: "SELISIH", reason: "REFUND_CHARGEBACK", basisFile: "refund-15jan.csv" }); selisihHeld++;
      } else if (ownBad.length > 0) {
        expect(got.status, label).toBe("SELISIH");
        expect(got.reason, label).toBe(ownBad.some((k) => k.key === "NOM14") ? "NOMINAL_BERBEDA" : "STATUS_BUKAN_SETTLEMENT");
        expect(got.basisFile, label).toBeNull();
        expect(got.detail, label).not.toContain("LENGKET");
        selisihOwn++;
      } else {
        expect(got, label).toMatchObject({ status: "COCOK", reason: null, basisFile: null }); cocok++;
      }
    }
    // semua tiga cabang benar-benar terjangkau
    expect(cocok).toBeGreaterThan(20);
    expect(selisihOwn).toBeGreaterThan(100);
    expect(selisihHeld).toBeGreaterThan(300);
  });
});

// ───────────────────────────── R7-F5 (T2-5, #134): refund/chargeback didahulukan atas ID transaksi ─────────────────────────────

describe("R7-F5 (T2-5, #134): status refund/chargeback (dan fraud bukan accept) diperiksa SEBELUM ID transaksi", () => {
  const OTHER = "trx-LAIN";
  const REFUND_STATUSES = ["refund", "Refund", "refunded", "partial_refund", "partial refund", "chargeback", "Chargeback", "chargedback", "partial_chargeback", "pengembalian", "Pengembalian Dana"];

  it("judgeRow: setiap status refund/chargeback dengan ID transaksi LAIN = REFUND_CHARGEBACK (bukan TRANSAKSI_BERBEDA); rincian memuat status dan nominal baris", () => {
    for (const s of REFUND_STATUSES) {
      const v = judgeRow(EXP, row({ statusText: s, transactionId: OTHER }));
      expect(v, s).toMatchObject({ ok: false, reason: "REFUND_CHARGEBACK" });
      expect(v.detail, s).toContain(`Status di laporan "${s}"`);
      expect(v.detail, s).toContain("Rp1.004.440");
      expect(isStickyReason(v.reason), s).toBe(true);
    }
    // nominal refund sebagian + ID lain: status tetap didahulukan atas ID dan nominal
    expect(judgeRow(EXP, row({ statusText: "refund", transactionId: OTHER, grossAmount: 500_000 }))).toMatchObject({ ok: false, reason: "REFUND_CHARGEBACK" });
    // ID sama atau tanpa ID: alasannya tetap REFUND_CHARGEBACK (perilaku lama tidak berubah). R7-G2 (T3-2): tes lama milik PR #7 di sini mengunci "rincian identik dengan baris ber-ID lain (ID tidak ikut
    // rincian)" — itulah cacat T3-2 (refund transaksi Y dianggap keadaan sama dengan refund transaksi X yang sudah ditinjau). Assertion diganti dengan yang SAMA KETATNYA (rincian persis): rincian
    // lengket memuat ID transaksi baris bila ada, dan tidak memuat apa pun bila baris tanpa ID.
    const refundBase = 'Status di laporan "refund" (nominal Rp1.004.440)';
    for (const [trx, tag] of [["trx-1", ', ID transaksi "trx-1"'], [OTHER, `, ID transaksi "${OTHER}"`], [null, ""]] as const) {
      expect(judgeRow(EXP, row({ statusText: "refund", transactionId: trx })), String(trx)).toEqual({ ok: false, reason: "REFUND_CHARGEBACK", detail: `${refundBase}${tag}` });
    }
  });

  it("judgeRow: baris BUKAN refund dengan ID transaksi lain tetap TRANSAKSI_BERBEDA (non-lengket) — apa pun statusnya, nominalnya, dan kolom fraud-nya", () => {
    const others: [string, Partial<SettlementCsvRow>][] = [
      ["settlement", {}],
      ["settlement + nominal beda", { grossAmount: 5 }],
      ["capture accept", { ...ACCEPT }],
      ["capture tanpa kolom fraud", { statusText: "capture", fraudStatusText: null }],
      ["settlement dengan fraud challenge (fraud hanya berlaku untuk capture)", { statusText: "settlement", fraudStatusText: "challenge" }],
      ["pending", { statusText: "pending" }],
      ["expire", { statusText: "expire" }],
      ["deny", { statusText: "deny" }],
      ["status asing", { statusText: "lorem ipsum" }],
      ["sel status kosong pada berkas ber-kolom status", { statusText: null, statusColumn: true }],
      ["tanpa kolom status", { statusText: null, statusColumn: false }],
    ];
    for (const [label, over] of others) {
      const v = judgeRow(EXP, row({ transactionId: OTHER, ...over }));
      expect(v, label).toMatchObject({ ok: false, reason: "TRANSAKSI_BERBEDA" });
      expect(isStickyReason(v.reason), label).toBe(false);
      expect(v.detail, label).toContain(`"${OTHER}"`);
      expect(v.detail, label).toContain(`"${EXP.midtransTransactionId}"`);
    }
  });

  it("judgeRow: fraud bukan accept (capture + challenge/deny) dengan ID transaksi lain = FRAUD_BUKAN_ACCEPT (lengket); capture + accept dan settlement + fraud challenge dengan ID lain tetap TRANSAKSI_BERBEDA", () => {
    for (const f of ["challenge", "deny", "Challenge", "fraud"]) {
      expect(judgeRow(EXP, row({ statusText: "capture", fraudStatusText: f, transactionId: OTHER })), f).toMatchObject({ ok: false, reason: "FRAUD_BUKAN_ACCEPT" });
      expect(judgeRow(EXP, row({ statusText: "captured", fraudStatusText: f, transactionId: OTHER })), `captured ${f}`).toMatchObject({ ok: false, reason: "FRAUD_BUKAN_ACCEPT" });
    }
    expect(judgeRow(EXP, row({ ...ACCEPT, transactionId: OTHER }))).toMatchObject({ ok: false, reason: "TRANSAKSI_BERBEDA" });
    expect(judgeRow(EXP, row({ statusText: "settlement", fraudStatusText: "challenge", transactionId: OTHER }))).toMatchObject({ ok: false, reason: "TRANSAKSI_BERBEDA" });
    // refund tetap mengalahkan fraud pada baris yang sama (urutan prioritas alasan tidak berubah)
    expect(judgeRow(EXP, row({ statusText: "refund", fraudStatusText: "deny", transactionId: OTHER })).reason).toBe("REFUND_CHARGEBACK");
  });

  it("EKSHAUSTIF judgeRow: 576 kombinasi status × fraud × ID transaksi (sama/lain/tanpa) × nominal × kolom status = urutan yang ditulis terpisah: refund → fraud bukan accept → ID lain → status lain → sel kosong → nominal", () => {
    const statuses: (string | null)[] = ["settlement", "capture", "captured", "refund", "Chargeback", "partial_refund", "pending", "expire", "deny", "lorem ipsum", null, "   "];
    const frauds: (string | null)[] = [null, "accept", "challenge", "deny"];
    const trxs: (string | null)[] = ["trx-1", OTHER, null];
    const REFUNDISH = new Set(["refund", "chargeback", "partial_refund"]);
    const PENDINGISH = new Set(["pending", "expire", "deny"]);
    let n = 0; const seen = new Set<string>();
    for (const status of statuses) for (const fraud of frauds) for (const trx of trxs) for (const amountOk of [true, false]) for (const col of [true, false]) {
      const r = row({ statusText: status, fraudStatusText: fraud, transactionId: trx, grossAmount: amountOk ? 1_004_440 : 1, statusColumn: col });
      const st = status === null ? "" : status.trim().toLowerCase();
      const blank = st === "";
      const isCapture = st.startsWith("capture");
      let want: string | null;
      if (REFUNDISH.has(st)) want = "REFUND_CHARGEBACK";
      else if (isCapture && fraud !== null && fraud !== "accept") want = "FRAUD_BUKAN_ACCEPT";
      else if (trx !== null && trx !== "trx-1") want = "TRANSAKSI_BERBEDA";
      else if (PENDINGISH.has(st)) want = "STATUS_BUKAN_SETTLEMENT";
      else if (st === "lorem ipsum") want = "STATUS_TIDAK_DIKENAL";
      else if (blank && col) want = "STATUS_TIDAK_DIKENAL";
      else if (!amountOk) want = "NOMINAL_BERBEDA";
      else want = null;
      expect(judgeRow(EXP, r).reason, JSON.stringify({ status, fraud, trx, amountOk, col })).toBe(want);
      seen.add(String(want)); n++;
    }
    expect(n).toBe(12 * 4 * 3 * 2 * 2);
    expect([...seen].sort()).toEqual(["FRAUD_BUKAN_ACCEPT", "NOMINAL_BERBEDA", "REFUND_CHARGEBACK", "STATUS_BUKAN_SETTLEMENT", "STATUS_TIDAK_DIKENAL", "TRANSAKSI_BERBEDA", "null"]);
  });

  it("contoh audit T2-5: settlement 10 Jan lalu refund ber-ID lain 15 Jan ⇒ SELISIH REFUND_CHARGEBACK; impor ulang laporan lama (1–10 Jan) ⇒ TETAP SELISIH, pada kedua urutan impor", () => {
    const refundOther = { ...REFUND, transactionId: OTHER, settlementDate: "2027-01-15", rowNo: 7 };
    // urutan 1: laporan 10 Jan tersimpan, refund ber-ID lain datang kemudian
    const first = decidePaymentWithHistory(EXP, [row({ ...refundOther })], [old("10jan.csv", { settlementDate: "2027-01-10" })]);
    expect(first).toMatchObject({ status: "SELISIH", reason: "REFUND_CHARGEBACK", basisFile: null }); // sebelum R7-F5: SELISIH TRANSAKSI_BERBEDA (non-lengket)
    expect(first.detail).toContain("Baris 7");
    // impor ulang laporan lama (sidik berkas lain): refund sudah tersimpan ⇒ tetap SELISIH dari berkas aslinya, dengan penjelasan lengket
    const reimport = decidePaymentWithHistory(EXP, [row({ settlementDate: "2027-01-10" })], [old("10jan.csv", { settlementDate: "2027-01-10" }), old("15jan.csv", refundOther)]);
    expect(reimport).toMatchObject({ status: "SELISIH", reason: "REFUND_CHARGEBACK", basisFile: "15jan.csv" }); // sebelum R7-F5: COCOK (kabar refund terhapus)
    expect(reimport.basis).toMatchObject({ rowNo: 7, settlementDate: "2027-01-15", transactionId: OTHER });
    expect(reimport.detail).toContain("Baris 7 (berkas 15jan.csv), tanggal 2027-01-15");
    expect(reimport.detail).toContain("LENGKET");
    // urutan 2: refund ber-ID lain tersimpan lebih dulu, laporan lama datang belakangan
    expect(decidePaymentWithHistory(EXP, [row({ settlementDate: "2027-01-10" })], [old("15jan.csv", refundOther)])).toMatchObject({ status: "SELISIH", reason: "REFUND_CHARGEBACK", basisFile: "15jan.csv" });
    // laporan lama yang diimpor ulang BERKALI-KALI (beberapa berkas lama tersimpan) tidak membersihkannya
    const many = [old("15jan.csv", refundOther), old("lama-1.csv", { settlementDate: "2027-01-10" }), old("lama-2.csv", { settlementDate: "2027-01-12" }), old("lama-3.csv", { settlementDate: "2027-01-14" })];
    expect(decidePaymentWithHistory(EXP, [row({ settlementDate: "2027-01-05" })], many)).toMatchObject({ status: "SELISIH", reason: "REFUND_CHARGEBACK", basisFile: "15jan.csv" });
  });

  it("refund ber-ID lain mengikuti aturan lengket yang sama dengan refund ber-ID sama: hanya baris sah yang lebih baru (tanggal strict, peran sama) menggantikan; tanggal sama/lebih lama/tanpa tanggal tidak", () => {
    const hist = [old("15jan.csv", { ...REFUND, transactionId: OTHER, settlementDate: "2027-01-15" })];
    expect(decidePaymentWithHistory(EXP, [row({ settlementDate: "2027-01-20" })], hist)).toMatchObject({ status: "COCOK", basisFile: null });
    for (const d of ["2027-01-15", "2027-01-14", null]) expect(decidePaymentWithHistory(EXP, [row({ settlementDate: d })], hist), String(d)).toMatchObject({ status: "SELISIH", reason: "REFUND_CHARGEBACK" });
    // baris yang lebih baru tetapi BUKAN sah (ID lain, nominal beda, pending) tidak menggantikan
    for (const o of [{ transactionId: "trx-lain-2" }, { grossAmount: 5 }, { statusText: "pending" }] as Partial<SettlementCsvRow>[]) {
      expect(decidePaymentWithHistory(EXP, [row({ ...o, settlementDate: "2027-01-20" })], hist), JSON.stringify(o)).toMatchObject({ status: "SELISIH", reason: "REFUND_CHARGEBACK", basisFile: "15jan.csv" });
    }
    // refund ber-ID lain TANPA tanggal tidak dapat digantikan oleh apa pun
    expect(decidePaymentWithHistory(EXP, [row({ settlementDate: "2027-03-01" })], [old("tanpa.csv", { ...REFUND, transactionId: OTHER, settlementDate: null })])).toMatchObject({ status: "SELISIH", reason: "REFUND_CHARGEBACK" });
    // fraud bukan accept ber-ID lain: challenge 10 Jan ⇒ lengket; accept (ID benar) 12 Jan membalik; accept 10 Jan (hari sama) tidak
    const fraud = [old("challenge.csv", { ...CHALLENGE, transactionId: OTHER, settlementDate: "2027-01-10" })];
    expect(decidePaymentWithHistory(EXP, [row({ settlementDate: "2027-01-05" })], fraud)).toMatchObject({ status: "SELISIH", reason: "FRAUD_BUKAN_ACCEPT", basisFile: "challenge.csv" });
    expect(decidePaymentWithHistory(EXP, [row({ ...ACCEPT, settlementDate: "2027-01-12" })], fraud)).toMatchObject({ status: "COCOK" });
    expect(decidePaymentWithHistory(EXP, [row({ ...ACCEPT, settlementDate: "2027-01-10" })], fraud)).toMatchObject({ status: "SELISIH", reason: "FRAUD_BUKAN_ACCEPT" });
  });

  it("baris BUKAN refund ber-ID lain tetap non-lengket: riwayatnya tidak menahan COCOK dan berkas terakhir menentukan (perilaku lama, #134a)", () => {
    for (const o of [{}, ACCEPT, { statusText: "pending" }, { statusText: "lorem ipsum" }, { statusText: null, statusColumn: true }, { grossAmount: 5 }] as Partial<SettlementCsvRow>[]) {
      const hist = [old("lain.csv", { ...o, transactionId: OTHER, settlementDate: "2027-01-15" })];
      expect(decidePaymentWithHistory(EXP, [row({ settlementDate: "2027-01-10" })], hist), JSON.stringify(o)).toMatchObject({ status: "COCOK", basisFile: null });
      expect(decidePayment(EXP, [row({ ...o, transactionId: OTHER, settlementDate: "2027-01-15" })]), JSON.stringify(o)).toMatchObject({ status: "SELISIH", reason: "TRANSAKSI_BERBEDA" });
    }
  });

  it("F1 (peran tanggal): refund ber-ID lain bertanggal TRANSAKSI 10 Jan + settlement bertanggal SETTLEMENT 11 Jan ⇒ tetap SELISIH REFUND_CHARGEBACK pada kedua urutan; peran sama menggantikan", () => {
    const refundTxn = { ...REFUND, ...TXN, transactionId: OTHER, settlementDate: "2027-01-10" };
    expect(decidePaymentWithHistory(EXP, [row({ settlementDate: "2027-01-11" })], [old("txn.csv", refundTxn)])).toMatchObject({ status: "SELISIH", reason: "REFUND_CHARGEBACK", basisFile: "txn.csv" });
    expect(decidePaymentWithHistory(EXP, [row({ ...refundTxn })], [old("settle.csv", { settlementDate: "2027-01-11" })])).toMatchObject({ status: "SELISIH", reason: "REFUND_CHARGEBACK", basisFile: null });
    expect(decidePaymentWithHistory(EXP, [row({ ...TXN, settlementDate: "2027-01-11" })], [old("txn.csv", refundTxn)])).toMatchObject({ status: "COCOK" });
    // peran tak dikenal: tidak dapat digantikan oleh apa pun
    expect(decidePaymentWithHistory(EXP, [row({ ...UNK, settlementDate: "2027-02-01" })], [old("unk.csv", { ...refundTxn, ...UNK })])).toMatchObject({ status: "SELISIH", reason: "REFUND_CHARGEBACK" });
  });

  it("F2 (penggantian): refund ber-ID lain yang digantikan di dalam berkas yang sama tidak dihitung bermasalah; baris bermasalah lain tetap menentukan; riwayat ber-ID lain tidak mengubah hasil berkas baru", () => {
    const refundOther = (over: Partial<SettlementCsvRow> = {}) => row({ ...REFUND, transactionId: OTHER, settlementDate: "2027-01-15", ...over });
    // refund ber-ID lain 15 Jan + settlement 20 Jan dalam SATU berkas ⇒ COCOK (sama dengan refund ber-ID sama); sebelum R7-F5: SELISIH TRANSAKSI_BERBEDA
    expect(decidePaymentWithHistory(EXP, [refundOther({ rowNo: 1 }), row({ rowNo: 2, settlementDate: "2027-01-20" })], [])).toMatchObject({ status: "COCOK", basisFile: null });
    // + pending tanpa tanggal ⇒ SELISIH STATUS_BUKAN_SETTLEMENT atas baris pending saja, tanpa "(+1 baris bermasalah lain)" dan tanpa penjelasan lengket
    const withPending = decidePaymentWithHistory(EXP, [refundOther({ rowNo: 1 }), row({ rowNo: 2, settlementDate: "2027-01-20" }), row({ rowNo: 3, statusText: "pending", settlementDate: null })], []);
    expect(withPending).toMatchObject({ status: "SELISIH", reason: "STATUS_BUKAN_SETTLEMENT" });
    expect(withPending.basis.rowNo).toBe(3);
    expect(withPending.detail).not.toContain("+");
    expect(withPending.detail).not.toContain("LENGKET");
    expect(withPending.verdicts.map((v) => [v.row.rowNo, v.verdict.reason])).toEqual([[1, "REFUND_CHARGEBACK"], [2, null], [3, "STATUS_BUKAN_SETTLEMENT"]]);
    // riwayat refund ber-ID lain 15 Jan + berkas (settlement 20 Jan + pending tanpa tanggal) ⇒ persis hasil berkas yang sama tanpa riwayat
    const fresh = [row({ rowNo: 1, settlementDate: "2027-01-20" }), row({ rowNo: 2, statusText: "pending", settlementDate: null })];
    expect(decidePaymentWithHistory(EXP, fresh, [old("refund.csv", { ...REFUND, transactionId: OTHER, settlementDate: "2027-01-15" })])).toEqual(decidePaymentWithHistory(EXP, fresh, []));
  });

  it("alasan yang tampil: refund ber-ID lain mengalahkan baris bermasalah biasa dan ID-lain-non-refund pada urutan prioritas; jumlah baris bermasalah lain dihitung", () => {
    const d = decidePayment(EXP, [row({ rowNo: 1, transactionId: OTHER }), row({ rowNo: 2, statusText: "pending" }), row({ rowNo: 3, ...REFUND, transactionId: OTHER })]);
    expect(d).toMatchObject({ status: "SELISIH", reason: "REFUND_CHARGEBACK" });
    expect(d.basis.rowNo).toBe(3);
    expect(d.detail).toContain("(+2 baris bermasalah lain)");
    // tanpa refund: TRANSAKSI_BERBEDA tetap mengalahkan status biasa (urutan alasan tidak berubah)
    expect(decidePayment(EXP, [row({ rowNo: 1, statusText: "pending" }), row({ rowNo: 2, transactionId: OTHER })]).reason).toBe("TRANSAKSI_BERBEDA");
  });
});
