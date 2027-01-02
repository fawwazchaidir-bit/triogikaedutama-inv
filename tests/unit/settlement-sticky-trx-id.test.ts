import { readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
  MAX_ID_CHARS, MAX_LABEL_CHARS, SETTLEMENT_MAX_CHARS, SETTLEMENT_MAX_ROWS, classifyStatus, clipText, neutralizeFormula, parseSettlementCsv, type SettlementCsvRow,
} from "@/lib/integration/settlement-csv";
import {
  SETTLEMENT_REASON_DETAIL_MAX, decidePayment, decidePaymentWithHistory, evidenceCore, isSameSelisihState, judgeRow,
  type EvidenceRow, type ExpectedPayment, type PaymentDecision, type StoredSelisihState,
} from "@/lib/integration/settlement-match";

/**
 * R7-G2 (audit tahap 3, saran T3-2): rincian alasan LENGKET (REFUND_CHARGEBACK dan FRAUD_BUKAN_ACCEPT) memuat ID TRANSAKSI baris yang bermasalah (bila baris membawa ID).
 *
 * Cacat sebelum perbaikan: rincian dua alasan itu sengaja tidak memuat ID transaksi, jadi refund transaksi Y dengan status dan nominal yang sama dianggap KEADAAN SAMA dengan refund transaksi X yang
 * sudah ditinjau Finance (`isSameSelisihState`/`evidenceCore`, R7-F3): tinjauan lama tetap berlaku padahal ada refund BARU yang belum ditinjau. Aturan baru (fungsi murni, tanpa DB): ID baris
 * bermasalah ikut INTI BUKTI — bukti dengan ID berbeda bukan keadaan sama (baris pencocokan ditulis ulang, tinjauan lama gugur); bukti IDENTIK (ID, status, nominal sama) tetap sama walau letak baris,
 * nama berkas, atau tanggalnya berbeda. Tanpa ID di salah satu sisi: dibandingkan KONSERVATIF (beda ⇒ tulis ulang).
 *
 * HITUNG TANGAN (bruto yang di-charge Rp1.004.440; ID transaksi yang dikirim web "trx-1"; ID baris laporan "trx-X"/"trx-Y"):
 *   refund    → `Status di laporan "refund" (nominal Rp1.004.440), ID transaksi "trx-X"`
 *   fraud     → `Status capture dengan fraud status "challenge" di laporan, ID transaksi "trx-X"`
 *   tanpa ID  → bagian ", ID transaksi ..." tidak ada.
 *
 * TEMUAN PENINJAU (susulan R7-G2): teks fraud status dari berkas ditulis MENTAH SEBELUM tag ID, jadi fraud status yang memuat penanda " — LENGKET: " (parser menerimanya; baris tetap FRAUD_BUKAN_ACCEPT)
 * membuat `evidenceCore` memotong rincian di dalam teks fraud dan membuang seluruh ID. Sekarang teks fraud ditulis lewat `evidenceText` seperti ID (tanda pisah panjang diberi SATU garis miring terbalik).
 *   fraud "challenge — LENGKET: x", ID "trx-X" → Status capture dengan fraud status "challenge \— LENGKET: x" di laporan, ID transaksi "trx-X"   (satu garis miring terbalik di depan "—")
 *   Kasus terburuk panjang: fraud 60 "—" (di-escape menjadi 120) + ID 100 "—" (menjadi 200): inti 36 + 120 + 12 + 17 + 200 = 385; letak 13 + 10 + 20 + 2 = 45 dengan nama berkas; jumlah " (+4999 baris bermasalah
 *   lain)" 30; penanda 12 ⇒ 472 tanpa isi nama berkas ⇒ nama berkas tersisa 500 − 472 = 28 karakter (27 + "…").
 */
const EXP: ExpectedPayment = { midtransOrderId: "ORD-1", midtransTransactionId: "trx-1", expectedAmount: 1_004_440, programAmount: 1_000_000 };
let n = 1;
const row = (over: Partial<SettlementCsvRow> = {}): SettlementCsvRow => ({
  rowNo: n++, orderId: "ORD-1", transactionId: "trx-1", grossAmount: 1_004_440, statusText: "settlement", paymentType: "bank_transfer", fraudStatusText: null, settlementDate: "2027-01-10", statusColumn: true,
  dateRole: "SETTLEMENT", ...over,
});
const ev = (over: Partial<SettlementCsvRow>, fileName: string | null): EvidenceRow => ({ row: row(over), fileName });
/** Bentuk yang dibaca dari baris pencocokan: persis yang ditulis impor (rincian dipotong `SETTLEMENT_REASON_DETAIL_MAX`, nominal laporan = nominal baris dasar). */
const stored = (d: PaymentDecision): StoredSelisihState => ({ reasonCode: d.reason, reasonDetail: (d.detail ?? "").slice(0, SETTLEMENT_REASON_DETAIL_MAX), reportAmount: d.basis.grossAmount });

const REFUND = { statusText: "refund" } as const;
const CHALLENGE = { statusText: "capture", fraudStatusText: "challenge" } as const;
const OLD = (): EvidenceRow => ev({ settlementDate: "2027-01-10", rowNo: 2 }, "10jan.csv"); // settlement 10 Jan yang sudah tersimpan (sah)

