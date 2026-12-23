import { beforeEach, describe, expect, it } from "vitest";

import { prisma } from "@/server/db";
import { resetDb, type Fixtures } from "../helpers/db";
import { setAccrualStart } from "../helpers/accrual-era";
import { D, GO_LIVE } from "../helpers/participant-payload";
import { settlementWorld } from "../helpers/settlement";
import { PAID_DATE, lmsSale, makeLmsCaller } from "../helpers/lms-payload";
import type { MachineCreds } from "../helpers/machine";
import type { Json } from "../helpers/participant-payload";
import { createApiClient } from "@/server/services/integration-clients";
import { createProduct } from "@/server/services/products";
import { getTrialBalance } from "@/server/services/finance-ledger";

/**
 * LMS-F8 lapis 3 — FUZZ dengan ORACLE INDEPENDEN. Generator ber-seed membuat penjualan acak (1–4 item, harga/diskon acak, nilai bersih/total kadang dirusak, masa akses
 * sah/kosong/terbalik/367 hari, kode produk dikenal/tak dikenal/kosong, pelunasan manual, capture tanpa accept, nominal di atas Rp5 jt). ORACLE menghitung hasil yang
 * diharapkan TANPA memakai kode produksi (aturan ditulis ulang dari kontrak LMS §3 + #136, urutan pemeriksaan sama dengan dokumentasi layanan): status, reason, total
 * invoice, baris (harga, diskon, periode program = tanggal bayar … +364 hari), lalu jumlah uang di akun penampung = Σ gross penjualan yang diterima.
 */
const SEEDS = [11, 2027, 4567];
const N = 30;

