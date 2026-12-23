/**
 * `lms-sales` di luar fixture kontrak: hitung tangan buku akrual, konkurensi (tanpa ganda/loncat), seri invoice tidak bergeser,
 * pencocokan pelanggan, penolakan konfigurasi, dan jalur yang tidak boleh meninggalkan jejak.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { prisma } from "@/server/db";
import { demiChefInput } from "../helpers/db";
import { createDraft, issueInvoice } from "@/server/services/invoices";
import { createCustomer } from "@/server/services/customers";
import { importSettlementCsv, listSettlementMatches } from "@/server/services/integration-settlement";
import { runStatement } from "@/server/services/finance-statements";
import { loadAccrualGl } from "@/server/services/accrual-ledger";
import { checkRunningAccrualBook } from "@/server/services/accrual-integrity";
import { checkAccrualInvariants } from "@/lib/accounting/accrual/invariants";
import { reviewSettlementMatch } from "@/server/services/integration-settlement-review";
import { listLmsExceptions } from "@/server/services/lms-exceptions";
import {
  NOTHING, counts, fixtureBody, receipt, send, setNow, setupLms, type LmsBody, type LmsEnv, type LmsResponse,
} from "../helpers/lms-sales";

let env: LmsEnv;
beforeEach(async () => { env = await setupLms(); setNow("2027-02-01T09:00:00+07:00"); });
afterEach(() => { vi.useRealTimers(); });

/** Penjualan satu item berdasarkan C01 dengan identitas sendiri. */
function sale(id: number, over: Partial<LmsBody> = {}): LmsBody {
  const b = fixtureBody("C01");
  return { ...b, lms_transaction_id: id, order_id: `ORD-${id}`, midtrans_transaction_id: `mt-${id}`, buyer: { name: `Peserta ${id}`, email: `p${id}@contoh.id` }, ...over };
}
const ok = (r: LmsResponse) => { expect(r.error).toBeUndefined(); expect(r.status).toBe(201); return r.data!; };
const seqOf = (n: string) => Number(n.split("-").at(-1));

describe("buku akrual: hitung tangan C01 (299.000, 12 Jan 2027 – 11 Jan 2028, 365 hari)", () => {
  it("saat terbit: 1 hari diakui; Januari: 16.383 diakui, 282.617 ditangguhkan; lunas lewat akun penampung; invarian bersih", async () => {
    ok(await send(env, fixtureBody("C01")));
    // 299.000 × 1/365 = 819,17 → 819 pada 12 Jan; sisa 298.181 × 19/364 = 15.564,4 → 15.564 pada 31 Jan; total Januari 16.383.
    const gl = await loadAccrualGl("2027-01-31");
    const net = (code: string, upTo: string) => {
      const acc = gl.coa.find((c) => c.code === code)!;
      return gl.lines.filter((l) => l.accountId === acc.id && l.date <= upTo).reduce((s, l) => s + l.debit - l.credit, 0);
    };
    expect(net("2-1300", "2027-01-12")).toBe(-(299_000 - 819));
    expect(net("4-1100", "2027-01-12")).toBe(-819);
    expect(net("2-1300", "2027-01-31")).toBe(-282_617);
    expect(net("4-1100", "2027-01-31")).toBe(-16_383);
    expect(net("1-1210", "2027-01-31")).toBe(299_000); // akun penampung Midtrans
    expect(net("1-1300", "2027-01-31")).toBe(0); // piutang habis
    expect(checkAccrualInvariants(gl.input, gl.result, ["2027-01-31"])).toEqual([]);
    const book = await checkRunningAccrualBook("2027-02-01");
    expect(book).toMatchObject({ errors: [], diagnostics: [], r10aLeaks: [], r10aListMismatch: [] });
    const deferred = await runStatement(env.fx.finance, "deferred-revenue", { to: "2027-01-31", basis: "accrual" });
    expect(JSON.stringify(deferred.rows)).toContain("282617");
  });
});