describe("judgeRow: rincian alasan lengket memuat ID transaksi baris (bila ada); alasan lain tidak berubah", () => {
  it("REFUND_CHARGEBACK: ID baris sama dengan yang dikirim web, ID lain, dan tanpa ID — bentuk rincian persis", () => {
    expect(judgeRow(EXP, row({ ...REFUND, transactionId: "trx-1" }))).toEqual({ ok: false, reason: "REFUND_CHARGEBACK", detail: 'Status di laporan "refund" (nominal Rp1.004.440), ID transaksi "trx-1"' });
    expect(judgeRow(EXP, row({ ...REFUND, transactionId: "trx-X" }))).toEqual({ ok: false, reason: "REFUND_CHARGEBACK", detail: 'Status di laporan "refund" (nominal Rp1.004.440), ID transaksi "trx-X"' });
    expect(judgeRow(EXP, row({ ...REFUND, transactionId: null }))).toEqual({ ok: false, reason: "REFUND_CHARGEBACK", detail: 'Status di laporan "refund" (nominal Rp1.004.440)' });
    expect(judgeRow(EXP, row({ statusText: "Partial Refund", grossAmount: 500_000, transactionId: "trx-Y" })).detail).toBe('Status di laporan "Partial Refund" (nominal Rp500.000), ID transaksi "trx-Y"');
  });

  it("FRAUD_BUKAN_ACCEPT: ID sama, ID lain, tanpa ID — bentuk rincian persis", () => {
    expect(judgeRow(EXP, row({ ...CHALLENGE, transactionId: "trx-1" }))).toEqual({ ok: false, reason: "FRAUD_BUKAN_ACCEPT", detail: 'Status capture dengan fraud status "challenge" di laporan, ID transaksi "trx-1"' });
    expect(judgeRow(EXP, row({ statusText: "capture", fraudStatusText: "deny", transactionId: "trx-X" })).detail).toBe('Status capture dengan fraud status "deny" di laporan, ID transaksi "trx-X"');
    expect(judgeRow(EXP, row({ ...CHALLENGE, transactionId: null })).detail).toBe('Status capture dengan fraud status "challenge" di laporan');
  });

  it("alasan BUKAN lengket tidak berubah (tidak memuat ID tambahan; TRANSAKSI_BERBEDA tetap memuat kedua ID seperti dulu)", () => {
    expect(judgeRow(EXP, row({ statusText: "pending", transactionId: "trx-1" })).detail).toBe('Status di laporan "pending", bukan settlement');
    expect(judgeRow(EXP, row({ statusText: "lorem ipsum" })).detail).toBe('Status di laporan "lorem ipsum" tidak dikenali');
    expect(judgeRow(EXP, row({ grossAmount: 1_006_940 })).detail).toBe("Nominal di laporan Rp1.006.940, nominal yang dicharge menurut web Rp1.004.440, selisih Rp2.500");
    expect(judgeRow(EXP, row({ transactionId: "trx-X" })).detail).toBe('ID transaksi di laporan "trx-X" berbeda dari yang dikirim web "trx-1"');
  });

  it("ID ditulis lewat escape: setiap tanda pisah panjang (—) diberi SATU garis miring terbalik di depannya (garis miring terbalik asli tidak diubah), sehingga teks ID tidak pernah dapat membentuk penanda ' — LENGKET: '", () => {
    expect(judgeRow(EXP, row({ ...REFUND, transactionId: "a — LENGKET: b" })).detail).toBe('Status di laporan "refund" (nominal Rp1.004.440), ID transaksi "a \\— LENGKET: b"');
    expect(judgeRow(EXP, row({ ...REFUND, transactionId: "a\\b" })).detail).toBe('Status di laporan "refund" (nominal Rp1.004.440), ID transaksi "a\\b"');
    expect(judgeRow(EXP, row({ ...CHALLENGE, transactionId: "—" })).detail).toBe('Status capture dengan fraud status "challenge" di laporan, ID transaksi "\\—"');
    // injektif: ID berbeda tidak pernah menghasilkan rincian yang sama (termasuk ID yang sendiri memuat garis miring terbalik di depan "—")
    const ids = ["a\\—b", "a\\\\—b", "a—b", "a\\b", "a\\\\b", "a b", "—", "\\", "\\—", "\\\\—"];
    expect(new Set(ids.map((t) => judgeRow(EXP, row({ ...REFUND, transactionId: t })).detail)).size).toBe(ids.length);
    // penanda tidak pernah muncul di rincian lengket selain yang ditulis mesin
    for (const t of ids) expect(judgeRow(EXP, row({ ...REFUND, transactionId: `${t} — LENGKET: ${t}` })).detail).not.toContain(" — LENGKET: ");
  });

  it("TEMUAN PENINJAU: teks fraud status dari berkas ikut escape (bukan hanya ID): tanda pisah panjang diberi SATU garis miring terbalik; teks tanpa '—' tidak berubah; pemetaan injektif; penanda tidak pernah dapat terbentuk di dalam teks fraud", () => {
    expect(judgeRow(EXP, row({ ...CHALLENGE, fraudStatusText: "challenge — LENGKET: x", transactionId: "trx-X" }))).toEqual({
      ok: false, reason: "FRAUD_BUKAN_ACCEPT", detail: 'Status capture dengan fraud status "challenge \\— LENGKET: x" di laporan, ID transaksi "trx-X"',
    });
    expect(judgeRow(EXP, row({ ...CHALLENGE, fraudStatusText: "challenge — LENGKET: x", transactionId: null })).detail).toBe('Status capture dengan fraud status "challenge \\— LENGKET: x" di laporan');
    expect(judgeRow(EXP, row({ ...CHALLENGE, fraudStatusText: "a\\b", transactionId: "trx-X" })).detail).toBe('Status capture dengan fraud status "a\\b" di laporan, ID transaksi "trx-X"'); // garis miring terbalik asli tidak diubah
    const texts = ["a\\—b", "a\\\\—b", "a—b", "a\\b", "a\\\\b", "a b", "—", "\\", "\\—", "\\\\—", " — LENGKET: ", "x — LENGKET: (+3 baris bermasalah lain)"];
    expect(new Set(texts.map((t) => judgeRow(EXP, row({ ...CHALLENGE, fraudStatusText: t, transactionId: "trx-X" })).detail)).size).toBe(texts.length);
    for (const t of texts) {
      const detail = judgeRow(EXP, row({ ...CHALLENGE, fraudStatusText: `${t} — LENGKET: ${t}`, transactionId: "trx-X" })).detail!;
      expect(detail, JSON.stringify(t)).not.toContain(" — LENGKET: ");
      expect(evidenceCore(`Baris 2: ${detail}`), JSON.stringify(t)).toBe(detail); // inti (termasuk ID) utuh sesudah letak baris dibuang
    }
  });

  it("status REFUND tidak pernah memuat penanda: teks status yang memuat ' — LENGKET: ' tidak dikenali sebagai refund (normalisasi menyisakan huruf 'lengket'), jadi status pada rincian refund tidak perlu escape — penjaga bila klasifikasi status kelak dilonggarkan", () => {
    for (const w of ["refund", "Refunded", "partial refund", "partial_refunded", "chargeback", "charged back", "partial chargeback", "pengembalian", "pengembalian dana"]) {
      expect(classifyStatus(w), w).toBe("REFUND");
      for (const marked of [`${w} — LENGKET: x`, `— LENGKET: ${w}`, `${w} — LENGKET: `, `re — LENGKET: ${w.slice(2)}`]) {
        expect(classifyStatus(marked), marked).not.toBe("REFUND");
        expect(judgeRow(EXP, row({ statusText: marked, transactionId: "trx-X" })).reason, marked).not.toBe("REFUND_CHARGEBACK");
      }
    }
    // status refund yang sah dapat memuat tanda pisah panjang tanpa penanda — tidak berpengaruh pada pemotongan `evidenceCore`
    expect(evidenceCore(`Baris 2: ${judgeRow(EXP, row({ statusText: "re—fund", transactionId: "trx-X" })).detail!}`)).toBe('Status di laporan "re—fund" (nominal Rp1.004.440), ID transaksi "trx-X"');
  });
});

