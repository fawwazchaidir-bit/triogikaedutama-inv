import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
  HEADER_ALIASES, SETTLEMENT_MAX_CHARS, SETTLEMENT_MAX_ROWS, canonicalizeCsvText, classifyDateHeader, classifyStatus, cleanText, detectDateFormat, echo, isFraudAccept, mapHeaders,
  neutralizeFormula, normalizeHeader, parseReportDate, parseRupiah, parseSettlementCsv, restoreFormula, type SettlementCsvOk, type SettlementDateRole,
} from "@/lib/integration/settlement-csv";

/**
 * R7-C2: parser CSV laporan settlement Midtrans (fungsi murni). FORMAT YANG DIUJI ADALAH ASUMSI (berkas sintetis di tests/fixtures), bukan berkas nyata Midtrans;
 * syarat UAT sebelum go-live: Alfina menguji impor dengan berkas settlement NYATA (docs/INTEGRASI-WEB-UTAMA.md §14c).
 */
const FIX = path.resolve(__dirname, "../fixtures");
const ok = (text: string): SettlementCsvOk => {
  const r = parseSettlementCsv(text);
  if (!r.ok) throw new Error(`parse gagal: ${r.reason} ${r.message}`);
  return r;
};
const money = (s: string) => { const r = parseRupiah(s); return "value" in r ? r.value : `ERR:${r.error}`; };

describe("parseRupiah — format angka Indonesia/Inggris, tanpa menebak sen", () => {
  it.each([
    ["1004440", 1004440], ["1.004.440", 1004440], ["1,004,440", 1004440], ["1004440.00", 1004440], ["1.004.440,00", 1004440], ["1,004,440.00", 1004440],
    ["Rp 1.004.440", 1004440], ["Rp1.004.440,00", 1004440], ["IDR 1,004,440.00", 1004440], ["1004440 IDR", 1004440], ["  1004440  ", 1004440],
    ["0", 0], ["0.00", 0], ["0,00", 0], ["1.000", 1000], ["1,000", 1000], ["12.000", 12000], ["100.000", 100000], ["1000,00", 1000], ["1000.000", 1000],
    ["-1004440", -1004440], ["(1.000)", -1000], ["1.000-", -1000], ["+500", 500],
  ])("%s → %s", (raw, want) => { expect(money(raw)).toBe(want); });

  it.each([
    ["", "kosong"], ["   ", "kosong"], ["abc", "tidak dikenali"], ["12.5", "sen"], ["1000.50", "sen"], ["1.000,50", "sen"], ["1.2.3", "tidak dikenali"], ["1,00,000", "tidak dikenali"],
    ["1.00444E6", "notasi ilmiah"], ["1E+6", "notasi ilmiah"], ["1.000.000.000.000.000.000", "terlalu besar"], ["Rp", "tidak dikenali"], ["1.000,00,00", "tidak dikenali"], ["--5", "tidak dikenali"],
  ])("%j ditolak (%s)", (raw, why) => {
    const r = parseRupiah(raw);
    expect("error" in r, String(raw)).toBe(true);
    expect((r as { error: string }).error.toLowerCase()).toContain(why);
  });

  it("-0 menjadi 0 (bukan -0) dan nilai negatif nol tidak menyimpang", () => {
    expect(Object.is(money("-0"), 0)).toBe(true);
    expect(Object.is(money("(0)"), 0)).toBe(true);
  });
});

