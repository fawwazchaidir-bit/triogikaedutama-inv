/**
 * Fuzz `lms-sales` dengan penghitung independen: penjualan acak (bundel, diskon, perpanjangan, kiriman ulang, konflik, data rusak) lalu buku diperiksa
 * terhadap hitungan yang ditulis ulang di sini dari aturan (bukan dari mesin): jumlah kwitansi, urutan nomor, uang di akun penampung, pendapatan diakui
 * per akhir bulan, dan invarian akrual.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { prisma } from "@/server/db";
import { loadAccrualGl } from "@/server/services/accrual-ledger";
import { checkRunningAccrualBook } from "@/server/services/accrual-integrity";
import { loadGl } from "@/server/services/finance-ledger";
import { PRODUCT_CODES, fixtureBody, send, setNow, setupLms, type LmsBody, type LmsEnv, type LmsItem } from "../helpers/lms-sales";

let env: LmsEnv;
beforeEach(async () => { env = await setupLms(); setNow("2027-05-01T09:00:00+07:00"); });
afterEach(() => { vi.useRealTimers(); });

/** mulberry32: acak yang dapat diulang. */
function rng(seed: number) {
  let a = seed;
  return (min: number, max: number) => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return min + Math.floor((((t ^ (t >>> 14)) >>> 0) / 4294967296) * (max - min + 1));
  };
}

// ── Penghitung independen: hari dihitung sebagai nomor hari sejak epoch ──
const DAY = 86_400_000;
const dayNo = (iso: string) => Date.parse(`${iso}T00:00:00Z`) / DAY;
const isoOf = (n: number) => new Date(n * DAY).toISOString().slice(0, 10);
const lastDayOfMonth = (n: number) => {
  const d = new Date(n * DAY);
  return Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 0) / DAY;
};
/** Pendapatan diakui sampai `upTo` untuk satu baris: porsi hari ≤ tanggal terbit saat terbit, lalu per akhir bulan dari SISA; segmen terakhir = sisa. */
function recognized(amount: number, issued: number, start: number, end: number, upTo: number): number {
  if (upTo < issued) return 0;
  let left = BigInt(amount);
  let next = start;
  if (start <= issued) {
    left -= (left * BigInt(issued - start + 1)) / BigInt(end - start + 1);
    next = issued + 1;
  }
  while (next <= end && left > 0n) {
    const segEnd = Math.min(end, lastDayOfMonth(next));
    if (segEnd > upTo) break;
    left -= segEnd === end ? left : (left * BigInt(segEnd - next + 1)) / BigInt(end - next + 1);
    next = segEnd + 1;
  }
  return amount - Number(left);
}

interface Accepted { id: number; body: LmsBody; paidDate: string }

function randomSale(r: ReturnType<typeof rng>, id: number): { body: LmsBody; paidDate: string } {
  const paid = dayNo("2027-01-02") + r(0, 85);
  const paidDate = isoOf(paid);
  const items: LmsItem[] = Array.from({ length: r(1, 4) }, () => {
    const list = r(1, 3_000_000);
    const discount = r(0, 3) === 0 ? r(0, list - 1) : 0;
    const start = paid + (r(0, 4) === 0 ? r(1, 30) : 0); // sesekali perpanjangan: akses mulai sesudah bayar
    return {
      product_code: PRODUCT_CODES[r(0, PRODUCT_CODES.length - 1)]!, lms_course_id: r(1, 99), title: `Kelas ${r(1, 9)}`,
      list_price: list, discount, net_amount: list - discount,
      access_start: `${isoOf(start)}T10:00:00+07:00`, access_end: `${isoOf(start + r(1, 366))}T10:00:00+07:00`,
    };
  });
  const body: LmsBody = {
    ...fixtureBody("C01"), lms_transaction_id: id, order_id: `FZ-${id}`, midtrans_transaction_id: r(0, 9) === 0 ? null : `mt-${id}`,
    paid_at: `${paidDate}T10:00:00+07:00`, payment_method: ["qris", "bank_transfer", "manual", "aneh"][r(0, 3)]!,
    gross_amount: items.reduce((s, i) => s + i.net_amount, 0), buyer: { name: `P ${id}`, email: `fz${r(1, 12)}@contoh.id` }, items,
  };
  return { body, paidDate };
}

