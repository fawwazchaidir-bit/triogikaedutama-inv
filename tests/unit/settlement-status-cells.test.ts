import { describe, expect, it } from "vitest";
import { parseSettlementCsv, classifyStatus } from "@/lib/integration/settlement-csv";
import { judgeRow, type ExpectedPayment } from "@/lib/integration/settlement-match";

/**
 * R7-E5 (tinjauan adversarial tahap 2): sel status berisi spasi, NBSP, tanda strip, huruf besar-kecil, nilai tak dikenal, tanpa kolom status, BOM, titik koma vs koma.
 * Aturannya (hitung tangan): sel yang KOSONG setelah dibersihkan (spasi, NBSP, tab) pada berkas yang punya kolom status = SELISIH STATUS_TIDAK_DIKENAL; teks yang tidak dikenali
 * (termasuk "-", "—", "N/A", "null", huruf lebar-penuh, huruf Sirilik yang mirip) = STATUS_TIDAK_DIKENAL; hanya kata settlement/capture/dst. (huruf besar-kecil, spasi tepi, tanda baca disaring)
 * yang menjadi bukti; berkas TANPA kolom status = semua baris dianggap settlement dengan PERINGATAN (tidak berubah).
 */
const exp: ExpectedPayment = { midtransOrderId: "A1", midtransTransactionId: "t1", expectedAmount: 1000 };
const verdictFor = (status: string): string => {
  const p = parseSettlementCsv(`Order ID,Transaction ID,Gross Amount,Status\nA1,t1,1000,"${status.replace(/"/g, '""')}"`);
  if (!p.ok) throw new Error(`parse gagal: ${p.reason}`);
  const v = judgeRow(exp, p.rows[0]!);
  return v.ok ? "OK" : v.reason!;
};

describe("sel status pada berkas yang punya kolom status", () => {
  it.each([
    ["settlement", "OK"], [" Settlement ", "OK"], ["SETTLEMENT", "OK"], ["settlement\u00a0", "OK"], ["Capture", "OK"], ["CAPTURE ", "OK"], ["success", "OK"], ["selesai", "OK"],
    // kosong setelah dibersihkan → bukan bukti
    ["", "STATUS_TIDAK_DIKENAL"], [" ", "STATUS_TIDAK_DIKENAL"], ["\u00a0", "STATUS_TIDAK_DIKENAL"], ["\u00a0 \t ", "STATUS_TIDAK_DIKENAL"],
    // tanda "tidak ada" dan teks asing → bukan bukti
    ["-", "STATUS_TIDAK_DIKENAL"], ["—", "STATUS_TIDAK_DIKENAL"], ["N/A", "STATUS_TIDAK_DIKENAL"], ["null", "STATUS_TIDAK_DIKENAL"], ["\u200b", "STATUS_TIDAK_DIKENAL"],
    ["Settlement (partial)", "STATUS_TIDAK_DIKENAL"], ["capture/settlement", "STATUS_TIDAK_DIKENAL"], ["tolak", "STATUS_TIDAK_DIKENAL"],
    // penyamaran huruf: lebar-penuh dan Sirilik "е" bukan kata yang dikenal
    ["ｓｅｔｔｌｅｍｅｎｔ", "STATUS_TIDAK_DIKENAL"], ["settl\u0435ment", "STATUS_TIDAK_DIKENAL"],
    // kabar buruk tidak tersamar oleh huruf besar-kecil, spasi, atau tanda baca
    ["Refund", "REFUND_CHARGEBACK"], ["re fund", "REFUND_CHARGEBACK"], ["PARTIAL-REFUND", "REFUND_CHARGEBACK"], ["refund\u00a0", "REFUND_CHARGEBACK"], ["chargeback", "REFUND_CHARGEBACK"],
    ["pending ", "STATUS_BUKAN_SETTLEMENT"], ["Expired", "STATUS_BUKAN_SETTLEMENT"], ["deny", "STATUS_BUKAN_SETTLEMENT"], ["Authorize", "STATUS_BUKAN_SETTLEMENT"],
  ] as const)("status %j → %s", (status, want) => {
    expect(verdictFor(status)).toBe(want);
  });

  it("berkas TANPA kolom status: semua baris dianggap settlement dan berkas diberi PERINGATAN (perilaku lama tidak berubah)", () => {
    const p = parseSettlementCsv("Order ID,Gross Amount\nA1,1000");
    expect(p.ok).toBe(true);
    if (!p.ok) return;
    expect(p.rows[0]!).toMatchObject({ statusText: null, statusColumn: false });
    expect(judgeRow(exp, p.rows[0]!)).toMatchObject({ ok: true });
    expect(p.issues.some((i) => i.severity === "WARNING" && i.message.includes("tidak memiliki kolom status"))).toBe(true);
    expect(classifyStatus(null)).toBe("MISSING");
  });
});

describe("BOM, pemisah koma / titik koma / tab, akhir baris, dan baris judul laporan di atas tabel", () => {
  const cases: [string, string][] = [
    ["BOM + koma + CRLF", "\uFEFFOrder ID,Transaction ID,Gross Amount,Status\r\nA1,t1,1000,settlement\r\n"],
    ["titik koma dan nominal berformat Indonesia", "Order ID;Transaction ID;Gross Amount;Status\nA1;t1;1.000;settlement\n"],
    ["tab", "Order ID\tTransaction ID\tGross Amount\tStatus\nA1\tt1\t1000\tsettlement\n"],
    ["BOM + titik koma + dua baris judul laporan di atas tabel", "\uFEFFLaporan Settlement;;;\nPeriode;Jan 2027;;\nOrder ID;Transaction ID;Gross Amount;Status\nA1;t1;1000;settlement\n"],
  ];
  it.each(cases)("%s → satu baris sah: A1 / settlement / status terdeteksi", (_name, text) => {
    const p = parseSettlementCsv(text);
    expect(p.ok).toBe(true);
    if (!p.ok) return;
    expect(p.rows).toHaveLength(1);
    expect(p.rows[0]).toMatchObject({ orderId: "A1", transactionId: "t1", grossAmount: 1000, statusText: "settlement", statusColumn: true });
    expect(judgeRow(exp, p.rows[0]!).ok).toBe(true);
  });

  it("sel status kosong di berkas titik koma + BOM + judul laporan → SELISIH STATUS_TIDAK_DIKENAL; baris di atasnya tetap sah", () => {
    const p = parseSettlementCsv("\uFEFFLaporan;;;\nOrder ID;Transaction ID;Gross Amount;Status\nA1;t1;1000;settlement\nA2;t2;1000;\n");
    expect(p.ok).toBe(true);
    if (!p.ok) return;
    const verdict = (r: (typeof p.rows)[number]) => judgeRow({ ...exp, midtransOrderId: r.orderId, midtransTransactionId: r.transactionId! }, r);
    expect(verdict(p.rows[0]!).ok).toBe(true);
    expect(verdict(p.rows[1]!)).toMatchObject({ ok: false, reason: "STATUS_TIDAK_DIKENAL" });
  });
});