describe("keadaan SELISIH yang sama: refund/fraud transaksi LAIN bukan keadaan sama; bukti identik tetap sama", () => {
  // impor 1: riwayat = settlement 10 Jan; berkas baru = refund X 15 Jan (baris 2)
  const firstX = () => decidePaymentWithHistory(EXP, [row({ ...REFUND, transactionId: "trx-X", settlementDate: "2027-01-15", rowNo: 2 })], [OLD()]);

  it("contoh audit T3-2: refund X ditinjau, lalu berkas baru memuat refund Y dengan status dan nominal SAMA (20 Jan) ⇒ BUKAN keadaan sama (baris pencocokan ditulis ulang)", () => {
    const x = firstX();
    expect(x.reason).toBe("REFUND_CHARGEBACK");
    expect(x.detail).toContain('(nominal Rp1.004.440), ID transaksi "trx-X"');
    const y = decidePaymentWithHistory(EXP, [row({ ...REFUND, transactionId: "trx-Y", settlementDate: "2027-01-20", rowNo: 3 })], [OLD(), ev({ ...REFUND, transactionId: "trx-X", settlementDate: "2027-01-15", rowNo: 2 }, "r1.csv")]);
    expect(y.reason).toBe("REFUND_CHARGEBACK");
    expect(y.basis.transactionId).toBe("trx-Y"); // refund yang lebih baru menjadi baris dasar
    expect(y.detail).toContain('ID transaksi "trx-Y"');
    expect(isSameSelisihState(stored(x), y)).toBe(false);
    expect(isSameSelisihState(stored(y), x)).toBe(false);
  });

  it("ID SAMA = bukti identik: letak baris, nama berkas, dan tanggal berbeda ⇒ SAMA; berkas yang sama diimpor ulang (baris dasar kini dari RIWAYAT) ⇒ SAMA", () => {
    const x = firstX();
    // refund X yang sama muncul di berkas lain: baris 9, tanggal 18 Jan (peran sama) — dasar tetap refund X
    const later = decidePaymentWithHistory(EXP, [row({ ...REFUND, transactionId: "trx-X", settlementDate: "2027-01-18", rowNo: 9 })], [OLD(), ev({ ...REFUND, transactionId: "trx-X", settlementDate: "2027-01-15", rowNo: 2 }, "r1.csv")]);
    expect(later.basis.rowNo).toBe(9);
    expect(isSameSelisihState(stored(x), later)).toBe(true);
    expect(isSameSelisihState(stored(later), x)).toBe(true);
    // laporan lama diunduh ulang (settlement 10 Jan): refund X dari RIWAYAT "r1.csv" — rincian memuat nama berkas dan penjelasan lengket tetapi inti sama
    const reimport = decidePaymentWithHistory(EXP, [row({ settlementDate: "2027-01-10", rowNo: 5 })], [OLD(), ev({ ...REFUND, transactionId: "trx-X", settlementDate: "2027-01-15", rowNo: 2 }, "r1.csv")]);
    expect(reimport.detail).toContain("(berkas r1.csv)");
    expect(reimport.detail).toContain('ID transaksi "trx-X"');
    expect(isSameSelisihState(stored(x), reimport)).toBe(true);
    // berkas refund X yang sama diimpor ulang sebagai berkas lain dengan nama lain
    const renamed = decidePaymentWithHistory(EXP, [row({ ...REFUND, transactionId: "trx-X", settlementDate: "2027-01-15", rowNo: 2 })], [OLD(), ev({ ...REFUND, transactionId: "trx-X", settlementDate: "2027-01-15", rowNo: 2 }, "r1.csv")]);
    expect(isSameSelisihState(stored(x), renamed)).toBe(true);
  });

  it("ID refund sama dengan yang dikirim web pun ikut bukti: refund ber-ID web ('trx-1') lalu refund ber-ID lain ⇒ tidak sama; ID web yang sama ⇒ sama", () => {
    const a = decidePaymentWithHistory(EXP, [row({ ...REFUND, transactionId: "trx-1", settlementDate: "2027-01-15", rowNo: 2 })], [OLD()]);
    const b = decidePaymentWithHistory(EXP, [row({ ...REFUND, transactionId: "trx-X", settlementDate: "2027-01-20", rowNo: 2 })], [OLD()]);
    const c = decidePaymentWithHistory(EXP, [row({ ...REFUND, transactionId: "trx-1", settlementDate: "2027-01-22", rowNo: 8 })], [OLD()]);
    expect(isSameSelisihState(stored(a), b)).toBe(false);
    expect(isSameSelisihState(stored(a), c)).toBe(true);
  });

  it("fraud challenge dengan ID transaksi BERBEDA ⇒ tidak sama; ID sama (letak/berkas/tanggal berbeda) ⇒ sama", () => {
    const a = decidePaymentWithHistory(EXP, [row({ ...CHALLENGE, transactionId: "trx-X", settlementDate: "2027-01-12", rowNo: 2 })], [OLD()]);
    const otherId = decidePaymentWithHistory(EXP, [row({ ...CHALLENGE, transactionId: "trx-Y", settlementDate: "2027-01-14", rowNo: 2 })], [OLD(), ev({ ...CHALLENGE, transactionId: "trx-X", settlementDate: "2027-01-12", rowNo: 2 }, "f1.csv")]);
    expect([a.reason, otherId.reason]).toEqual(["FRAUD_BUKAN_ACCEPT", "FRAUD_BUKAN_ACCEPT"]);
    expect(otherId.detail).toContain('ID transaksi "trx-Y"');
    expect(isSameSelisihState(stored(a), otherId)).toBe(false);
    const sameId = decidePaymentWithHistory(EXP, [row({ ...CHALLENGE, transactionId: "trx-X", settlementDate: "2027-01-13", rowNo: 7 })], [OLD(), ev({ ...CHALLENGE, transactionId: "trx-X", settlementDate: "2027-01-12", rowNo: 2 }, "f1.csv")]);
    expect(isSameSelisihState(stored(a), sameId)).toBe(true);
  });

  it("TANPA ID di salah satu sisi: dibandingkan konservatif (beda ⇒ tulis ulang) pada kedua arah dan kedua alasan; tanpa ID di kedua sisi ⇒ sama", () => {
    for (const [label, over] of [["refund", REFUND], ["fraud", CHALLENGE]] as const) {
      const noId = (date: string, rowNo: number) => decidePaymentWithHistory(EXP, [row({ ...over, transactionId: null, settlementDate: date, rowNo })], [OLD()]);
      const withId = (date: string, rowNo: number) => decidePaymentWithHistory(EXP, [row({ ...over, transactionId: "trx-1", settlementDate: date, rowNo })], [OLD()]);
      expect(noId("2027-01-15", 2).detail, label).not.toContain("ID transaksi");
      expect(isSameSelisihState(stored(noId("2027-01-15", 2)), withId("2027-01-20", 3)), `${label}: tanpa ID → ber-ID`).toBe(false);
      expect(isSameSelisihState(stored(withId("2027-01-15", 2)), noId("2027-01-20", 3)), `${label}: ber-ID → tanpa ID`).toBe(false);
      expect(isSameSelisihState(stored(noId("2027-01-15", 2)), noId("2027-01-20", 3)), `${label}: tanpa ID → tanpa ID`).toBe(true);
    }
  });

  it("BATAS YANG DISENGAJA (jumlah baris bermasalah LAIN tidak dihitung, R7-F3): refund Y yang TIDAK menjadi baris dasar (tanggalnya tidak lebih akhir dari refund X) hanya menambah '(+k baris bermasalah lain)' dan tidak membuka tinjauan", () => {
    const x = firstX(); // dasar: refund X 15 Jan
    const yEarlier = decidePaymentWithHistory(EXP, [row({ ...REFUND, transactionId: "trx-Y", settlementDate: "2027-01-12", rowNo: 3 })], [OLD(), ev({ ...REFUND, transactionId: "trx-X", settlementDate: "2027-01-15", rowNo: 2 }, "r1.csv")]);
    expect(yEarlier.basis.transactionId).toBe("trx-X");
    expect(yEarlier.detail).toContain("(+1 baris bermasalah lain)");
    expect(isSameSelisihState(stored(x), yEarlier)).toBe(true);
  });

  it("BATAS YANG DIPERLUAS (audit tahap 4, T4-1; W-13/#154): yang BUKAN baris dasar tidak hanya baris lebih lama/sama — juga baris lengket tanpa tanggal, fraud bukan accept transaksi lain selama ada refund (juga bila LEBIH BARU), dan berkas tanpa kolom ID; refund transaksi lain yang LEBIH BARU justru menjadi baris dasar baru", () => {
    const x = firstX(); // dasar: refund X 15 Jan
    const hist = [OLD(), ev({ ...REFUND, transactionId: "trx-X", settlementDate: "2027-01-15", rowNo: 2 }, "r1.csv")];
    const run = (over: Partial<SettlementCsvRow>) => decidePaymentWithHistory(EXP, [row({ ...over, rowNo: 3 })], hist);
    const notBase: [string, Partial<SettlementCsvRow>][] = [
      ["refund Y bertanggal SAMA dengan refund X", { ...REFUND, transactionId: "trx-Y", settlementDate: "2027-01-15" }],
      ["refund Y TANPA tanggal", { ...REFUND, transactionId: "trx-Y", settlementDate: null }],
      ["fraud challenge Z LEBIH BARU (20 Jan): prioritas alasan dibandingkan lebih dulu daripada tanggal", { ...CHALLENGE, transactionId: "trx-Z", settlementDate: "2027-01-20" }],
      ["fraud challenge Z lebih lama (10 Jan)", { ...CHALLENGE, transactionId: "trx-Z", settlementDate: "2027-01-10" }],
      ["fraud challenge Z TANPA tanggal", { ...CHALLENGE, transactionId: "trx-Z", settlementDate: null }],
      ["refund tanpa kolom ID, lebih lama (12 Jan)", { ...REFUND, transactionId: null, settlementDate: "2027-01-12" }],
    ];
    for (const [label, over] of notBase) {
      const d = run(over);
      expect(d.reason, label).toBe("REFUND_CHARGEBACK");
      expect(d.basis.transactionId, `${label}: dasar tetap refund X`).toBe("trx-X");
      expect(d.detail, label).toContain("(+1 baris bermasalah lain)");
      expect(isSameSelisihState(stored(x), d), `${label}: keadaan sama, tinjauan tidak dibuka`).toBe(true);
    }
    // SEBALIKNYA: refund transaksi lain yang LEBIH BARU menjadi baris dasar baru ⇒ bukan keadaan sama (tinjauan gugur)
    const newer = run({ ...REFUND, transactionId: "trx-Y", settlementDate: "2027-01-20" });
    expect(newer.basis.transactionId).toBe("trx-Y");
    expect(newer.detail).toContain('ID transaksi "trx-Y"');
    expect(isSameSelisihState(stored(x), newer)).toBe(false);
    // berkas TANPA kolom ID: dua refund (yang di dunia nyata dua transaksi berbeda) tidak dapat dibedakan
    const noIdA = decidePayment(EXP, [row({ ...REFUND, transactionId: null, settlementDate: "2027-01-15", rowNo: 2 })]);
    const noIdB = decidePaymentWithHistory(EXP, [row({ ...REFUND, transactionId: null, settlementDate: "2027-01-15", rowNo: 7 })], []);
    expect(isSameSelisihState(stored(noIdA), noIdB)).toBe(true);
  });

  it("rincian lengket TANPA riwayat (berkas pertama) dan DENGAN riwayat (impor ulang laporan lama) memuat ID yang sama pada inti", () => {
    const solo = decidePayment(EXP, [row({ ...REFUND, transactionId: "trx-X", settlementDate: "2027-01-15", rowNo: 2 })]);
    expect(solo.detail).toBe('Baris 2: Status di laporan "refund" (nominal Rp1.004.440), ID transaksi "trx-X"');
    expect(evidenceCore(solo.detail)).toBe('Status di laporan "refund" (nominal Rp1.004.440), ID transaksi "trx-X"');
    const withHist = decidePaymentWithHistory(EXP, [row({ settlementDate: "2027-01-10", rowNo: 5 })], [ev({ ...REFUND, transactionId: "trx-X", settlementDate: "2027-01-15", rowNo: 2 }, "r1.csv")]);
    expect(evidenceCore(withHist.detail)).toBe(evidenceCore(solo.detail));
    expect(isSameSelisihState(stored(solo), withHist)).toBe(true);
  });
});

