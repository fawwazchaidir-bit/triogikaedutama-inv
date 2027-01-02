import { execFileSync } from "node:child_process";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { prisma } from "@/server/db";
import { resetDb, type Fixtures } from "../helpers/db";
import { setAccrualStart } from "../helpers/accrual-era";
import { D, GO_LIVE, TODAY } from "../helpers/participant-payload";
import { settlementWorld } from "../helpers/settlement";
import { PAID_DATE, keyOf, lmsItem, lmsSale, makeLmsCaller } from "../helpers/lms-payload";
import type { MachineCreds } from "../helpers/machine";
import { createApiClient } from "@/server/services/integration-clients";
import { createProduct } from "@/server/services/products";
import { resolveIntegrationException } from "@/server/services/integration-exceptions";
import { RETENTION_PLACEHOLDER, runIntegrationRetention } from "@/server/services/integration-retention";
import { getPeriodChecklist } from "@/server/services/periods";
import { loadAccrualGl } from "@/server/services/accrual-ledger";
import { checkRunningAccrualBook, monthEndsThrough } from "@/server/services/accrual-integrity";
import { checkConservation, checkCrossInvariants, checkSubledgers, crossViolations } from "@/lib/accounting/accrual/invariants";

/**
 * LMS-F8 lapis 2 — ADVERSARIAL & SQL LANGSUNG atas penerima penjualan LMS:
 *  • balapan: kirim ulang bersamaan (kunci :r<n> berbeda, isi sama) → tepat satu invoice, tanpa 500; penjualan berbeda bersamaan → nomor KW-LMS- unik & berurutan;
 *  • pagar basis data: invoice/pelanggan asal eksternal tidak dapat diubah lewat SQL (trigger PR #7 berlaku untuk sumber LMS);
 *  • isi jahat: NUL, surrogate tunggal, 51 item, nominal raksasa → galat bentuk/penolakan, tidak pernah 500;
 *  • retensi #120: badan LMS di kotak Pengecualian yang ditutup > 90 hari dikaburkan (pembeli, perusahaan), nominal/order/item tetap;
 *  • tutup buku #123: pengecualian LMS OPEN bertanggal bayar ≤ akhir bulan menghalangi (paid_at di akar badan LMS);
 *  • invarian buku akrual I-1…I-6 dan `db:reconcile` bersih sesudah penjualan LMS (bundle, era akrual); test emas kas tidak disentuh.
 */
let fx: Fixtures;
let lms: MachineCreds & { id: string };
let postLms: ReturnType<typeof makeLmsCaller>;
const YEAR = PAID_DATE.slice(0, 4);

beforeEach(async () => {
  await resetDb();
  const w = await settlementWorld();
  fx = w.fx;
  const acct = (await prisma.cashAccount.findFirstOrThrow({ where: { name: "Midtrans (dalam penyelesaian)" } })).id;
  const { client, secret } = await createApiClient(fx.admin, { name: "LMS — penjualan checkout", scopes: ["lms-sales:write"], receivingCashAccountId: acct, goLiveDate: GO_LIVE, rateLimitPerMinute: 3000 });
  lms = { keyId: client.keyId, secret, id: client.id };
  postLms = makeLmsCaller(() => lms);
  for (const code of ["EL-PTOT-L4", "EL-PTOT-L5"]) {
    await createProduct(fx.finance, { code, name: `Kursus ${code}`, category: null, descriptionTemplate: "{name}", unit: "Akses", defaultPrice: 1, taxConfigId: null, isActive: true });
  }
});
afterEach(() => { vi.restoreAllMocks(); });