describe("alias judul kolom", () => {
  it("normalisasi: huruf besar/kecil, spasi, garis bawah, tanda baca tidak dibedakan", () => {
    for (const h of ["Order ID", "order_id", "ORDER-ID", " order id ", "Order  Id"]) expect(normalizeHeader(h)).toBe("orderid");
    for (const h of ["gross_amount", "Gross Amount", "GROSS-AMOUNT"]) expect(mapHeaders(["Order ID", h]).grossAmount?.column).toBe(1);
  });

  it("alias Indonesia & Midtrans dikenali; kolom bersih/biaya TIDAK dipakai sebagai nominal bruto", () => {
    const m = mapHeaders(["ID Order", "ID Transaksi", "Jumlah", "Status Transaksi", "Metode Pembayaran", "Tanggal Settlement", "Status Fraud"]);
    expect(Object.fromEntries(Object.entries(m).map(([k, v]) => [k, v!.column]))).toEqual({ orderId: 0, transactionId: 1, grossAmount: 2, status: 3, paymentType: 4, date: 5, fraudStatus: 6 });
    const net = mapHeaders(["Order ID", "Net Amount", "Settlement Amount", "Fee", "MDR"]);
    expect(net.grossAmount).toBeUndefined(); // hanya kolom bersih → tidak ada nominal bruto → berkas ditolak, tidak ditebak
  });

  it("prioritas: Gross Amount menang atas Amount; satu kolom hanya satu peran; seri → kolom paling kiri", () => {
    expect(mapHeaders(["Order ID", "Amount", "Gross Amount"]).grossAmount?.column).toBe(2);
    expect(mapHeaders(["Order ID", "Amount", "Amount"]).grossAmount?.column).toBe(1);
    const m = mapHeaders(["Order ID", "Transaction ID", "Status", "Transaction Status"]);
    expect(m.status?.column).toBe(3); // "transactionstatus" lebih diutamakan daripada "status"
    expect(new Set(Object.values(m).map((v) => v!.column)).size).toBe(Object.keys(m).length);
  });

  it("daftar alias hanya berisi bentuk ternormalisasi (a-z0-9) dan tidak ada alias ganda di antara peran", () => {
    const all = Object.values(HEADER_ALIASES).flat();
    expect(all.every((a) => a === normalizeHeader(a))).toBe(true);
    expect(new Set(all).size).toBe(all.length);
  });
});