describe.each([11, 2027])("fuzz benih %i", (seed) => {
  it("buku cocok dengan hitungan independen", async () => {
    const r = rng(seed);
    const accepted: Accepted[] = [];
    for (let n = 1; n <= 45; n++) {
      const kind = r(0, 9);
      if (kind === 0 && accepted.length > 0) {
        const prev = accepted[r(0, accepted.length - 1)]!;
        expect((await send(env, prev.body, `lms-tx:${prev.id}:r${n}`)).status).toBe(200);
        continue;
      }
      if (kind === 1 && accepted.length > 0) {
        const prev = accepted[r(0, accepted.length - 1)]!;
        expect((await send(env, { ...prev.body, order_id: `${prev.body.order_id}-x` }, `lms-tx:${prev.id}:r${n}`)).status).toBe(409);
        continue;
      }
      const sale = randomSale(r, 1000 + n);
      if (kind === 2) {
        const broken = structuredClone(sale.body);
        if (r(0, 1) === 0) broken.gross_amount += 1; else broken.items[0]!.product_code = "EL-ASING";
        expect((await send(env, broken)).status).toBe(422);
        continue;
      }
      const res = await send(env, sale.body);
      expect(res.error).toBeUndefined();
      expect(res.status).toBe(201);
      accepted.push({ id: sale.body.lms_transaction_id, ...sale });
    }
    expect(accepted.length).toBeGreaterThan(20);
    const money = accepted.reduce((s, a) => s + a.body.gross_amount, 0);

    const [sql] = await prisma.$queryRaw<{ invoices: bigint; paid: bigint; open: bigint; numbers: bigint; top: number; mismatched: bigint }[]>`
      SELECT count(*) AS invoices, sum(p.amount)::bigint AS paid, count(*) FILTER (WHERE i."balanceAmount" <> 0 OR i."paymentStatus" <> 'PAID') AS open,
             count(DISTINCT i.number) AS numbers, max(right(i.number, 6)::int) AS top,
             count(*) FILTER (WHERE i."totalAmount" <> (SELECT sum(t."netAmount") FROM invoice_items t WHERE t."invoiceId" = i.id)) AS mismatched
        FROM invoices i JOIN payments p ON p."invoiceId" = i.id WHERE i."externalSource" = 'lms-sales'`;
    const n = accepted.length;
    expect({ ...sql, invoices: Number(sql!.invoices), paid: Number(sql!.paid), open: Number(sql!.open), numbers: Number(sql!.numbers), mismatched: Number(sql!.mismatched) })
      .toEqual({ invoices: n, paid: money, open: 0, numbers: n, top: n, mismatched: 0 });

    const sumOf = (lines: { accountId: string; date: string; debit: number; credit: number }[], ids: Set<string>, upTo: string) =>
      lines.filter((l) => ids.has(l.accountId) && l.date <= upTo).reduce((s, l) => s + l.debit - l.credit, 0);
    for (const upTo of ["2027-01-31", "2027-02-28", "2027-03-31", "2027-04-30"]) {
      const paidBy = accepted.filter((a) => a.paidDate <= upTo);
      const billed = paidBy.reduce((s, a) => s + a.body.gross_amount, 0);
      const earned = paidBy.reduce((s, a) => s + a.body.items.reduce((t, i) => {
        const start = dayNo(i.access_start!.slice(0, 10)), end = dayNo(i.access_end!.slice(0, 10)) - 1;
        return t + recognized(i.net_amount, dayNo(a.paidDate), start, end, dayNo(upTo));
      }, 0), 0);
      const accrual = await loadAccrualGl(upTo);
      const ids = (test: (code: string) => boolean) => new Set(accrual.coa.filter((c) => test(c.code)).map((c) => c.id));
      expect({ upTo, revenue: -sumOf(accrual.lines, ids((c) => c.startsWith("4-")), upTo) }).toEqual({ upTo, revenue: earned });
      expect({ upTo, deferred: -sumOf(accrual.lines, ids((c) => c === "2-1300"), upTo) }).toEqual({ upTo, deferred: billed - earned });
      expect({ upTo, clearing: sumOf(accrual.lines, ids((c) => c === "1-1210"), upTo) }).toEqual({ upTo, clearing: billed });
      const cash = await loadGl(upTo);
      const clearingCash = new Set(cash.coa.filter((c) => c.code === "1-1210").map((c) => c.id));
      expect({ upTo, cashBook: sumOf(cash.lines, clearingCash, upTo) }).toEqual({ upTo, cashBook: billed });
    }
    expect(await checkRunningAccrualBook("2027-05-01")).toMatchObject({ errors: [], diagnostics: [], r10aLeaks: [], r10aListMismatch: [] });
  }, 180_000);
});