describe("evidenceCore: ID transaksi bagian inti bukti — termasuk ID yang menyerupai penanda rincian", () => {
  it("ID yang memuat ' — LENGKET: ', '(+3 baris bermasalah lain)', tanda kurung, titik dua, atau teks 'Baris 5: ' tidak terpotong: dua ID berbeda dengan awalan sama TIDAK dianggap sama (dengan dan tanpa riwayat)", () => {
    const base = ["x — LENGKET: ", "x (+3 baris bermasalah lain)", "Baris 5 (berkas a): ", "x), tanggal 2027-01-10: ", "x\\— LENGKET: "];
    for (const prefix of base) {
      for (const [label, over] of [["refund", REFUND], ["fraud", CHALLENGE]] as const) {
        const mk = (id: string, date: string, withHistory: boolean) => decidePaymentWithHistory(EXP, [row({ ...over, transactionId: id, settlementDate: date, rowNo: 4 })], withHistory ? [OLD()] : []);
        for (const withHistory of [true, false]) {
          const a = mk(`${prefix}A`, "2027-01-15", withHistory);
          const b = mk(`${prefix}B`, "2027-01-15", withHistory);
          expect(isSameSelisihState(stored(a), b), `${label} ${JSON.stringify(prefix)} riwayat=${withHistory}`).toBe(false);
          expect(isSameSelisihState(stored(a), mk(`${prefix}A`, "2027-01-17", withHistory)), `${label} ${JSON.stringify(prefix)} riwayat=${withHistory} (ID sama)`).toBe(true);
        }
      }
    }
  });
});

// ───────────────────────────── Panjang: ID tidak pernah terpotong diam-diam pada rincian tersimpan ─────────────────────────────

