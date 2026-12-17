import { describe, expect, it } from "vitest";
import { deriveAccrual } from "@/lib/accounting/accrual/derive";
import { asGlLines } from "@/lib/accounting/accrual/types";
import { groupJournals } from "@/lib/accounting/ledger";
import { scenario } from "../helpers/accrual-scenario";

/**
 * P2 C-08: beberapa posting pengakuan pendapatan / amortisasi prabayar pada hari yang sama untuk sumber yang sama tidak lagi tergabung menjadi satu
 * jurnal di Buku Jurnal (deskripsi hanya yang pertama). Posting pertama hari itu tetap `X@tanggal`; berikutnya diberi akhiran fase (`#jadwal`,
 * `#nk-batal`, `#segmen`) / urutan (`#2`). Total per akun tidak berubah.
 */
const SEEDS = Array.from({ length: 120 }, (_, i) => i + 1);

describe("C-08 sourceId per fase", () => {
  it("setiap jurnal REVENUE_RECOGNITION / PREPAID_AMORTIZATION di Buku Jurnal berasal dari SATU posting (satu deskripsi, satu tanggal)", () => {
    let suffixed = 0;
    for (const seed of SEEDS) {
      const r = deriveAccrual(scenario(seed), { diagnose: true });
      const lines = asGlLines(r.lines).filter((l) => l.source === "REVENUE_RECOGNITION" || l.source === "PREPAID_AMORTIZATION");
      for (const j of groupJournals(lines)) {
        const own = lines.filter((l) => l.source === j.source && l.sourceId === j.sourceId);
        expect(new Set(own.map((l) => l.description)).size, `${seed} ${j.key}`).toBe(1);
        expect(new Set(own.map((l) => l.date)).size, `${seed} ${j.key}`).toBe(1);
        const debit = own.reduce((s, l) => s + l.debit, 0), credit = own.reduce((s, l) => s + l.credit, 0);
        expect(debit, `${seed} ${j.key} seimbang`).toBe(credit);
      }
      for (const l of lines) {
        if (l.sourceId.includes("#")) {
          suffixed++;
          const base = l.sourceId.slice(0, l.sourceId.indexOf("#"));
          expect(lines.some((x) => x.sourceId === base && x.date === l.date), `${seed}: ${l.sourceId} tanpa posting pertama`).toBe(true);
          expect(l.sourceId).toMatch(/#(jadwal|nk-batal|segmen|\d+)$/);
        }
      }
    }
    expect(suffixed).toBeGreaterThan(0); // jalur tabrakan benar-benar teruji oleh skenario acak
  });
});