describe("parseSettlementCsv — berkas", () => {
  it("fixture sintetis Inggris (koma, ISO, 1004440.00): semua baris terbaca dengan pemetaan yang benar", () => {
    const r = ok(readFileSync(path.join(FIX, "settlement-midtrans-sintetis.csv"), "utf8"));
    expect(r.delimiter).toBe(",");
    expect(r.rows.map((x) => [x.orderId, x.transactionId, x.grossAmount, x.statusText, x.paymentType, x.settlementDate])).toEqual([
      ["SIM-0001", "sim-trx-0001", 1_004_440, "settlement", "bank_transfer", "2027-02-02"],
      ["SIM-0002", "sim-trx-0002", 3_240_000, "settlement", "qris", "2027-02-02"],
      ["SIM-9999", "sim-trx-9999", 500_000, "settlement", "gopay", "2027-02-02"],
    ]);
    expect(r.errorCount).toBe(0);
    expect(r.mapping.grossAmount?.header).toBe("Gross Amount");
  });

  it("fixture sintetis Indonesia: BOM + CRLF + pemisah ; + baris judul laporan di atas tabel + 1.004.440,00 + tanggal dd/mm/yyyy + sel berkutip", () => {
    const r = ok(readFileSync(path.join(FIX, "settlement-midtrans-sintetis-id.csv"), "utf8"));
    expect(r.delimiter).toBe(";");
    expect(r.headerRowNo).toBe(3);
    expect(r.dateFormat).toBe("DMY");
    expect(r.rows.map((x) => [x.rowNo, x.orderId, x.grossAmount, x.settlementDate, x.statusText])).toEqual([
      [4, "SIM-0001", 1_004_440, "2027-02-02", "settlement"], [5, "SIM-0002", 3_250_000, "2027-02-15", "settlement"], [6, "SIM-0003", 1_004_440, "2027-02-15", "capture"],
    ]);
  });

  it("pemisah TAB; kutip ganda berisi koma dan baris baru; kutip di-escape", () => {
    const r = ok('Order ID\tGross Amount\tStatus\n"A,1"\t"1,000"\tsettlement\n"B\n2"\t2000\t"settle""ment"');
    expect(r.delimiter).toBe("\t");
    expect(r.rows.map((x) => [x.orderId, x.grossAmount])).toEqual([["A,1", 1000], ["B 2", 2000]]);
    expect(r.rows[1]!.statusText).toBe('settle"ment');
  });

  it("hanya kolom wajib (order id + nominal): tanpa kolom status → PERINGATAN (semua dianggap settlement), baris tetap diproses", () => {
    const r = ok("order_id,amount\nX1,1000\nX2,2000");
    expect(r.rows).toHaveLength(2);
    expect(r.rows.every((x) => x.statusText === null && x.transactionId === null && x.settlementDate === null)).toBe(true);
    expect(r.issues).toEqual([expect.objectContaining({ severity: "WARNING", message: expect.stringContaining("tidak memiliki kolom status") })]);
    expect(r.errorCount).toBe(0);
    expect(r.warningCount).toBe(1);
    expect(r.rows.every((x) => x.statusColumn === false)).toBe(true); // R7-E5: tanpa kolom status → penanda mati (baris diperlakukan seperti sebelumnya)
  });

  it("R7-E5 (P7R-3): penanda statusColumn = berkas PUNYA kolom status; sel kosong, spasi, atau tab pada berkas ber-kolom status tetap statusText null tetapi bertanda ber-kolom (bukan bukti); tidak ada peringatan 'tanpa kolom status'", () => {
    const r = ok("Order ID,Gross Amount,Status\nA,1000,settlement\nB,1000,\nC,1000,   \nD,1000,\t\nE,1000");
    expect(r.rows.map((x) => [x.orderId, x.statusText, x.statusColumn])).toEqual([["A", "settlement", true], ["B", null, true], ["C", null, true], ["D", null, true], ["E", null, true]]);
    expect(r.issues.some((i) => i.message.includes("tidak memiliki kolom status"))).toBe(false);
    // kolom status dikenali lewat alias lain; kolom lain yang bukan status tidak membuatnya bertanda
    expect(ok("order_id;amount;payment_status\nA;1000;").rows[0]).toMatchObject({ statusText: null, statusColumn: true });
    expect(ok("order_id,amount,payment_type\nA,1000,qris").rows[0]).toMatchObject({ statusText: null, statusColumn: false });
  });

  it("baris rusak dilaporkan per baris tanpa menghentikan impor: order id kosong, nominal rusak/sen/ilmiah, terlalu panjang; baris sah tetap lolos", () => {
    const long = "x".repeat(101);
    const r = ok(["Order ID,Gross Amount,Status", "OK-1,1000,settlement", ",2000,settlement", "BAD-1,abc,settlement", "BAD-2,12.50,settlement", "BAD-3,1E6,settlement", `${long},1,settlement`, "OK-2,3.000,settlement"].join("\n"));
    expect(r.rows.map((x) => x.orderId)).toEqual(["OK-1", "OK-2"]);
    expect(r.errorCount).toBe(5);
    const errs = r.issues.filter((i) => i.severity === "ERROR");
    expect(errs.map((i) => i.row)).toEqual([3, 4, 5, 6, 7]);
    expect(errs.map((i) => i.message)).toEqual([
      "Order ID kosong", 'Format nominal tidak dikenali: "abc"', 'Nominal berpecahan sen tidak didukung: "12.50"', expect.stringContaining('notasi ilmiah ("1E6")'), expect.stringContaining("Order ID terlalu panjang"),
    ]);
  });

  it("tanggal tak terbaca = PERINGATAN, baris tetap diproses tanpa tanggal", () => {
    const r = ok("Order ID,Gross Amount,Settlement Time,Status\nA,1000,bukan tanggal,settlement\nB,1000,2027-02-30,settlement\nC,1000,2027-02-03T10:00:00+07:00,settlement");
    expect(r.rows.map((x) => x.settlementDate)).toEqual([null, null, "2027-02-03"]);
    expect(r.issues.filter((i) => i.severity === "WARNING")).toHaveLength(2);
    expect(r.errorCount).toBe(0);
  });

  it("header tak dikenali → gagal seluruhnya dengan daftar judul yang terbaca; kolom nominal bersih saja tidak cukup", () => {
    const r = parseSettlementCsv("Foo,Bar\n1,2");
    expect(r).toMatchObject({ ok: false, reason: "NO_HEADER", headers: ["Foo", "Bar"] });
    expect(r.ok === false && r.message).toContain("Order ID");
    expect(parseSettlementCsv("Order ID,Net Amount\nA,1000")).toMatchObject({ ok: false, reason: "NO_HEADER" });
  });

  it("berkas kosong / hanya judul / terlalu besar / terlalu banyak baris", () => {
    expect(parseSettlementCsv("")).toMatchObject({ ok: false, reason: "EMPTY" });
    expect(parseSettlementCsv("   \n  \n")).toMatchObject({ ok: false, reason: "EMPTY" });
    expect(parseSettlementCsv("Order ID,Gross Amount\n")).toMatchObject({ ok: false, reason: "EMPTY" });
    expect(parseSettlementCsv("a".repeat(SETTLEMENT_MAX_CHARS + 1))).toMatchObject({ ok: false, reason: "TOO_BIG" });
    const many = ["Order ID,Gross Amount", ...Array.from({ length: SETTLEMENT_MAX_ROWS + 1 }, (_, i) => `O${i},1`)].join("\n");
    expect(parseSettlementCsv(many)).toMatchObject({ ok: false, reason: "TOO_MANY_ROWS" });
    const exact = ["Order ID,Gross Amount", ...Array.from({ length: SETTLEMENT_MAX_ROWS }, (_, i) => `O${i},1`)].join("\n");
    expect(ok(exact).rows).toHaveLength(SETTLEMENT_MAX_ROWS);
  });

  it("injeksi rumus: nilai berawalan = + - @ tidak pernah dikutip mentah di pesan galat; neutralizeFormula memberi tanda petik", () => {
    const r = ok("Order ID,Gross Amount,Status\n=cmd|' /C calc'!A0,=1+1,settlement\n@SUM(1),100,settlement\nOK,1000,settlement");
    const msg = r.issues.find((i) => i.row === 2)!.message;
    expect(msg).toContain(`"'=1+1"`);
    expect(r.rows.map((x) => x.orderId)).toEqual(["@SUM(1)", "OK"]); // kunci pencarian tetap bersih (apa adanya); salinan simpan/tampil di-neutralkan oleh layanan
    for (const v of ["=1+1", "+1", "-1", "@a", "\tx", "\rx"]) expect(neutralizeFormula(v)).toBe(`'${v}`);
    for (const v of ["abc", "1=1", "a-b", "'=x"]) expect(neutralizeFormula(v)).toBe(v);
    // R7-E1: kebalikannya untuk teks yang dibaca kembali dari basis data (riwayat baris laporan dinilai ulang dengan teks aslinya)
    for (const v of ["=1+1", "+1", "-1", "@a", "\tx", "\rx"]) expect(restoreFormula(neutralizeFormula(v))).toBe(v);
    for (const v of ["abc", "1=1", "a-b", "'abc", "'", ""]) expect(restoreFormula(v)).toBe(v); // tanda petik yang bukan buatan neutralizeFormula tidak dibuang
    expect(echo("=HYPERLINK(\"http://x\")")).toMatch(/^'=/);
    expect(echo("x".repeat(100), 10)).toBe(`${"x".repeat(10)}…`);
  });

  it("karakter kontrol & separuh surrogate dibersihkan dari teks (NUL tidak pernah sampai ke database)", () => {
    expect(cleanText("a\u0000b\u0007c\td\u2028e")).toBe("a b c d e");
    expect(cleanText("x\uD83Dy")).toBe("x\uFFFDy");
    expect(cleanText("😀 ok")).toBe("😀 ok");
    const r = ok("Order ID,Gross Amount\nA\u0000B,1000");
    expect(r.rows[0]!.orderId).toBe("A B");
  });

  it("nomor baris = nomor baris berkas (baris judul laporan di atas tabel ikut dihitung)", () => {
    const r = ok("Laporan\nPeriode: Feb\n\nOrder ID,Gross Amount\nA,1\nB,abc\nC,3");
    expect(r.headerRowNo).toBe(4);
    expect(r.rows.map((x) => x.rowNo)).toEqual([5, 7]);
    expect(r.issues.find((i) => i.severity === "ERROR")!.row).toBe(6);
  });
});

describe("tanggal & status & hash", () => {
  it("detectDateFormat: DMY bawaan; MDY hanya bila ada bulan > 12 di posisi kedua dan tak ada hari > 12 di posisi pertama", () => {
    expect(detectDateFormat(["02/03/2027"])).toBe("DMY");
    expect(detectDateFormat(["02/13/2027"])).toBe("MDY");
    expect(detectDateFormat(["13/02/2027", "02/13/2027"])).toBe("DMY");
    expect(detectDateFormat(["2027-02-03"])).toBe("DMY");
    expect(parseReportDate("2027-02-03 10:11:12", "DMY")).toBe("2027-02-03");
    expect(parseReportDate("02/13/2027 10:11", "MDY")).toBe("2027-02-13");
    expect(parseReportDate("3-Feb-2027", "DMY")).toBe("2027-02-03");
    expect(parseReportDate("2027-02-03T10:11:12Z", "DMY")).toBe("2027-02-03");
    expect(parseReportDate("2027-02-03 10:11:12 WIB", "DMY")).toBe("2027-02-03");
    expect(parseReportDate("", "DMY")).toBeNull();
  });

  it("classifyStatus: settlement/capture = SETTLED; refund/chargeback = REFUND; pending/expire/cancel/deny = NOT_SETTLED; asing = UNKNOWN (gagal-aman); kosong = MISSING", () => {
    for (const s of ["settlement", "Settlement", "SETTLED", "capture", "Success"]) expect(classifyStatus(s), s).toBe("SETTLED");
    for (const s of ["refund", "Partial Refund", "partial_refund", "chargeback", "Chargeback"]) expect(classifyStatus(s), s).toBe("REFUND");
    for (const s of ["pending", "expire", "Expired", "cancel", "deny", "failure", "authorize"]) expect(classifyStatus(s), s).toBe("NOT_SETTLED");
    expect(classifyStatus("lorem ipsum")).toBe("UNKNOWN");
    expect(classifyStatus("")).toBe("MISSING");
    expect(classifyStatus(null)).toBe("MISSING");
    expect(isFraudAccept("Accept")).toBe(true);
    expect(isFraudAccept("challenge")).toBe(false);
    expect(isFraudAccept(null)).toBe(false);
  });

  it("canonicalizeCsvText: BOM dibuang dan akhir baris dinormalkan (berkas yang sama dengan CRLF/BOM = isi yang sama untuk SHA-256)", () => {
    expect(canonicalizeCsvText("\uFEFFa,b\r\n1,2\r\n")).toBe("a,b\n1,2\n");
    expect(canonicalizeCsvText("a,b\r1,2")).toBe("a,b\n1,2");
  });
});

// ───────────────────────────── R7-F1 (T2-1): peran kolom tanggal & zona waktu ─────────────────────────────

describe("R7-F1 (T2-1): peran kolom tanggal per berkas — settlement vs transaksi vs tak dikenal", () => {
  const roleOf = (header: string | null): SettlementDateRole => classifyDateHeader(header);

  it("classifyDateHeader: alias settlement → SETTLEMENT; alias transaksi → TRANSACTION; alias generik, kosong, atau asing → UNKNOWN (bentuk tulisan judul tidak berpengaruh)", () => {
    for (const h of ["Settlement Time", "settlement_time", "SETTLEMENT-DATE", "settlement at", "Waktu Settlement", "Tanggal Settlement", "Tanggal Penyelesaian"]) expect(roleOf(h), h).toBe("SETTLEMENT");
    for (const h of ["Transaction Time", "transaction_time", "Transaction Date", "Tanggal Transaksi", "Waktu Transaksi"]) expect(roleOf(h), h).toBe("TRANSACTION");
    for (const h of ["Date", "Tanggal", "Time", "Paid At", "paid_at", "Created At", "", "   "]) expect(roleOf(h), h).toBe("UNKNOWN");
    expect(roleOf(null)).toBe("UNKNOWN");
    expect(classifyDateHeader(undefined)).toBe("UNKNOWN");
  });

  it("setiap alias peran `date` di HEADER_ALIASES punya peran yang pasti: enam pertama SETTLEMENT, empat berikutnya TRANSACTION, sisanya (paid_at, tanggal, date, time) UNKNOWN — dan urutan prioritas alias tidak berubah", () => {
    expect(HEADER_ALIASES.date).toEqual([
      "settlementtime", "settlementdate", "settlementat", "waktusettlement", "tanggalsettlement", "tanggalpenyelesaian",
      "transactiontime", "transactiondate", "tanggaltransaksi", "waktutransaksi", "paidat", "tanggal", "date", "time",
    ]);
    expect(HEADER_ALIASES.date.map((a) => roleOf(a))).toEqual([
      "SETTLEMENT", "SETTLEMENT", "SETTLEMENT", "SETTLEMENT", "SETTLEMENT", "SETTLEMENT", "TRANSACTION", "TRANSACTION", "TRANSACTION", "TRANSACTION", "UNKNOWN", "UNKNOWN", "UNKNOWN", "UNKNOWN",
    ]);
  });

  it("parser: setiap baris membawa peran kolom tanggal berkasnya (peran diturunkan dari JUDUL kolom yang terpetakan, sama dengan yang disimpan di `mapping` batch)", () => {
    const base = (hdr: string, cell: string) => ok(`Order ID,Gross Amount,${hdr},Status\nA,1000,${cell},refund`);
    expect(base("Settlement Time", "2027-01-11 03:00:00").rows[0]).toMatchObject({ settlementDate: "2027-01-11", dateRole: "SETTLEMENT" });
    expect(base("Transaction Time", "2027-01-10 03:00:00").rows[0]).toMatchObject({ settlementDate: "2027-01-10", dateRole: "TRANSACTION" });
    expect(base("Tanggal", "2027-01-10").rows[0]).toMatchObject({ settlementDate: "2027-01-10", dateRole: "UNKNOWN" });
    expect(base("Date", "2027-01-10").rows[0]).toMatchObject({ dateRole: "UNKNOWN" });
    // berkas yang memuat KEDUA kolom: alias settlement didahulukan (perilaku lama) → peran SETTLEMENT, tanggalnya dari kolom settlement
    const both = ok("Order ID,Gross Amount,Transaction Time,Settlement Time,Status\nA,1000,2027-01-10 03:00:00,2027-01-12 03:00:00,settlement");
    expect(both.rows[0]).toMatchObject({ settlementDate: "2027-01-12", dateRole: "SETTLEMENT" });
    expect(both.mapping.date?.header).toBe("Settlement Time");
    // tanpa kolom tanggal: tanpa tanggal dan peran UNKNOWN
    expect(ok("order_id,amount,status\nA,1000,refund").rows[0]).toMatchObject({ settlementDate: null, dateRole: "UNKNOWN" });
    // sel tanggal kosong pada berkas ber-kolom settlement: tanggal null, peran tetap milik berkas
    expect(base("Settlement Time", "").rows[0]).toMatchObject({ settlementDate: null, dateRole: "SETTLEMENT" });
  });
});

describe("R7-F1 (T2-1): zona waktu dinormalkan ke WIB (UTC+7) sebelum tanggal kalender diambil; tanpa zona dianggap WIB", () => {
  // Setiap pasangan: teks berkas → tanggal kalender WIB. Tengah malam WIB = 17:00 UTC hari sebelumnya.
  it.each([
    ["2027-01-10T17:30:00Z", "2027-01-11"], // 11 Jan 00:30 WIB (contoh dari instruksi)
    ["2027-01-10T16:59:59Z", "2027-01-10"], // 10 Jan 23:59:59 WIB
    ["2027-01-10T17:00:00Z", "2027-01-11"], // tepat 00:00 WIB
    ["2027-01-10 17:30:00Z", "2027-01-11"], // spasi pengganti T
    ["2027-01-10T17:30:00.123Z", "2027-01-11"], // pecahan detik
    ["2027-01-10T17:30:00z", "2027-01-11"], // huruf kecil
    ["2027-01-10 17:30:00 UTC", "2027-01-11"],
    ["2027-01-10 17:30:00 GMT", "2027-01-11"],
    ["2027-01-10T17:30:00+00:00", "2027-01-11"],
    ["2027-01-10T17:30:00+0000", "2027-01-11"],
    ["2027-01-11T00:30:00+07:00", "2027-01-11"], // titik waktu yang sama dengan baris pertama, ditulis dengan offset WIB
    ["2027-01-11T00:30:00+0700", "2027-01-11"],
    ["2027-01-11T00:30:00+07", "2027-01-11"],
    ["2027-01-10 23:59:59 WIB", "2027-01-10"],
    ["2027-01-10 23:30:00", "2027-01-10"], // TANPA zona: dianggap WIB (asumsi kontrak) → tidak bergeser
    ["2027-01-10 17:30:00", "2027-01-10"], // TANPA zona: 17:30 dianggap WIB, bukan UTC
    ["2027-01-10", "2027-01-10"],
    ["2027-01-10T23:30:00-05:00", "2027-01-11"], // 11 Jan 04:30 UTC = 11 Jan 11:30 WIB
    ["2027-01-10T12:00:00-05:00", "2027-01-11"], // 10 Jan 17:00 UTC = 11 Jan 00:00 WIB
    ["2027-01-10T11:59:00-05:00", "2027-01-10"], // 10 Jan 16:59 UTC = 10 Jan 23:59 WIB
    ["2027-01-11T00:30:00+09:00", "2027-01-10"], // 10 Jan 15:30 UTC = 10 Jan 22:30 WIB (offset di timur WIB: mundur)
    ["2027-01-11T01:59:00+09:00", "2027-01-10"], // 10 Jan 16:59 UTC = 10 Jan 23:59 WIB
    ["2027-01-11T02:00:00+09:00", "2027-01-11"], // 10 Jan 17:00 UTC = 11 Jan 00:00 WIB
    ["2027-01-11T00:30:00+08:00", "2027-01-10"], // 10 Jan 16:30 UTC = 10 Jan 23:30 WIB
    ["2027-01-10T20:00:00+05:30", "2027-01-10"], // 10 Jan 14:30 UTC = 10 Jan 21:30 WIB (offset setengah jam)
    ["2027-01-10T23:00:00+05:30", "2027-01-11"], // 10 Jan 17:30 UTC = 11 Jan 00:30 WIB
    ["2026-12-31T17:00:00Z", "2027-01-01"], // pergantian tahun
    ["2028-02-28T17:30:00Z", "2028-02-29"], // tahun kabisat
    ["2028-02-29T17:30:00Z", "2028-03-01"],
    ["2027-02-28T17:30:00Z", "2027-03-01"], // bukan kabisat
    ["10/01/2027 17:30:00 Z", "2027-01-11"], // dd/mm/yyyy berzona
    ["10-Jan-2027 17:30:00Z", "2027-01-11"],
  ])("%s → %s", (raw, want) => { expect(parseReportDate(raw, "DMY")).toBe(want); });

  it("jam tak sah pada teks berzona = tanggal tak terbaca (null → baris tanpa tanggal, gagal-aman); tanpa zona jam tidak dibaca sama sekali (perilaku lama)", () => {
    expect(parseReportDate("2027-01-10T25:00:00Z", "DMY")).toBeNull();
    expect(parseReportDate("2027-01-10T17:61:00Z", "DMY")).toBeNull();
    expect(parseReportDate("2027-01-10T17:30:00+25:00", "DMY")).toBeNull();
    expect(parseReportDate("2027-01-10T17:30:00+07:75", "DMY")).toBeNull();
    expect(parseReportDate("2027-02-30T17:30:00Z", "DMY")).toBeNull();
    expect(parseReportDate("2027-01-10 25:00:00", "DMY")).toBe("2027-01-10");
  });

  it("pada berkas: tanggal yang disimpan pada baris adalah tanggal WIB hasil normalisasi (UTC dan WIB di sekitar tengah malam)", () => {
    const r = ok([
      "Order ID,Gross Amount,Settlement Time,Status",
      "A,1000,2027-01-10T17:30:00Z,refund", "B,1000,2027-01-11 00:10:00,settlement", "C,1000,2027-01-10T16:30:00Z,settlement", "D,1000,2027-01-11T00:30:00+07:00,settlement",
    ].join("\n"));
    expect(r.rows.map((x) => [x.orderId, x.settlementDate])).toEqual([["A", "2027-01-11"], ["B", "2027-01-11"], ["C", "2027-01-10"], ["D", "2027-01-11"]]);
    expect(r.issues).toEqual([]);
  });
});