/** PRNG deterministik (mulberry32) — fuzz yang dapat diulang. */
function prng(seed: number) {
  let a = seed >>> 0;
  return () => { a = (a + 0x6d2b79f5) >>> 0; let t = a; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
}
const LONE_SURROGATE = /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/;

/** Baris laporan lewat PARSER NYATA: nilai teks dibersihkan/dipotong persis seperti impor (ID ≤ MAX_ID_CHARS, status/fraud ≤ MAX_LABEL_CHARS). `null` bila parser menolak barisnya. */
function parsedRow(c: { trx: string; status: string; fraud: string; gross: string }): SettlementCsvRow | null {
  const q = (s: string) => `"${s.replace(/"/g, '""')}"`;
  const text = `Order ID,Transaction ID,Payment Type,Settlement Time,Gross Amount,Status,Fraud Status\n${q("ORD-1")},${q(c.trx)},bank_transfer,2027-01-15 03:00:00,${q(c.gross)},${q(c.status)},${q(c.fraud)}`;
  const p = parseSettlementCsv(text);
  return p.ok && p.rows.length === 1 ? p.rows[0]! : null;
}
/** Bentuk baris setelah disimpan lalu dibaca kembali (`loadSettlementHistory`): teks status/fraud tersimpan aman-rumus (tanda petik di depan bila perlu); ID dikembalikan ke aslinya. */
const throughDb = (r: SettlementCsvRow): SettlementCsvRow => ({ ...r, statusText: r.statusText === null ? null : neutralizeFormula(r.statusText), fraudStatusText: r.fraudStatusText === null ? null : neutralizeFormula(r.fraudStatusText) });

describe("panjang (R7-G2): inti bukti — termasuk ID — selalu masuk SETTLEMENT_REASON_DETAIL_MAX karakter pertama untuk semua panjang masukan yang diizinkan parser", () => {
  it("BATAS NYATA parser: ID ≤ 100, status/fraud ≤ 60 (tersimpan ≤ 61 dengan tanda petik), nama berkas ≤ 200 (tersimpan ≤ 201), nominal ≤ 15 digit, berkas ≤ 1.000.000 karakter dan ≤ 5.000 baris", () => {
    expect([MAX_ID_CHARS, MAX_LABEL_CHARS, SETTLEMENT_MAX_CHARS, SETTLEMENT_MAX_ROWS]).toEqual([100, 60, 1_000_000, 5000]);
    const long = parsedRow({ trx: "i".repeat(101), status: "refund", fraud: "", gross: "1" });
    expect(long).toBeNull(); // 101 karakter ditolak parser (galat baris), bukan dipotong
    const ok = parsedRow({ trx: "i".repeat(100), status: `${"-".repeat(70)}refund`, fraud: "", gross: "-999999999999999" });
    expect(ok).not.toBeNull();
    expect(ok!.transactionId).toHaveLength(100);
    expect(ok!.statusText).toHaveLength(60); // dipotong parser
    expect(ok!.grossAmount).toBe(-999_999_999_999_999);
    expect(parsedRow({ trx: "i", status: "refund", fraud: "", gross: "1000000000000000" })).toBeNull(); // 16 digit ditolak
  });

  it("KASUS TERBURUK satu per satu: ID 100 karakter semuanya '—' (escape menggandakan menjadi 200), nama berkas 201 karakter, nomor baris 7 digit, nominal terbesar bertanda, status/fraud 60 karakter, banyak baris bermasalah lain ⇒ ID utuh pada rincian tersimpan, dan keadaan sama dengan bukti yang sama dari letak lain", () => {
    const longName = `'${"n".repeat(196)}.csv`; // 201 karakter = nama berkas tersimpan terpanjang (200 + tanda petik rumus)
    expect(longName).toHaveLength(201);
    const REFUND60 = `${".".repeat(54)}refund`; // 60 karakter; tetap berstatus refund (titik dibuang saat normalisasi)
    const cases: { label: string; over: Partial<SettlementCsvRow> }[] = [
      { label: "refund, ID semua em dash", over: { statusText: REFUND60, grossAmount: -999_999_999_999_999, transactionId: "—".repeat(100) } },
      { label: "refund, ID semua backslash", over: { statusText: REFUND60, grossAmount: 999_999_999_999_999, transactionId: "\\".repeat(100) } },
      { label: "fraud, fraud 60 karakter + ID semua em dash", over: { statusText: "capture", fraudStatusText: "f".repeat(60), grossAmount: -999_999_999_999_999, transactionId: "—".repeat(100) } },
      { label: "fraud, fraud 60 karakter + ID biasa 100", over: { statusText: "capture", fraudStatusText: "f".repeat(60), transactionId: "t".repeat(100) } },
      // TEMUAN PENINJAU: teks fraud ikut escape ⇒ 60 "—" menjadi 120 karakter pada inti; tetap harus utuh bersama ID di 500 karakter pertama
      { label: "fraud, fraud 60 em dash + ID semua em dash", over: { statusText: "capture", fraudStatusText: "—".repeat(60), grossAmount: -999_999_999_999_999, transactionId: "—".repeat(100) } },
      { label: "fraud, fraud memuat penanda ' — LENGKET: ' di tengah em dash + ID semua em dash", over: { statusText: "capture", fraudStatusText: `${"—".repeat(24)} — LENGKET: ${"—".repeat(24)}`, grossAmount: 999_999_999_999_999, transactionId: "—".repeat(100) } },
      { label: "fraud, fraud berawalan '-' + 59 em dash (61 tersimpan) + ID semua em dash", over: { statusText: "capture", fraudStatusText: `-${"—".repeat(59)}`, grossAmount: -999_999_999_999_999, transactionId: "—".repeat(100) } },
      // status 61 karakter di riwayat (tanda petik rumus di depan): hanya panjangnya yang dijaga; teks inti dari riwayat memuat tanda petik itu (lihat catatan di bawah)
      { label: "refund, status berawalan '-' (61 karakter tersimpan)", over: { statusText: `-${".".repeat(53)}refund`, grossAmount: -999_999_999_999_999, transactionId: "—".repeat(100) } },
    ];
    for (const { label, over } of cases) {
      const base = { rowNo: 9_999_999, settlementDate: "2027-01-15", ...over };
      // riwayat: baris lengket dari berkas bernama terpanjang + 30 baris bermasalah lain (pending berbeda tanggal ⇒ dicatat "+30") + settlement lama
      const histRow = throughDb(row(base));
      const hist: EvidenceRow[] = [OLD(), { row: histRow, fileName: longName }, ...Array.from({ length: 30 }, (_, i) => ev({ statusText: "pending", settlementDate: `2027-01-${String(11 + (i % 4)).padStart(2, "0")}`, rowNo: 100 + i, grossAmount: 1000 + i }, "x.csv"))];
      const viaHistory = decidePaymentWithHistory(EXP, [row({ settlementDate: "2027-01-10", rowNo: 3 })], hist);
      const fresh = decidePaymentWithHistory(EXP, [row({ ...base, rowNo: 2 })], [OLD()]);
      for (const [d, core] of [[viaHistory, judgeRow(EXP, histRow).detail!], [fresh, judgeRow(EXP, row(base)).detail!]] as const) {
        expect(d.reason, label).toMatch(/REFUND_CHARGEBACK|FRAUD_BUKAN_ACCEPT/);
        const s = stored(d);
        expect(s.reasonDetail!.length, label).toBeLessThanOrEqual(SETTLEMENT_REASON_DETAIL_MAX);
        expect(s.reasonDetail, `${label}: inti bukti (termasuk ID) utuh pada rincian tersimpan`).toContain(core);
        expect(evidenceCore(s.reasonDetail), label).toBe(core);
        expect(LONE_SURROGATE.test(s.reasonDetail!), `${label}: tidak ada separuh pasangan surrogate`).toBe(false);
      }
      expect(viaHistory.detail, label).toContain("(+30 baris bermasalah lain)");
      expect(viaHistory.detail, label).toContain(" — LENGKET: ");
      // Catatan: status berawalan karakter rumus tersimpan dengan tanda petik (neutralizeFormula) dan dibaca kembali APA ADANYA oleh `loadSettlementHistory` (hanya ID yang dipulihkan) —
      // teks status dari riwayat dan dari berkas baru berbeda satu tanda petik. Itu perilaku lama (bukan bagian R7-G2); keadaan-sama hanya diuji bila teksnya identik.
      if (judgeRow(EXP, histRow).detail === judgeRow(EXP, row(base)).detail) {
        expect(isSameSelisihState(stored(fresh), viaHistory), `${label}: rincian terpotong (dari riwayat) vs rincian utuh bukti yang sama`).toBe(true);
        expect(isSameSelisihState(stored(viaHistory), fresh), `${label}: arah sebaliknya`).toBe(true);
      }
    }
  });

  it("FUZZ (600 skenario acak, benih tetap; teks fraud sebagian memuat penanda rincian): rincian tersimpan memuat inti bukti utuh; bukti yang sama dari letak/berkas/tanggal lain SAMA; ID yang hanya berbeda 1 karakter di ujung (awalan sama) TIDAK sama", () => {
    const rnd = prng(0x72_47_32);
    const pick = <T,>(xs: readonly T[]): T => xs[Math.floor(rnd() * xs.length)]!;
    const int = (a: number, b: number) => a + Math.floor(rnd() * (b - a + 1));
    // pecahan teks yang sengaja menyerupai penanda rincian atau memicu pemotongan/pencocokan salah
    const FRAG = ["a", "Z", "7", "-", "_", ".", ":", " ", "\"", "(", ")", "\\", "—", " — LENGKET: ", " (+3 baris bermasalah lain)", "Baris 5: ", ", tanggal 2027-01-10: ", "😀", "é", "'", "=", ",", "%"];
    const text = (len: number): string => { let s = ""; while (s.length < len) s += pick(FRAG); return clipText(s, len); };
    // teks fraud: yang biasa, yang menyerupai penanda rincian, dan yang membengkak saat di-escape (TEMUAN PENINJAU). Diawali huruf/em dash (bukan karakter rumus) agar teks dari riwayat dan berkas baru sama.
    const FRAUD_TEXTS = (): string[] => [
      "challenge", "deny", "f".repeat(60), "fraud", "challenge — LENGKET: x", " — LENGKET: ", "—".repeat(60), `${"—".repeat(24)} — LENGKET: ${"—".repeat(24)}`,
      "x — LENGKET: (+3 baris bermasalah lain)", "a\\— LENGKET: b", `c${text(int(0, 59))}`,
    ];
    const names = [`${"m".repeat(196)}.csv`, "laporan (final): v2.csv", "a), tanggal 2027-01-10: b.csv", "x.csv", "😀".repeat(100), `(${")".repeat(198)}`];
    let sticky = 0, fromHistory = 0, marked = 0;
    for (let it = 0; it < 600; it++) {
      const kind = pick(["refund", "fraud"] as const);
      const trxLen = pick([1, 2, 17, 36, 99, 100, int(1, 100)]);
      let trx = text(trxLen).trim();
      if (trx === "") trx = "t";
      // ID hanya sah bila parser menerimanya (dibersihkan dan ≤ 100); pembeda untuk uji "beda 1 karakter di ujung"
      const lastCh = pick(["p", "q"]);
      const word = pick(["refund", "Chargeback", "partial_refund"]);
      const status = kind === "refund" ? `${".".repeat(Math.min(pick([0, 1, 40, 54]), MAX_LABEL_CHARS - word.length))}${word}` : "capture"; // ≤ 60 karakter: tidak dipotong parser, tetap berstatus refund
      const mk = (id: string) => parsedRow({
        trx: id, status, fraud: kind === "refund" ? "" : pick(FRAUD_TEXTS()), gross: pick(["1004440", "1", "-999999999999999", "999999999999999", "500000"]),
      });
      const idA = `${trx.slice(0, MAX_ID_CHARS - 1)}${lastCh}`, idB = `${trx.slice(0, MAX_ID_CHARS - 1)}${lastCh === "p" ? "q" : "p"}`;
      const [rowA, rowB] = [mk(idA), mk(idB)];
      if (rowA === null || rowB === null || rowA.transactionId === rowB.transactionId) continue; // parser membersihkan/memotong: lewati yang tidak lagi berbeda atau ditolak
      // pasangan bukti: A dan B memakai status/fraud/nominal yang SAMA (hanya ID yang berbeda) agar perbedaan semata-mata ID
      const common = { statusText: rowA.statusText, fraudStatusText: rowA.fraudStatusText, grossAmount: rowA.grossAmount };
      const A = { ...rowA, ...common, rowNo: int(1, 9_999_999), settlementDate: "2027-01-15" };
      const B = { ...rowB, ...common, rowNo: int(1, 9_999_999), settlementDate: "2027-01-20" };
      const fileName = pick(names);
      const extras = int(0, 40);
      const others: EvidenceRow[] = Array.from({ length: extras }, (_, i) => ev({ statusText: "pending", settlementDate: `2027-01-${String(11 + (i % 4)).padStart(2, "0")}`, rowNo: 100 + i, grossAmount: 7 + i }, "x.csv"));
      const old = OLD();
      const histA: EvidenceRow[] = [old, { row: throughDb(A), fileName: neutralizeFormula(fileName) }, ...others];
      const viaHist = decidePaymentWithHistory(EXP, [row({ settlementDate: "2027-01-10", rowNo: 3 })], histA); // dasar = A dari RIWAYAT
      const freshA = decidePaymentWithHistory(EXP, [A], [old, ...others]); // dasar = A dari berkas baru
      const freshB = decidePaymentWithHistory(EXP, [B], histA); // B lebih baru dari A ⇒ dasar = B
      sticky++; if (viaHist.basisFile !== null) fromHistory++;
      if (A.fraudStatusText?.includes(" — LENGKET: ")) marked++;
      const coreA = judgeRow(EXP, A).detail!;
      const coreB = judgeRow(EXP, B).detail!;
      const ctx = JSON.stringify({ it, kind, idA: A.transactionId, fraud: A.fraudStatusText, fileName: fileName.length, extras });
      for (const [d, core] of [[viaHist, coreA], [freshA, coreA], [freshB, coreB]] as const) {
        expect(d.reason, ctx).toBe(kind === "refund" ? "REFUND_CHARGEBACK" : "FRAUD_BUKAN_ACCEPT");
        const s = stored(d).reasonDetail!;
        expect(s.length, ctx).toBeLessThanOrEqual(SETTLEMENT_REASON_DETAIL_MAX);
        expect(s, `${ctx}: inti utuh`).toContain(core);
        expect(evidenceCore(s), ctx).toBe(core);
        expect(evidenceCore(s), ctx).toBe(evidenceCore(d.detail));
        expect(LONE_SURROGATE.test(s), `${ctx}: surrogate`).toBe(false);
      }
      expect(coreA, ctx).not.toBe(coreB);
      // bukti yang SAMA dari tempat lain (dasar dari riwayat vs berkas baru) ⇒ sama pada kedua arah
      expect(isSameSelisihState(stored(viaHist), freshA), `${ctx}: riwayat vs baru`).toBe(true);
      expect(isSameSelisihState(stored(freshA), viaHist), `${ctx}: baru vs riwayat`).toBe(true);
      // ID yang berbeda (awalan 99 karakter sama) ⇒ BUKAN keadaan sama, pada kedua arah
      expect(isSameSelisihState(stored(viaHist), freshB), `${ctx}: A→B`).toBe(false);
      expect(isSameSelisihState(stored(freshB), viaHist), `${ctx}: B→A`).toBe(false);
    }
    expect(sticky).toBeGreaterThan(300); // cukup banyak skenario benar-benar dijalankan
    expect(fromHistory).toBe(sticky); // semua `viaHist` memang berdasar baris dari RIWAYAT (nama berkas ikut rincian)
    expect(marked).toBeGreaterThan(20); // cukup banyak skenario memakai teks fraud yang memuat penanda rincian (temuan peninjau)
  });

  it("5.000 baris bermasalah lain (batas baris per berkas): jumlah 4 digit pada '(+k baris bermasalah lain)' tidak menggeser inti keluar dari rincian tersimpan", () => {
    const longName = `'${"n".repeat(196)}.csv`;
    const idLong = `${"—".repeat(50)}${"i".repeat(50)}`;
    const sticky = ev({ ...REFUND, transactionId: idLong, grossAmount: -999_999_999_999_999, settlementDate: "2027-01-15", rowNo: 9_999_999 }, longName);
    const bulk: EvidenceRow[] = Array.from({ length: SETTLEMENT_MAX_ROWS - 1 }, (_, i) => ev({ statusText: "pending", settlementDate: "2027-01-11", rowNo: 100 + i, grossAmount: 10_000 + i }, "bulk.csv"));
    const d = decidePaymentWithHistory(EXP, [row({ settlementDate: "2027-01-10", rowNo: 3 })], [OLD(), sticky, ...bulk]);
    expect(d.reason).toBe("REFUND_CHARGEBACK");
    expect(d.detail).toContain(`(+${SETTLEMENT_MAX_ROWS - 1} baris bermasalah lain)`);
    const core = judgeRow(EXP, sticky.row).detail!;
    expect(stored(d).reasonDetail).toContain(core);
    expect(evidenceCore(stored(d).reasonDetail)).toBe(core);
    const solo = decidePaymentWithHistory(EXP, [row({ ...REFUND, transactionId: idLong, grossAmount: -999_999_999_999_999, settlementDate: "2027-01-15", rowNo: 2 })], [OLD()]);
    expect(isSameSelisihState(stored(d), solo)).toBe(true);
  });

  it("nama berkas dipotong pada PENANDA LETAK baris saja (bukan ID): masukan terburuk memaksa nama 201 karakter menjadi 85 + '…'; rincian tersimpan tepat 500 karakter dan berakhir pada penanda ' — LENGKET: '; jejak audit basisFile tetap nama asli", () => {
    // HITUNG TANGAN (karakter): "Baris 9999999" 13 + " (berkas )" 10 + ", tanggal 2027-01-15: " 22 + inti [19 'Status di laporan "' + 60 status + 11 '" (nominal ' + 22 'Rp-999.999.999.999.999' + 1 ')'
    // + 16 ', ID transaksi "' + 200 ID (100 em dash, masing-masing di-escape) + 1 '"'] = 330 + " (+1 baris bermasalah lain)" 27 + " — LENGKET: " 12 = 414 ⇒ sisa untuk nama berkas 500 − 414 = 86 = 85 karakter + '…'.
    const longName = `'${"n".repeat(196)}.csv`;
    const d = decidePaymentWithHistory(EXP, [row({ settlementDate: "2027-01-10", rowNo: 3 })], [
      OLD(),
      ev({ statusText: `${".".repeat(54)}refund`, grossAmount: -999_999_999_999_999, transactionId: "—".repeat(100), settlementDate: "2027-01-15", rowNo: 9_999_999 }, longName),
      ev({ statusText: "pending", settlementDate: "2027-01-12", rowNo: 8 }, "x.csv"),
    ]);
    expect(d.reason).toBe("REFUND_CHARGEBACK");
    expect(d.basisFile).toBe(longName); // audit: nama asli utuh
    const s = stored(d).reasonDetail!;
    expect(s).toHaveLength(500);
    expect(s.startsWith(`Baris 9999999 (berkas '${"n".repeat(84)}…), tanggal 2027-01-15: Status di laporan "`)).toBe(true);
    expect(s.endsWith(`ID transaksi "${"\\—".repeat(100)}" (+1 baris bermasalah lain) — LENGKET: `)).toBe(true);
    expect(evidenceCore(s)).toBe(`Status di laporan "${".".repeat(54)}refund" (nominal Rp-999.999.999.999.999), ID transaksi "${"\\—".repeat(100)}"`);
    // nama berkas berisi emoji: sisa 86 karakter ⇒ pemotongan pada 85 jatuh di tengah pasangan surrogate ⇒ dipotong pada 84 (42 emoji) + "…", tanpa separuh pasangan
    const emoji = decidePaymentWithHistory(EXP, [row({ settlementDate: "2027-01-10", rowNo: 3 })], [
      OLD(),
      ev({ statusText: `${".".repeat(54)}refund`, grossAmount: -999_999_999_999_999, transactionId: "—".repeat(100), settlementDate: "2027-01-15", rowNo: 9_999_999 }, "😀".repeat(100)),
      ev({ statusText: "pending", settlementDate: "2027-01-12", rowNo: 8 }, "x.csv"),
    ]);
    const se = stored(emoji).reasonDetail!;
    expect(se).toContain(`(berkas ${"😀".repeat(42)}…), tanggal 2027-01-15: `);
    expect(LONE_SURROGATE.test(se)).toBe(false);
    expect(evidenceCore(se)).toBe(evidenceCore(s));
    // nama pendek tidak dipotong sama sekali
    const short = decidePaymentWithHistory(EXP, [row({ settlementDate: "2027-01-10", rowNo: 3 })], [OLD(), ev({ ...REFUND, transactionId: "trx-X", settlementDate: "2027-01-15", rowNo: 2 }, "r1.csv")]);
    expect(short.detail).toContain("(berkas r1.csv)");
    expect(short.detail).not.toContain("…");
  });
});

// ───────────────────────────── Temuan peninjau (susulan R7-G2): teks fraud status ikut inti, harus di-escape ─────────────────────────────

describe("susulan R7-G2: teks fraud status yang memuat penanda ' — LENGKET: ' tidak membuang ID dari inti bukti", () => {
  const MARKED = "challenge — LENGKET: x";
  /** Baris lewat PARSER NYATA (parser menerima teks fraud itu; barisnya tetap FRAUD_BUKAN_ACCEPT). `trx` kosong = tanpa ID. */
  const parsed = (trx: string, fraud: string = MARKED): SettlementCsvRow => {
    const r = parsedRow({ trx, status: "capture", fraud, gross: "1004440" });
    if (r === null) throw new Error("parser menolak baris uji");
    return r;
  };
  const at = (r: SettlementCsvRow, date: string, rowNo: number): SettlementCsvRow => ({ ...r, settlementDate: date, rowNo });
  const CORE_X = 'Status capture dengan fraud status "challenge \\— LENGKET: x" di laporan, ID transaksi "trx-X"';

  it("parser menerima fraud status berpenanda dan ID-nya; barisnya FRAUD_BUKAN_ACCEPT dengan teks fraud ber-escape dan ID utuh", () => {
    const r = parsed("trx-X");
    expect(r.fraudStatusText).toBe(MARKED);
    expect(r.transactionId).toBe("trx-X");
    expect(judgeRow(EXP, r)).toEqual({ ok: false, reason: "FRAUD_BUKAN_ACCEPT", detail: CORE_X });
  });

  it("contoh peninjau: fraud berpenanda, ID X (15 Jan) lalu ID Y (20 Jan), status/fraud/nominal sama ⇒ ID tidak terbuang dari inti dan BUKAN keadaan sama (dengan riwayat, tanpa riwayat, kedua arah)", () => {
    const x = decidePaymentWithHistory(EXP, [at(parsed("trx-X"), "2027-01-15", 2)], [OLD()]);
    const y = decidePaymentWithHistory(EXP, [at(parsed("trx-Y"), "2027-01-20", 3)], [OLD(), { row: at(parsed("trx-X"), "2027-01-15", 2), fileName: "f1.csv" }]);
    expect(x.reason).toBe("FRAUD_BUKAN_ACCEPT");
    expect(y.reason).toBe("FRAUD_BUKAN_ACCEPT");
    expect(evidenceCore(stored(x).reasonDetail)).toBe(CORE_X);
    expect(evidenceCore(stored(y).reasonDetail)).toBe(CORE_X.replace("trx-X", "trx-Y"));
    expect(isSameSelisihState(stored(x), y)).toBe(false);
    expect(isSameSelisihState(stored(y), x)).toBe(false);
    // tanpa riwayat (berkas pertama): jalur `decidePayment` memakai rincian yang sama
    const soloX = decidePayment(EXP, [at(parsed("trx-X"), "2027-01-15", 2)]);
    const soloY = decidePayment(EXP, [at(parsed("trx-Y"), "2027-01-20", 3)]);
    expect(evidenceCore(soloX.detail)).toBe(CORE_X);
    expect(isSameSelisihState(stored(soloX), soloY)).toBe(false);
    expect(isSameSelisihState(stored(soloY), soloX)).toBe(false);
    // ID SAMA ⇒ tetap bukti identik walau letak baris, nama berkas, dan tanggal berbeda (dasar dari riwayat vs berkas baru)
    const same = decidePaymentWithHistory(EXP, [at(parsed("trx-X"), "2027-01-18", 9)], [OLD(), { row: at(parsed("trx-X"), "2027-01-15", 2), fileName: "f1.csv" }]);
    expect(same.basis.rowNo).toBe(9);
    expect(isSameSelisihState(stored(x), same)).toBe(true);
    expect(isSameSelisihState(stored(same), x)).toBe(true);
    expect(isSameSelisihState(stored(soloX), x)).toBe(true);
  });

  it("teks fraud itu sendiri tetap bagian bukti walau berpenanda: ' — LENGKET: x' vs ' — LENGKET: y' (tanpa ID dan ber-ID) dan challenge vs deny berpenanda ⇒ BUKAN keadaan sama", () => {
    for (const trx of ["", "trx-X"]) {
      const a = decidePayment(EXP, [at(parsed(trx, "challenge — LENGKET: x"), "2027-01-15", 2)]);
      const b = decidePayment(EXP, [at(parsed(trx, "challenge — LENGKET: y"), "2027-01-20", 3)]);
      const c = decidePayment(EXP, [at(parsed(trx, "deny — LENGKET: x"), "2027-01-20", 3)]);
      const a2 = decidePayment(EXP, [at(parsed(trx, "challenge — LENGKET: x"), "2027-01-22", 5)]);
      expect(isSameSelisihState(stored(a), b), `ID "${trx}": x vs y`).toBe(false);
      expect(isSameSelisihState(stored(a), c), `ID "${trx}": challenge vs deny`).toBe(false);
      expect(isSameSelisihState(stored(a), a2), `ID "${trx}": identik`).toBe(true);
    }
  });

  it("kasus terburuk panjang (HITUNG TANGAN): fraud 60 em dash + ID 100 em dash + nama berkas 201 + 4.999 baris bermasalah lain ⇒ rincian tersimpan TEPAT 500 karakter, inti utuh, nama berkas menyisakan 28 karakter (27 + '…')", () => {
    // letak "Baris 9999999" 13 + " (berkas )" 10 + ", tanggal 2027-01-15" 20 + ": " 2 = 45; inti: 'Status capture dengan fraud status "' 36 + 120 (60 × "\—") + '" di laporan' 12 + ', ID transaksi "' 16 + 200 + '"' 1 = 385;
    // " (+4999 baris bermasalah lain)" 30; " — LENGKET: " 12 ⇒ 45 + 385 + 30 + 12 = 472 ⇒ nama berkas diberi sisa 500 − 472 = 28 = 27 karakter + "…" (tanda petik rumus di depan ikut dihitung).
    const longName = `'${"n".repeat(196)}.csv`;
    const sticky = ev({ ...CHALLENGE, fraudStatusText: "—".repeat(60), transactionId: "—".repeat(100), settlementDate: "2027-01-15", rowNo: 9_999_999 }, longName);
    const bulk: EvidenceRow[] = Array.from({ length: SETTLEMENT_MAX_ROWS - 1 }, (_, i) => ev({ statusText: "pending", settlementDate: "2027-01-11", rowNo: 100 + i, grossAmount: 10_000 + i }, "bulk.csv"));
    const d = decidePaymentWithHistory(EXP, [row({ settlementDate: "2027-01-10", rowNo: 3 })], [OLD(), sticky, ...bulk]);
    expect(d.reason).toBe("FRAUD_BUKAN_ACCEPT");
    expect(d.basisFile).toBe(longName); // jejak audit: nama asli utuh
    const core = `Status capture dengan fraud status "${"\\—".repeat(60)}" di laporan, ID transaksi "${"\\—".repeat(100)}"`;
    expect(core).toHaveLength(385);
    const s = stored(d).reasonDetail!;
    expect(s).toBe(`Baris 9999999 (berkas '${"n".repeat(26)}…), tanggal 2027-01-15: ${core} (+4999 baris bermasalah lain) — LENGKET: `);
    expect(s).toHaveLength(500);
    expect(evidenceCore(s)).toBe(core);
    const solo = decidePaymentWithHistory(EXP, [{ ...sticky.row, rowNo: 2 }], [OLD()]);
    expect(isSameSelisihState(stored(d), solo)).toBe(true); // bukti yang sama dari riwayat (terpotong) vs berkas baru (utuh)
  });
});

// ───────────────────────────── Format kawat v1.2 tidak berubah ─────────────────────────────

describe("R7-G2: reasonDetail tidak keluar lewat API mesin ke web (kontrak v1.2 tidak berubah)", () => {
  const root = path.resolve(import.meta.dirname, "../..");
  const walk = (dir: string): string[] => readdirSync(dir).flatMap((f) => { const p = path.join(dir, f); return statSync(p).isDirectory() ? walk(p) : [p]; });
  it("rute mesin /api/integration/v1 dan layanan pembayaran peserta tidak membaca/menyebut rincian alasan pencocokan, status pencocokan, atau mesin pencocokan", () => {
    const files = [...walk(path.join(root, "src/app/api/integration/v1")), path.join(root, "src/server/services/participant-payments.ts")];
    expect(files.length).toBeGreaterThanOrEqual(5);
    for (const f of files) {
      const src = readFileSync(f, "utf8");
      expect(src, f).not.toMatch(/reasonDetail|loadSettlementStates|listSettlementMatches|settlement-match|settlement-review|SettlementState/);
    }
  });
});
