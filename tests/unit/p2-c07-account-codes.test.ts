import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import * as accounts from "@/lib/accounting/accrual/accounts";
import * as opening from "@/lib/accounting/accrual/opening";
import * as bridge from "@/lib/accounting/accrual/bridge";

/**
 * P2 C-07: kode akun sub-buku akrual hanya didefinisikan di `accrual/accounts.ts` (satu sumber); mesin inti tidak bergantung pada modul laporan
 * (bridge.ts). Pemindai hanya menangkap literal string yang isinya PERSIS sebuah kode akun (pesan seperti `piutang 1-1300: …` tidak terkena).
 */
const ROOT = path.resolve(__dirname, "../..");
const ACCRUAL_DIR = path.join(ROOT, "src/lib/accounting/accrual");
const CODE_LITERAL = /(["'`])(1-1300|1-1310|1-1410|1-1500|2-1100|2-1300|2-1310|2-1400|4-1900|3-2100)\1/;
const files = [
  ...readdirSync(ACCRUAL_DIR).filter((f) => f.endsWith(".ts") && f !== "accounts.ts").map((f) => path.join(ACCRUAL_DIR, f)),
  ...["src/server/services/prepaid.ts", "src/server/services/accrual-opening.ts", "src/server/services/accrual-ledger.ts", "src/components/accrual-journal-forms.tsx"].map((f) => path.join(ROOT, f)),
];

describe("C-07 kode akun terpusat", () => {
  it("tidak ada literal kode akun sub-buku di luar accounts.ts", () => {
    const hits = files.flatMap((f) => readFileSync(f, "utf8").split("\n").map((l, i) => ({ f: path.relative(ROOT, f), i: i + 1, l }))
      .filter(({ l }) => !/^\s*(\/\/|\*)/.test(l) && CODE_LITERAL.test(l)));
    expect(hits.map((h) => `${h.f}:${h.i}`)).toEqual([]);
  });
  it("mesin inti (derive.ts) tidak mengimpor modul laporan bridge.ts", () => {
    expect(readFileSync(path.join(ACCRUAL_DIR, "derive.ts"), "utf8")).not.toMatch(/from "\.\/bridge"/);
  });
  it("nilai kode & re-ekspor kompatibel", () => {
    expect([accounts.CODE_RECEIVABLE, accounts.CODE_PAYABLE, accounts.CODE_VAT_IN]).toEqual(["1-1300", "2-1100", "1-1410"]);
    expect([opening.CODE_RECEIVABLE, opening.CODE_PAYABLE, bridge.CODE_VAT_IN]).toEqual(["1-1300", "2-1100", "1-1410"]);
    expect(accounts.SUBLEDGER_CODES_FROM_ACCRUAL_START).toEqual(["1-1300", "2-1100"]);
    expect(accounts.ACCRUAL_ONLY_CODES).not.toContain("1-1300");
  });
});