describe("balapan", () => {
  it("6 kirim ulang bersamaan (lms-tx:<id>:r1…r6, isi sama) → tepat satu 201, sisanya 200 (kunci per transaksi menyerialkan; tidak ada 409 sementara yang tersimpan sebagai jawaban idempotensi — T15-6)", async () => {
    const p = lmsSale();
    const rs = await Promise.all([1, 2, 3, 4, 5, 6].map((n) => postLms(p, { idem: keyOf(p, n) })));
    const statuses = rs.map((r) => r.status);
    expect(statuses.filter((s) => s === 201)).toHaveLength(1);
    for (const r of rs) expect([200, 201], JSON.stringify(r.body)).toContain(r.status);
    expect(await prisma.invoice.count({ where: { externalSource: "lms-checkout" } })).toBe(1);
    expect(await prisma.payment.count({ where: { externalSource: "lms-checkout" } })).toBe(1);
  });

  it("8 penjualan berbeda bersamaan → nomor KW-LMS- 000001…000008 tanpa lubang/ganda", async () => {
    const rs = await Promise.all(Array.from({ length: 8 }, () => postLms(lmsSale())));
    expect(rs.map((r) => r.status)).toEqual(Array(8).fill(201));
    const nums = (await prisma.invoice.findMany({ where: { externalSource: "lms-checkout" }, select: { number: true } })).map((i) => i.number).sort();
    expect(nums).toEqual(Array.from({ length: 8 }, (_, i) => `KW-LMS-${YEAR}-${String(i + 1).padStart(6, "0")}`));
  });
});

describe("pagar basis data (SQL langsung)", () => {
  it("invoice LMS: externalSource/externalRef tidak dapat diubah atau dihapus lewat SQL; payment order_id unik per sumber", async () => {
    const p = lmsSale();
    await postLms(p);
    const inv = await prisma.invoice.findFirstOrThrow({ where: { externalSource: "lms-checkout" } });
    await expect(prisma.$executeRaw`UPDATE invoices SET "externalRef" = 'lain' WHERE id = ${inv.id}::uuid`).rejects.toThrow();
    await expect(prisma.$executeRaw`UPDATE invoices SET "externalSource" = NULL, "externalRef" = NULL WHERE id = ${inv.id}::uuid`).rejects.toThrow();
    const pay = await prisma.payment.findFirstOrThrow({ where: { externalSource: "lms-checkout" } });
    await expect(prisma.payment.create({ data: { ...pay, id: undefined, createdAt: undefined, externalMeta: undefined, settled: undefined } as never })).rejects.toThrow();
    expect((await prisma.invoice.findUniqueOrThrow({ where: { id: inv.id } })).externalRef).toBe(String(p.lms_transaction_id));
  });
});

describe("isi jahat", () => {
  it.each([
    ["NUL di judul", lmsSale({ items: [lmsItem({ title: "a\u0000b" })] })],
    ["surrogate tunggal di nama pembeli", lmsSale({ buyer: { name: "Budi \ud83d", email: "b@x.id" } })],
    ["51 item", lmsSale({ gross_amount: 51, items: Array.from({ length: 51 }, () => lmsItem({ list_price: 1, net_amount: 1 })) })],
    ["nominal di luar batas wajar", lmsSale({ gross_amount: 1e15 })],
    ["lms_transaction_id string", lmsSale({ lms_transaction_id: "12" })],
  ])("%s → 422 galat bentuk, tidak ada yang tersimpan", async (_n, p) => {
    const r = await postLms(p, { idem: "lms-tx:1" });
    expect(r.status).toBeLessThan(500);
    expect([400, 422]).toContain(r.status);
    expect(await prisma.invoice.count({ where: { externalSource: "lms-checkout" } })).toBe(0);
  });

  it("nominal raksasa yang lolos bentuk → AMOUNT_OVER_LIMIT, bukan 500", async () => {
    const big = 999_999_999_999;
    const r = await postLms(lmsSale({ gross_amount: big, items: [lmsItem({ list_price: big, net_amount: big })] }));
    expect(r.status).toBe(422);
    expect(r.body.error?.reason).toBe("AMOUNT_OVER_LIMIT");
  });

  it("payment_method aneh (tidak dikenal, karakter bebas) TIDAK ditolak (kontrak LMS C5); label metode aman", async () => {
    const r = await postLms(lmsSale({ payment_method: "e-wallet/baru 2027" }));
    expect(r.status, JSON.stringify(r.body)).toBe(201);
    expect((await prisma.payment.findFirstOrThrow({ where: { externalSource: "lms-checkout" } })).method).toBe("Midtrans – e-wallet_baru_2027");
  });
});