describe("nomor kwitansi & konkurensi", () => {
  it("10 penjualan bersamaan: 10 kwitansi berurutan tanpa ganda atau loncat", async () => {
    const res = await Promise.all(Array.from({ length: 10 }, (_, n) => send(env, sale(100 + n))));
    const numbers = res.map((r) => ok(r).receipt_number).sort();
    expect(numbers.map(seqOf)).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9, 10]);
    expect(await counts()).toMatchObject({ invoices: 10, payments: 10, lmsSequences: 1 });
  });

  it("penjualan yang sama dikirim bersamaan dengan kunci berbeda: satu kwitansi, sisanya 200 bernomor sama", async () => {
    const body = sale(200);
    const res = await Promise.all([1, 2, 3, 4, 5].map((n) => send(env, body, `lms-tx:200:r${n}`)));
    expect(res.map((r) => r.status).sort()).toEqual([200, 200, 200, 200, 201]);
    expect(new Set(res.map((r) => r.data!.receipt_number)).size).toBe(1);
    expect(await counts()).toMatchObject({ invoices: 1, payments: 1 });
  });

  it("penolakan tidak menghabiskan nomor", async () => {
    ok(await send(env, sale(301)));
    const bad = sale(302);
    bad.items[0]!.product_code = "EL-TIDAK-ADA";
    expect((await send(env, bad)).status).toBe(422);
    expect(seqOf(ok(await send(env, sale(303))).receipt_number)).toBe(2);
  });

  it("seri invoice B2B tidak bergeser oleh penjualan LMS", async () => {
    const issue = async () => {
      const d = await createDraft(env.fx.admin, demiChefInput(env.fx, { invoiceDate: "2027-01-20" , lines: demiChefInput(env.fx).lines.map((l) => ({ ...l, programStart: "2027-02-01", programEnd: "2027-02-05" })) }));
      return (await issueInvoice(env.fx.admin, d.id, {})).number!;
    };
    const before = await issue();
    ok(await send(env, sale(401)));
    ok(await send(env, sale(402)));
    const after = await issue();
    expect(before).toBe("00434");
    expect(after).toBe("00435");
  });

  it("tahun baru memulai seri kwitansi dari 1", async () => {
    ok(await send(env, sale(501)));
    setNow("2028-01-11T09:00:00+07:00");
    const next = ok(await send(env, fixtureBody("C06")));
    expect(next.receipt_number).toBe("KW-LMS-2028-000001");
  });
});

describe("pelanggan", () => {
  const customerOf = async (r: LmsResponse) => (await receipt(ok(r).invoice_id)).customer;

  it("individu: email sama memakai pelanggan yang sama, termasuk pelanggan web utama", async () => {
    const web = await prisma.customer.create({
      data: { name: "Siti Web", normalizedName: "siti web", cityKey: "", email: "siti@contoh.id", externalSource: "web-utama", externalRef: "siti@contoh.id", createdById: env.fx.admin.userId },
    });
    expect((await customerOf(await send(env, sale(601, { buyer: { name: "Siti", email: "SITI@contoh.id" } })))).id).toBe(web.id);
    const first = await customerOf(await send(env, sale(602)));
    const again = await customerOf(await send(env, sale(603, { buyer: { name: "Nama Lain", email: "p602@contoh.id" } })));
    expect(again.id).toBe(first.id);
    expect(again.name).toBe("Peserta 602");
  });

  it("perusahaan: NPWP mencocokkan pelanggan yang dibuat manual, apa pun format tulisannya", async () => {
    const manual = await createCustomer(env.fx.admin, { name: "PT Contoh Maju Tbk", npwp: "012345678901000" });
    const c04 = fixtureBody("C04");
    expect((await customerOf(await send(env, c04))).id).toBe(manual.id);
  });

  it("perusahaan tanpa NPWP: nama sama dengan email berbeda TIDAK digabung; email sama digabung", async () => {
    const company = { is_company_paid: true, name: "CV Sama", npwp: null };
    const a = await customerOf(await send(env, sale(611, { company })));
    const b = await customerOf(await send(env, sale(612, { company })));
    const c = await customerOf(await send(env, sale(613, { company, buyer: { name: "X", email: "p611@contoh.id" } })));
    expect(b.id).not.toBe(a.id);
    expect(c.id).toBe(a.id);
    expect(a).toMatchObject({ name: "CV Sama", contactName: "Peserta 611", email: "p611@contoh.id" });
  });
});

describe("penanda", () => {
  it("pelunasan manual tanpa transaksi Midtrans: tercatat, tanpa baris settlement, ditandai", async () => {
    const res = ok(await send(env, sale(701, { midtrans_transaction_id: null, payment_method: "manual" })));
    expect(res.flags).toEqual(["PELUNASAN_MANUAL"]);
    const inv = await receipt(res.invoice_id);
    expect(inv.payments[0]).toMatchObject({ method: "Pelunasan manual LMS", reference: "ORD-701", settlementMatch: null });
    expect(inv.internalNote).toContain("pastikan dana");
  });
});

describe("daftar pengecualian harian", () => {
  it("hanya kwitansi bertanda, per bulan dan per penanda; peran tanpa izin ditolak", async () => {
    ok(await send(env, sale(911)));
    ok(await send(env, sale(912, { midtrans_transaction_id: null, payment_method: "manual" })));
    ok(await send(env, fixtureBody("C17")));
    const all = await listLmsExceptions(env.fx.finance, { month: "2027-01" });
    expect(all.total).toBe(3);
    expect(all.items.map((i) => i.flags.join()).sort()).toEqual(["EMETERAI", "PELUNASAN_MANUAL"]);
    expect((await listLmsExceptions(env.fx.admin, { month: "2027-01", flag: "EMETERAI" })).items.map((i) => i.amount)).toEqual([5_000_001]);
    expect((await listLmsExceptions(env.fx.admin, { month: "2027-02" })).items).toEqual([]);
    await expect(listLmsExceptions(env.fx.staff, {})).rejects.toMatchObject({ code: "FORBIDDEN" });
  });
});

