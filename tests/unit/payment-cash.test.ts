import { describe, expect, it } from "vitest";
import {
  PAYMENT_BOOK_STATUS_LABEL, addToPaymentCashSummary, classifyPaymentForBook, emptyPaymentCashSummary, isCountedAsCash, notCountedTotal, summarizePaymentCash,
  type PaymentBookStatus,
} from "@/lib/accounting/payment-cash";
import { buildCashFlow, type StmtData } from "@/lib/accounting/statements";

const OPEN = new Map([["bni", "2026-11-10"], ["kas", "2026-01-01"]]);

describe("klasifikasi pembayaran invoice terhadap buku", () => {
  it("tabel kebenaran: dihitung hanya bila berakun dikenal, pada/sesudah saldo awal akunnya, dan bukan pembalikan salah catat yang dilewati", () => {
    const c = (date: string, accountId: string | null, excluded?: boolean) => classifyPaymentForBook({ date, accountId, ...(excluded ? { excluded } : {}) }, OPEN);
    expect(c("2026-11-10", "bni")).toBe("COUNTED");                 // tepat pada tanggal saldo awal → dihitung
    expect(c("2026-11-12", "bni")).toBe("COUNTED");
    expect(c("2026-11-09", "bni")).toBe("BEFORE_OPENING");          // sehari sebelum saldo awal
    expect(c("2026-11-09", "kas")).toBe("COUNTED");                 // akun lain punya saldo awal berbeda
    expect(c("2026-11-12", null)).toBe("NO_ACCOUNT");
    expect(c("2026-11-12", "akun-hantu")).toBe("NO_ACCOUNT");       // akun tak dikenal tidak dapat dihitung di saldo mana pun
    expect(c("2026-11-12", "bni", true)).toBe("SKIPPED_REVERSAL");  // pembalikan salah catat
    expect(c("2026-11-09", null, true)).toBe("SKIPPED_REVERSAL");   // dilewati lebih dulu daripada sebab lain
    expect(isCountedAsCash({ date: "2026-11-10", accountId: "bni" }, OPEN)).toBe(true);
    expect(isCountedAsCash({ date: "2026-11-09", accountId: "bni" }, OPEN)).toBe(false);
  });

  it("setiap status punya label bahasa Indonesia yang berbeda (dipakai di kolom 'Di Buku Kas')", () => {
    const labels = Object.values(PAYMENT_BOOK_STATUS_LABEL);
    expect(new Set(labels).size).toBe(4);
    expect(PAYMENT_BOOK_STATUS_LABEL.COUNTED).toBe("Dihitung sebagai kas");
  });
});