describe("retensi #120 dan tutup buku #123 untuk badan LMS", () => {
  it("pengecualian LMS ditutup > 90 hari: pembeli & perusahaan dikaburkan; nominal, order_id, item, masa akses tetap", async () => {
    const p = lmsSale({ gross_amount: 6_000_000, items: [lmsItem({ list_price: 6_000_000, net_amount: 6_000_000 })], company: { is_company_paid: true, name: "PT Rahasia", npwp: "01.234" } });
    expect((await postLms(p)).status).toBe(422);
    const ev = await prisma.integrationEvent.findFirstOrThrow({ where: { externalId: keyOf(p) } });
    await resolveIntegrationException(fx.finance, ev.id, { reason: "Dicatat manual dengan e-meterai" });
    // Waktu tutup dari jam aplikasi (bukan now() basis data): mode prestart (TEST_FAKE_TODAY) memalsukan Date saja, dan batas retensi dihitung dari Date.
    await prisma.$executeRaw`UPDATE integration_events SET "resolvedAt" = ${new Date(Date.now() - 91 * 86_400_000)} WHERE id = ${ev.id}::uuid`;
    const res = await runIntegrationRetention();
    expect(res).toMatchObject({ eventsObscured: 1 });
    const body = (await prisma.integrationEvent.findUniqueOrThrow({ where: { id: ev.id } })).requestBody as Record<string, Record<string, unknown>>;
    expect(body.buyer).toEqual({ name: RETENTION_PLACEHOLDER, email: RETENTION_PLACEHOLDER });
    expect(body.company).toMatchObject({ name: RETENTION_PLACEHOLDER, npwp: RETENTION_PLACEHOLDER, is_company_paid: true });
    expect(body).toMatchObject({ gross_amount: 6_000_000, order_id: p.order_id, lms_transaction_id: p.lms_transaction_id, _retensi: { keputusan: "#120" } });
    expect((body.items as unknown as { access_end: string }[])[0]!.access_end).toBe((p.items as { access_end: string }[])[0]!.access_end);
    expect((await runIntegrationRetention()).eventsObscured).toBe(0); // idempoten
  });

  it("pengecualian LMS OPEN bertanggal bayar di bulan itu menghalangi tutup buku (HARD); tanggal = paid_at LMS", async () => {
    await postLms(lmsSale({ gross_amount: 6_000_000, items: [lmsItem({ list_price: 6_000_000, net_amount: 6_000_000 })] }));
    const [y, m] = PAID_DATE.split("-").map(Number);
    const cl = await getPeriodChecklist(fx.finance, { year: y, month: m });
    expect(cl.checks.find((c) => c.id === "integration-exceptions")).toMatchObject({ ok: false, severity: "HARD" });
  });
});

const runReconcile = () => {
  try {
    return { code: 0, out: execFileSync("npx", ["tsx", "--conditions=react-server", "scripts/reconcile.ts"], { cwd: process.cwd(), env: { ...process.env, DATABASE_URL: process.env.TEST_DATABASE_URL }, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }) };
  } catch (e) {
    const x = e as { status?: number; stdout?: string; stderr?: string };
    return { code: x.status ?? 99, out: `${x.stdout ?? ""}${x.stderr ?? ""}` };
  }
};

describe("invarian buku akrual & db:reconcile sesudah penjualan LMS", () => {
  it("era akrual (S = D(45)): bundle + tunggal → I-1…I-6, konservasi pendapatan per baris, pemeriksa buku berjalan, dan db:reconcile bersih", async () => {
    await setAccrualStart(D(45));
    expect((await postLms(lmsSale())).status).toBe(201);
    const bundle = lmsSale({ gross_amount: 450_000, items: [lmsItem({ list_price: 250_000, discount: 25_000, net_amount: 225_000 }), lmsItem({ product_code: "EL-PTOT-L5", list_price: 250_000, discount: 25_000, net_amount: 225_000 })] });
    expect((await postLms(bundle)).status).toBe(201);
    const S = D(45);
    const gl = await loadAccrualGl(TODAY);
    const dates = monthEndsThrough(S, TODAY);
    expect(crossViolations(checkCrossInvariants(gl.input, gl.result, dates))).toEqual([]);
    expect(checkSubledgers(gl.input, gl.result, dates)).toEqual([]);
    expect(checkConservation(gl.input, gl.result, dates)).toEqual([]);
    const run = await checkRunningAccrualBook();
    expect(run!.errors).toEqual([]);
    expect(run!.diagnostics).toEqual([]);
    const rec = runReconcile();
    expect(rec.code, rec.out).toBe(0);
  }, 120_000);
});
