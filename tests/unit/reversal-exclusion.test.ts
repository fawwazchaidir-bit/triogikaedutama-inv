import { describe, expect, it } from "vitest";
import { reversalIsExcluded, reversalNeedsReview, type ReversalFacts } from "@/lib/accounting/reversal";
import { accountBalance, buildCashFlow, buildIncomeStatement, buildAccountLedger, type StmtAccount, type StmtData } from "@/lib/accounting/statements";
import { deriveLines, trialBalance, type GlInput } from "@/lib/accounting/ledger";
import { COA_SEED } from "@/lib/accounting/coa-seed";

/** Aturan pembalik atas pembayaran pra-saldo-awal — fungsi murni; angka dihitung tangan. */
const F = (over: Partial<ReversalFacts> = {}): ReversalFacts => ({
  kind: null, originalDate: "2026-11-08", originalAccountId: "bni", reversalDate: "2026-11-11", reversalAccountId: "bni", openingDate: "2026-11-09", ...over,
});

describe("reversalNeedsReview / reversalIsExcluded", () => {
  it("asli SEBELUM saldo awal & pembalik pada/sesudahnya → perlu diputuskan; dilewati HANYA bila keputusan berlaku = salah catat", () => {
    expect(reversalNeedsReview(F())).toBe(true);
    expect(reversalIsExcluded(F({ kind: null }))).toBe(false); // belum diputuskan → tetap dihitung (tidak ada perubahan diam-diam)
    expect(reversalIsExcluded(F({ kind: "MONEY_MOVED" }))).toBe(false); // uang nyata → tetap dihitung
    expect(reversalIsExcluded(F({ kind: "RECORDING_ERROR" }))).toBe(true);
  });
  it("tidak berlaku bila asli dihitung buku, asli tepat pada saldo awal, pembalik juga sebelum saldo awal, akun berbeda/tanpa akun, atau saldo awal tak dikenal", () => {
    for (const o of [{ originalDate: "2026-11-09" }, { originalDate: "2026-11-10" }, { reversalDate: "2026-11-08" }, { originalAccountId: null, reversalAccountId: null }, { reversalAccountId: "mandiri" }, { openingDate: null }]) {
      expect(reversalNeedsReview(F(o)), JSON.stringify(o)).toBe(false);
      expect(reversalIsExcluded(F({ ...o, kind: "RECORDING_ERROR" })), JSON.stringify(o)).toBe(false); // keputusan lama tidak berlaku lagi bila saldo awal berubah
    }
  });
});

const bni: StmtAccount = { id: "bni", name: "BNI", kind: "BANK", openingBalance: 10_000_000, openingDate: "2026-11-09" };
const data = (excluded: boolean): StmtData => ({
  accounts: [bni],
  payments: [
    { date: "2026-11-08", amount: 19_500_000, withholding: 0, vat: 0, accountId: "bni" }, // asli salah tanggal → dilewati (sebelum saldo awal)
    { date: "2026-11-11", amount: -19_500_000, withholding: 0, vat: 0, accountId: "bni", ...(excluded ? { excluded: true } : {}) }, // pembalik
    { date: "2026-11-09", amount: 19_500_000, withholding: 0, vat: 0, accountId: "bni" }, // penerimaan nyata
  ],
  entries: [], transfers: [],
});

describe("penghitung laporan mengikuti himpunan yang sama", () => {
  it("saldo akun: tanpa keputusan pembalik −19,5jt dihitung (10jt); salah catat → 29,5jt = bank", () => {
    expect(accountBalance(bni, data(false), "2026-11-11")).toBe(10_000_000); // 10 + 19,5 − 19,5
    expect(accountBalance(bni, data(true), "2026-11-11")).toBe(29_500_000); // 10 + 19,5
    expect(accountBalance(bni, data(true), "2026-11-09")).toBe(29_500_000);
  });
  it("laba rugi: pendapatan 19,5jt (bukan 0) setelah pembalik dilewati", () => {
    expect(buildIncomeStatement(data(false), "2026-11-09", "2026-11-12").revenue).toBe(0);
    expect(buildIncomeStatement(data(true), "2026-11-09", "2026-11-12").revenue).toBe(19_500_000);
  });
  it("arus kas: pembalik dilewati masuk 'tidak masuk saldo' (sepasang dengan aslinya) dan saldo akhir = 29,5jt", () => {
    const cf = buildCashFlow(data(true), "2026-11-01", "2026-11-12");
    expect(cf.ending).toBe(29_500_000);
    expect(cf.operating.invoiceReceipts).toBe(19_500_000);
    expect(cf.notInBalances).toBe(0); // +19,5 (asli 8 Nov) − 19,5 (pembalik dilewati) — keduanya di luar saldo
    expect(buildCashFlow(data(false), "2026-11-01", "2026-11-12").ending).toBe(10_000_000);
  });
  it("buku kas akun: baris yang dilewati tidak ikut (dimuat service); saldo berjalan mengikuti", () => {
    const rows = buildAccountLedger(bni, [{ date: "2026-11-09", order: "a", kind: "INVOICE_PAYMENT", description: "Pembayaran", signed: 19_500_000, ref: "x" }], "2026-11-09", "2026-11-12");
    expect(rows.closing).toBe(29_500_000);
  });
  it("buku besar: pembalik dilewati tidak diposting; neraca saldo seimbang dan kas = 29,5jt", () => {
    const coa = COA_SEED.map((a, i) => ({ id: `coa-${i}`, code: a.code, name: a.name, type: a.type }));
    const id = (c: string) => coa.find((a) => a.code === c)!.id;
    const gl = (excluded: boolean): GlInput => ({
      coa, accounts: [{ ...bni, coaAccountId: id("1-1200") }],
      payments: data(excluded).payments.map((p, i) => ({ id: `p${i}`, createdAt: `2026-11-1${i}`, label: "inv", ...p })),
      entries: [], transfers: [], manual: [],
    });
    const tbOf = (excluded: boolean) => trialBalance(deriveLines(gl(excluded)), coa, "2026-11-12");
    const cash = (excluded: boolean) => tbOf(excluded).rows.find((r) => r.code === "1-1200")!.net;
    expect(cash(false)).toBe(10_000_000);
    expect(cash(true)).toBe(29_500_000);
    expect(tbOf(true).balanced).toBe(true);
    expect(tbOf(false).balanced).toBe(true);
  });
});