describe("selisih harian vs Midtrans", () => {
  it("impor laporan settlement mencocokkan penjualan LMS: cocok, nominal beda jadi selisih, yang tidak ada di laporan tetap menunggu", async () => {
    for (const id of [901, 902, 903]) ok(await send(env, sale(id)));
    const csv = [
      "Order ID,Transaction ID,Payment Type,Settlement Time,Gross Amount,Status",
      "ORD-901,mt-901,qris,2027-02-02 03:00:00,299000,settlement",
      "ORD-902,mt-902,qris,2027-02-02 03:00:00,199000,settlement",
    ].join("\n");
    await importSettlementCsv(env.fx.admin, { fileName: "lms.csv", text: csv });
    const list = await listSettlementMatches(env.fx.admin, {});
    expect(list.summary).toMatchObject({ cocok: 1, selisih: 1, belumDicocokkan: 1 });
    // Selisih penjualan LMS dapat diberi catatan tinjauan Finance seperti pembayaran web, sehingga tidak menggantung di daftar periksa tutup buku.
    const diff = list.items.find((i) => i.reviewable && i.reviewKey === "NOMINAL_BERBEDA")!;
    await reviewSettlementMatch(env.fx.finance, diff.paymentId, { reason: "Dicek di dasbor Midtrans", reasonAtReview: diff.reviewKey! });
    expect((await listSettlementMatches(env.fx.admin, {})).summary.selisihBelumDitinjau).toBe(0);
  });
});

describe("penolakan konfigurasi tidak meninggalkan jejak", () => {
  const refused = async (reason: string, body: LmsBody = sale(801)) => {
    const res = await send(env, body);
    expect([res.status, res.error?.reason]).toEqual([422, reason]);
    expect(await counts()).toEqual(NOTHING);
    return res;
  };

  it("produk diakui saat terbit", async () => {
    await prisma.product.update({ where: { code: "EL-PTOT-L4" }, data: { revenueRecognition: "AT_ISSUE" } });
    await refused("PRODUCT_NOT_PROGRAM");
  });
  it("produk tidak aktif, dan kode di luar awalan EL-", async () => {
    await prisma.product.update({ where: { code: "EL-PTOT-L4" }, data: { isActive: false } });
    await refused("PRODUCT_CODE_UNKNOWN");
    const other = await prisma.product.findFirstOrThrow({ where: { code: { not: { startsWith: "EL-" } } } });
    const body = sale(802);
    body.items[0]!.product_code = other.code;
    await refused("PRODUCT_CODE_UNKNOWN", body);
  });
  it("profil PKP", async () => {
    await prisma.companySettings.update({ where: { id: 1 }, data: { isPkp: true } });
    await refused("TAX_PROFILE_MISMATCH");
  });
  it("nomor awal belum dikonfirmasi", async () => {
    await prisma.companySettings.update({ where: { id: 1 }, data: { invoiceNumberConfirmedAt: null } });
    await refused("NUMBERING_NOT_CONFIRMED");
  });
  it("akun penerima belum diatur", async () => {
    await prisma.apiClient.update({ where: { id: env.creds.id }, data: { receivingCashAccountId: null } });
    await refused("ACCOUNT_NOT_CONFIGURED");
  });
  it("waktu bayar di masa depan", async () => {
    await refused("PAID_AT_IN_FUTURE", sale(803, { paid_at: "2027-03-01T10:00:00+07:00" }));
  });
  it("kredensial tanpa scope lms-sales:write ditolak 403", async () => {
    await prisma.apiClient.update({ where: { id: env.creds.id }, data: { scopes: ["participant-payments:write"] } });
    expect((await send(env, sale(804))).status).toBe(403);
    expect(await counts()).toEqual(NOTHING);
  });
  it("audit penolakan tidak memuat data pembeli", async () => {
    const body = sale(805, { buyer: { name: "Rahasia Orang", email: "rahasia@contoh.id" } });
    body.items[0]!.product_code = "EL-TIDAK-ADA";
    const res = await refused("PRODUCT_CODE_UNKNOWN", body);
    const logs = await prisma.auditLog.findMany({ where: { action: "integration.lms-sales.rejected" } });
    expect(logs).toHaveLength(1);
    expect(JSON.stringify([logs, res.error], (_k, v: unknown) => (typeof v === "bigint" ? String(v) : v))).not.toMatch(/rahasia/i);
  });
});