function rng(seed: number) {
  let s = seed >>> 0;
  return () => { s = (s + 0x6d2b79f5) >>> 0; let t = s; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
}
const day = (iso: string, n: number) => new Date(Date.parse(`${iso}T00:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);

type Access = "ok" | "null" | "reversed" | "long";
interface Case { p: Json; expect: { status: number; reason?: string; lines?: { code: string; list: number; disc: number }[]; gross: number } }

function makeCase(r: () => number): Case {
  const pick = <T,>(xs: T[]) => xs[Math.floor(r() * xs.length)]!;
  const n = 1 + Math.floor(r() * 4);
  const items = Array.from({ length: n }, () => {
    const list = Math.floor(r() * 2_000_000);
    const disc = Math.floor(r() * (list + 1) * 0.3);
    const code = r() < 0.08 ? "EL-TIDAK-ADA" : r() < 0.05 ? null : pick(["EL-PTOT-L4", "EL-PTOT-L5", "el-ptot-l4"]);
    const access: Access = r() < 0.06 ? pick(["null", "reversed", "long"] as Access[]) : "ok";
    const corrupt = r() < 0.05;
    return { code, list, disc, net: list - disc + (corrupt ? 1 : 0), access, corrupt };
  });
  const sum = items.reduce((a, i) => a + i.net, 0);
  const gross = r() < 0.05 ? sum + 7 : sum;
  const manual = r() < 0.05, noTrx = !manual && r() < 0.04, fraud = r() < 0.05;
  const end = (a: Access) => (a === "null" ? null : a === "reversed" ? `${day(PAID_DATE, -1)}T14:03:22+07:00` : a === "long" ? `${day(PAID_DATE, 367)}T14:03:22+07:00` : `${day(PAID_DATE, 365)}T14:03:22+07:00`);
  const p = lmsSale({
    gross_amount: gross,
    payment_method: manual ? "manual" : pick(["qris", "bank_transfer", "credit_card", "gopay"]),
    midtrans_transaction_id: manual || noTrx ? null : `mt-${Math.floor(r() * 1e9)}`,
    ...(fraud ? { transaction_status: "capture", fraud_status: pick(["challenge", "deny", null]) } : {}),
    items: items.map((i, k) => ({
      product_code: i.code, lms_course_id: 100 + k, title: `Kursus ${k + 1}`, list_price: i.list, discount: i.disc, net_amount: i.net,
      access_start: `${PAID_DATE}T14:03:22+07:00`, access_end: end(i.access),
    })),
  });

  // ── ORACLE (tanpa kode produksi) ──
  const rej = (reason: string): Case => ({ p, expect: { status: 422, reason, gross } });
  if (gross <= 0) return { p, expect: { status: 422, gross } }; // galat bentuk (Rp0 tidak dikirim LMS)
  if (fraud) return rej("FRAUD_NOT_ACCEPTED");
  if (manual || noTrx) return rej("MANUAL_PAYMENT_NOT_SUPPORTED");
  if (items.some((i) => i.corrupt || i.net < 0) || gross !== sum) return rej("AMOUNT_MISMATCH");
  if (gross > 5_000_000) return rej("AMOUNT_OVER_LIMIT");
  if (items.some((i) => i.access !== "ok")) return rej("ACCESS_PERIOD_INVALID");
  if (items.some((i) => i.code === null || i.code.toUpperCase() === "EL-TIDAK-ADA")) return rej("PRODUCT_CODE_UNKNOWN");
  return { p, expect: { status: 201, gross, lines: items.map((i) => ({ code: i.code!.toUpperCase(), list: i.list, disc: i.disc })) } };
}

let fx: Fixtures;
let lms: MachineCreds;

beforeEach(async () => {
  await resetDb();
  const w = await settlementWorld();
  fx = w.fx;
  const acct = (await prisma.cashAccount.findFirstOrThrow({ where: { name: "Midtrans (dalam penyelesaian)" } })).id;
  const { client, secret } = await createApiClient(fx.admin, { name: "LMS — penjualan checkout", scopes: ["lms-sales:write"], receivingCashAccountId: acct, goLiveDate: GO_LIVE, rateLimitPerMinute: 3000 });
  lms = { keyId: client.keyId, secret };
  for (const code of ["EL-PTOT-L4", "EL-PTOT-L5"]) {
    await createProduct(fx.finance, { code, name: `Kursus ${code}`, category: null, descriptionTemplate: "{name}", unit: "Akses", defaultPrice: 1, taxConfigId: null, isActive: true });
  }
  await setAccrualStart(D(45));
});

describe.each(SEEDS)("fuzz penerima lms-sales vs oracle (seed %i)", (seed) => {
  it(`${N} penjualan acak: status, reason, baris, periode, nomor berurutan, dan uang di akun penampung = Σ gross yang diterima`, async () => {
    const r = rng(seed);
    const post = makeLmsCaller(() => lms);
    let accepted = 0, acceptedGross = 0, boxed = 0;
    for (let i = 0; i < N; i++) {
      const c = makeCase(r);
      const res = await post(c.p);
      expect(res.status, `kasus ${i}: ${JSON.stringify(c.p)} → ${JSON.stringify(res.body)}`).toBe(c.expect.status);
      if (c.expect.reason) {
        expect(res.body.error?.reason, `kasus ${i}`).toBe(c.expect.reason);
        boxed++;
        continue;
      }
      if (c.expect.status !== 201) continue;
      accepted++; acceptedGross += c.expect.gross;
      const number = (res.body.data as { receipt_number: string }).receipt_number;
      expect(number).toBe(`KW-LMS-${PAID_DATE.slice(0, 4)}-${String(accepted).padStart(6, "0")}`);
      const inv = await prisma.invoice.findFirstOrThrow({ where: { number }, include: { items: { orderBy: { lineNo: "asc" } } } });
      expect(Number(inv.totalAmount), `kasus ${i}`).toBe(c.expect.gross);
      expect(inv.paymentStatus).toBe(c.expect.gross > 0 ? "PAID" : inv.paymentStatus);
      expect(inv.items.map((l) => ({ code: l.productCode, list: Number(l.unitPrice), disc: Number(l.discountAmount) }))).toEqual(c.expect.lines);
      for (const l of inv.items) {
        expect(l.programStart?.toISOString().slice(0, 10)).toBe(PAID_DATE);
        expect(l.programEnd?.toISOString().slice(0, 10)).toBe(day(PAID_DATE, 364));
      }
    }
    expect(accepted, "generator menghasilkan penjualan yang diterima").toBeGreaterThan(5);
    expect(boxed, "generator menghasilkan penolakan").toBeGreaterThan(1);
    expect(await prisma.invoice.count({ where: { externalSource: "lms-checkout" } })).toBe(accepted);
    expect(await prisma.integrationEvent.count()).toBe(boxed);
    const tb = await getTrialBalance(fx.finance, { asOf: PAID_DATE });
    const row = (tb as unknown as { rows: { code: string; debit: number; credit: number }[] }).rows.find((x) => x.code === "1-1210");
    expect((row?.debit ?? 0) - (row?.credit ?? 0)).toBe(acceptedGross);
  }, 180_000);
});