describe("ringkasan: riwayat vs dihitung sebagai kas", () => {
  it("contoh invoice 01151 (9–12 Nov): neto riwayat Rp0, tetapi buku menghitung +Rp19.500.000", () => {
    // P9 (sebelum saldo awal) +19,5jt ; P10 dihitung +19,5jt ; R11 salah catat −19,5jt (dilewati) ; R12 salah catat −19,5jt (dilewati)
    const s = summarizePaymentCash([
      { amount: 19_500_000, status: "BEFORE_OPENING" }, { amount: 19_500_000, status: "COUNTED" },
      { amount: -19_500_000, status: "SKIPPED_REVERSAL" }, { amount: -19_500_000, status: "SKIPPED_REVERSAL" },
    ]);
    expect(s.history).toBe(0);
    expect(s.counted).toEqual({ count: 1, amount: 19_500_000 });
    expect(s.notCounted.BEFORE_OPENING).toEqual({ count: 1, amount: 19_500_000 });
    expect(s.notCounted.SKIPPED_REVERSAL).toEqual({ count: 2, amount: -39_000_000 });
    expect(s.notCounted.NO_ACCOUNT).toEqual({ count: 0, amount: 0 });
    expect(s.difference).toBe(-19_500_000);
  });

  it("tanpa selisih bila semua baris dihitung (refund dan pembalikan biasa mengurangi kedua angka sama besar)", () => {
    const s = summarizePaymentCash([{ amount: 10_000_000, status: "COUNTED" }, { amount: -3_000_000, status: "COUNTED" }, { amount: 3_000_000, status: "COUNTED" }]);
    expect(s.history).toBe(10_000_000);
    expect(s.counted.amount).toBe(10_000_000);
    expect(s.difference).toBe(0);
    expect(notCountedTotal(s)).toBe(0);
  });

  it("IDENTITAS (acak, 300 kumpulan): riwayat = dihitung + Σ tidak dihitung; selisih = riwayat − dihitung; penambahan bertahap = sekaligus", () => {
    let seed = 20261113;
    const rnd = () => (seed = (seed * 1_103_515_245 + 12_345) % 2_147_483_648) / 2_147_483_648;
    const statuses: PaymentBookStatus[] = ["COUNTED", "BEFORE_OPENING", "NO_ACCOUNT", "SKIPPED_REVERSAL"];
    for (let k = 0; k < 300; k++) {
      const items = Array.from({ length: Math.floor(rnd() * 25) }, () => ({ amount: Math.round((rnd() - 0.4) * 50_000_000), status: statuses[Math.floor(rnd() * 4)]! }));
      const s = summarizePaymentCash(items);
      expect(s.history).toBe(items.reduce((a, i) => a + i.amount, 0));
      expect(s.history).toBe(s.counted.amount + notCountedTotal(s));
      expect(s.difference).toBe(s.history - s.counted.amount);
      expect(s.counted.count + Object.values(s.notCounted).reduce((a, b) => a + b.count, 0)).toBe(items.length);
      const inc = emptyPaymentCashSummary();
      for (const i of items) addToPaymentCashSummary(inc, i.amount, i.status);
      expect(inc).toEqual(s);
    }
  });
});

describe("satu definisi dengan Arus Kas (buildCashFlow)", () => {
  it("untuk data acak: 'Penerimaan dari invoice' = dihitung sebagai kas, dan 'tidak masuk saldo' = Σ yang tidak dihitung, pada rentang yang sama", () => {
    let seed = 7;
    const rnd = () => (seed = (seed * 48_271) % 2_147_483_647) / 2_147_483_647;
    const day = (n: number) => new Date(Date.UTC(2026, 10, 1) + n * 86_400_000).toISOString().slice(0, 10);
    for (let k = 0; k < 200; k++) {
      const accounts = [
        { id: "a", name: "A", kind: "BANK" as const, openingBalance: 1_000_000, openingDate: day(Math.floor(rnd() * 12)) },
        { id: "b", name: "B", kind: "KAS" as const, openingBalance: 0, openingDate: day(Math.floor(rnd() * 12)) },
      ];
      const payments = Array.from({ length: 30 }, () => {
        const accountId = rnd() < 0.15 ? null : rnd() < 0.5 ? "a" : "b";
        return { date: day(Math.floor(rnd() * 20)), amount: Math.round((rnd() - 0.35) * 5_000_000), withholding: 0, vat: 0, accountId, ...(rnd() < 0.1 ? { excluded: true } : {}) };
      });
      const data: StmtData = { accounts, payments, entries: [], transfers: [] };
      const from = day(Math.floor(rnd() * 6)), to = day(12 + Math.floor(rnd() * 8));
      const openings = new Map(accounts.map((a) => [a.id, a.openingDate]));
      const inRange = payments.filter((p) => p.date >= from && p.date <= to);
      const s = summarizePaymentCash(inRange.map((p) => ({ amount: p.amount, status: classifyPaymentForBook(p, openings) })));
      const cf = buildCashFlow(data, from, to);
      expect(cf.operating.invoiceReceipts).toBe(s.counted.amount);
      expect(cf.notInBalances).toBe(notCountedTotal(s));
      expect(cf.operating.invoiceReceipts + cf.notInBalances).toBe(s.history);
    }
  });
});
