import { describe, expect, it } from "vitest";
import { deriveAccrual, type AccrualResult } from "@/lib/accounting/accrual/derive";
import { checkProfitBridge } from "@/lib/accounting/accrual/invariants";
import { atIssue, base, id, invoice, payment } from "../helpers/accrual";

/**
 * R6-B8 (audit PR #6 A-16): ekspektasi PPN R3c (`legVat`) di pemeriksa jembatan laba diturunkan dari baris saldo awal b1
 * (`opening.receivable.rows[].vatSettled` — PPN yang sudah dikeluarkan dari "PPN belum dibayar"), bukan salinan predikat mesin
 * `vatSettledInOpening`. Maka: bila mesin salah memutuskan kaki PPN (mis. predikatnya dimutasi), pemeriksa GAGAL; bila b1 berubah, ekspektasi ikut.
 * Skenario B-11 H2 (#89): lunas 8 Nov sebelum saldo awal BNI (9 Nov), dibalik salah catat 11 Nov ≥ S → R3c 3-2100 = −2.220.000 − (−220.000).
 */
const S = "2026-11-10", TO = "2026-11-30";
const inv = invoice({ id: "X", date: "2026-11-02", tax: 220_000, cancel: "2026-11-20", lines: [{ net: 2_000_000, plans: [atIssue()] }] });
const x8 = payment("X", "2026-11-08", 2_220_000, { id: "x8", vat: 220_000, accountId: "bni" });
const x11 = payment("X", "2026-11-11", -2_220_000, { id: "x11", vat: -220_000, accountId: "bni", excluded: true });
const bni = { id: "bni", name: "BNI", kind: "BANK" as const, openingBalance: 0, openingDate: "2026-11-09", coaAccountId: id("1-1120") };
const input = base({ startDate: S, accounts: [...base().accounts, bni], invoices: [inv], payments: [x8, x11] });
const r = deriveAccrual(input, { diagnose: true });
const r3c = (res: AccrualResult) => checkProfitBridge(input, res, S, TO).map((x) => x.message).filter((m) => /koreksi saldo awal R3c/.test(m));
const msg = (book: number, expected: number) => `koreksi saldo awal R3c 3-2100 ${S}…${TO}: buku akrual ${book} ≠ Σ pembayaran yang tidak dibukukan buku kas ${expected} (− PPN kaki R3c, #89)`;

/** Hasil mesin dengan kaki PPN pembalik x11 dihapus (seolah predikat mesin memutuskan "PPN tidak selesai di saldo awal"). */
function withoutVatLeg(res: AccrualResult): AccrualResult {
  const vat = id("2-1210"), equity = id("3-2100");
  const lines = res.lines.filter((l) => !(l.source === "INVOICE_PAYMENT" && l.sourceId === "x11" && l.accountId === vat))
    .map((l) => (l.source === "INVOICE_PAYMENT" && l.sourceId === "x11" && l.accountId === equity ? { ...l, credit: l.credit + 220_000 } : l));
  return { ...res, lines };
}

describe("R6-B8 — ekspektasi PPN R3c dari baris saldo awal b1", () => {
  it("masukan asli: b1 mencatat PPN selesai 220.000 untuk X dan jembatan bersih", () => {
    expect(r.opening.receivable.rows.find((x) => x.invoiceId === "X")).toMatchObject({ vatSettled: 220_000, vatUnpaid: 0 });
    expect(r3c(r)).toEqual([]);
  });

  it("mesin menghapus kaki PPN (predikat mesin keliru) → pemeriksa gagal: buku −2.220.000 ≠ ekspektasi −2.000.000", () => {
    expect(r3c(withoutVatLeg(r))).toEqual([msg(-2_220_000, -2_000_000)]);
  });

  it("ekspektasi mengikuti b1: PPN selesai di b1 hanya 100.000 → kaki PPN yang diharapkan dibatasi 100.000", () => {
    const rows = r.opening.receivable.rows.map((x) => (x.invoiceId === "X" ? { ...x, vatSettled: 100_000 } : x));
    const tampered = { ...r, opening: { ...r.opening, receivable: { ...r.opening.receivable, rows } } };
    expect(r3c(tampered)).toEqual([msg(-2_000_000, -2_120_000)]);
  });

  it("invoice tanpa baris b1 (mis. dikeluarkan dari saldo awal) → tanpa kaki PPN yang diharapkan", () => {
    const tampered = { ...r, opening: { ...r.opening, receivable: { ...r.opening.receivable, rows: [] } } };
    expect(r3c(tampered)).toEqual([msg(-2_000_000, -2_220_000)]);
  });

  it("akun pembalik tidak dikenal → tanpa kaki PPN yang diharapkan", () => {
    const ghost = { ...input, payments: [x8, { ...x11, accountId: "hantu" }] };
    expect(checkProfitBridge(ghost, r, S, TO).map((x) => x.message).filter((m) => /R3c/.test(m))).toEqual([msg(-2_000_000, -2_220_000)]);
  });

  it("PPN pembalik bertanda positif (data janggal) tidak dibatasi b1 → ekspektasi = s − PPN apa adanya", () => {
    const pos = { ...input, payments: [x8, { ...x11, vat: 50_000 }] };
    expect(checkProfitBridge(pos, r, S, TO).map((x) => x.message).filter((m) => /R3c/.test(m))).toEqual([msg(-2_000_000, -2_270_000)]);
  });

  it("beberapa pembalik: urut tanggal lalu waktu catat; total kaki PPN yang diharapkan tetap dibatasi PPN selesai di b1 (220.000)", () => {
    const extra = (pid: string, date: string, createdAt: string) => ({ ...x11, id: pid, date, createdAt, amount: -1_000_000, vat: -100_000 });
    const many = { ...input, payments: [x8, extra("e1", "2026-11-12", "2026-11-12T02:00:00.000Z"), x11, extra("e2", "2026-11-12", "2026-11-12T01:00:00.000Z"), extra("e3", "2026-11-11", x11.createdAt)] };
    expect(checkProfitBridge(many, r, S, TO).map((x) => x.message).filter((m) => /R3c/.test(m))).toEqual([msg(-2_000_000, -5_000_000)]);
  });

  it("pembalik pada akun yang dibuka sesudah S → tanpa kaki PPN yang diharapkan walau b1 mencatat PPN selesai", () => {
    const late = { ...input, accounts: input.accounts.map((a) => (a.id === "bni" ? { ...a, openingDate: "2026-11-15" } : a)) };
    expect(checkProfitBridge(late, r, S, TO).map((x) => x.message).filter((m) => /R3c/.test(m))).toEqual([msg(-2_000_000, -2_220_000)]);
  });
});
