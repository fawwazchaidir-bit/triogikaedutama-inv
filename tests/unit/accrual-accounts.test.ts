import { describe, expect, it } from "vitest";
import {
  ACCRUAL_ONLY_CODES, ACCRUAL_START_DATE_DEFAULT, SUBLEDGER_CODES_FROM_ACCRUAL_START, cashEntryCounterBlock, cashJournalAccountBlock,
} from "@/lib/accounting/accrual/accounts";
import { ACCRUAL_MATERIALITY } from "@/lib/accounting/limits";
import { COA_SEED } from "@/lib/accounting/coa-seed";
import { RESERVED_JOURNAL_CODES } from "@/lib/accounting/ledger";

/** Buku akrual WP-01: konstanta keputusan pimpinan & aturan murni pagar buku kas (docs/RENCANA-AKRUAL.md §1, §4). */
describe("konstanta keputusan pimpinan", () => {
  it("K-1 mulai 2027-01-01; K-7 materialitas Rp500.000", () => {
    expect(ACCRUAL_START_DATE_DEFAULT).toBe("2027-01-01");
    expect(ACCRUAL_MATERIALITY).toBe(500_000);
  });
  it("akun khusus akrual = enam akun §4; semuanya ada di bagan akun usulan, tidak tumpang tindih dengan akun cadangan lama", () => {
    expect([...ACCRUAL_ONLY_CODES].sort()).toEqual(["1-1310", "1-1500", "2-1300", "2-1310", "2-1400", "4-1900"]);
    expect([...SUBLEDGER_CODES_FROM_ACCRUAL_START].sort()).toEqual(["1-1300", "2-1100"]);
    for (const code of [...ACCRUAL_ONLY_CODES, ...SUBLEDGER_CODES_FROM_ACCRUAL_START]) {
      expect(COA_SEED.find((a) => a.code === code), code).toMatchObject({ isSystem: true, manualEntry: false, section: "OPERASI" });
      expect(RESERVED_JOURNAL_CODES).not.toContain(code);
    }
    // 4-1900 berkode 4-1xxx → glIncome menampilkannya di pendapatan usaha (saldo debit = pengurang), tanpa perubahan glIncome
    expect("4-1900".startsWith("4-1")).toBe(true);
  });
});

describe("cashJournalAccountBlock", () => {
  const S = "2027-01-01";
  it("akun khusus akrual ditolak pada tanggal berapa pun, juga saat buku akrual belum aktif", () => {
    for (const code of ACCRUAL_ONLY_CODES) {
      for (const [date, start] of [["2026-05-01", S], ["2027-03-01", S], ["2026-05-01", null]] as const) {
        expect(cashJournalAccountBlock(code, date, start), `${code} ${date} ${start}`).toMatch(new RegExp(`akun ${code} khusus buku akrual`));
      }
    }
  });
  it("1-1300/2-1100: boleh sebelum tanggal mulai, ditolak tepat pada & sesudahnya; tanpa tanggal mulai selalu boleh", () => {
    for (const code of SUBLEDGER_CODES_FROM_ACCRUAL_START) {
      expect(cashJournalAccountBlock(code, "2026-12-31", S)).toBeNull();
      expect(cashJournalAccountBlock(code, "2027-01-01", S)).toMatch(/dikelola otomatis oleh sub-buku .* mulai 2027-01-01/);
      expect(cashJournalAccountBlock(code, "2028-06-30", S)).not.toBeNull();
      expect(cashJournalAccountBlock(code, "2030-01-01", null)).toBeNull();
    }
    expect(cashJournalAccountBlock("1-1300", "2027-01-01", S)).toMatch(/invoice/);
    expect(cashJournalAccountBlock("2-1100", "2027-01-01", S)).toMatch(/tagihan pemasok/);
  });
  it("akun lain tidak terpengaruh", () => {
    for (const code of ["1-1400", "1-1410", "1-2100", "2-1200", "2-1210", "2-2100", "3-2100", "4-2100", "6-2000", "7-1100"]) {
      expect(cashJournalAccountBlock(code, "2027-02-01", S), code).toBeNull();
    }
  });
});

describe("cashEntryCounterBlock", () => {
  it("hanya akun khusus akrual yang ditolak sebagai akun lawan entri kas", () => {
    for (const code of ACCRUAL_ONLY_CODES) expect(cashEntryCounterBlock(code)).toMatch(new RegExp(`Akun ${code} khusus buku akrual`));
    for (const code of ["2-1210", "2-1230", "6-1100", "4-2100", "1-2100", "1-1300", "2-1100"]) expect(cashEntryCounterBlock(code), code).toBeNull();
  });
});
