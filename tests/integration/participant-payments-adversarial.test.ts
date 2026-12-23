import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { execFileSync } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

// IP pengirim dibaca dari header uji (di produksi: X-Forwarded-For bila TRUST_PROXY) — pola sama dengan integration-api.test.
vi.mock("@/server/request-context", () => ({
  requestMeta: (h: Headers) => ({ ip: h.get("x-test-ip"), userAgent: h.get("user-agent") }),
}));

import { prisma } from "@/server/db";
import { resetDb, seedFixtures, type Fixtures } from "../helpers/db";
import { lockBooksThrough } from "../helpers/lock";
import { machineCall, machineRequest, type MachineBody, type MachineCreds, type MachineReqOpts } from "../helpers/machine";
import { POST } from "@/app/api/integration/v1/participant-payments/route";
import { GET as GET_STATUS } from "@/app/api/integration/v1/participant-payments/[orderId]/route";
import { GET as GET_PDF } from "@/app/api/integration/v1/participant-payments/[orderId]/pdf/route";
import { createApiClient, revokeApiClient, updateApiClient } from "@/server/services/integration-clients";
import { markClearing } from "../helpers/clearing";
import { cancelInvoice } from "@/server/services/invoices";
import { recordPayment, refundPayment, reversePayment } from "@/server/services/payments";
import { createEntry } from "@/server/services/cash-entries";
import { getGeneralLedger, getTrialBalance } from "@/server/services/finance-ledger";
import { listCashAccounts } from "@/server/services/cash-accounts";
import { loadInvoicePaymentCash } from "@/server/services/payment-cash";
import { getDashboard } from "@/server/services/dashboard";
import { listPaymentChecks, loadPaymentChecks } from "@/server/services/payment-checks";
import { participantPaymentSchema } from "@/server/services/participant-payments";
import { reprocessIntegrationException } from "@/server/services/integration-exceptions";
import { setNextNumber } from "@/server/services/numbering";
import { todayIso } from "@/lib/format";
import { numberForFilename } from "@/lib/finance/invoice-number";
import { AppError } from "@/server/errors";

/**
 * TES ADVERSARIAL FASE 1 (participant-payments + kotak masuk pengecualian) — ditulis dengan mata segar untuk MEMATAHKAN implementasi.
 * Semua lewat route bertanda tangan HMAC (seperti klien sungguhan) + DB tes asli. Setiap tes menegaskan hasil yang BENAR menurut kontrak/spec
 * (status, kode, reason, angka, jurnal), bukan sekadar "tidak 500". Tanggal RELATIF terhadap hari ini (WIB).
 */
const TODAY = todayIso("Asia/Jakarta");
const addDays = (iso: string, n: number) => new Date(Date.parse(`${iso}T00:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);
const D = (n: number) => addDays(TODAY, -n);
/** Tanggal WIB dari sebuah instan — dihitung bebas dari kode aplikasi (UTC + 7 jam). */
const wibDate = (iso: string) => new Date(Date.parse(iso) + 7 * 3_600_000).toISOString().slice(0, 10);
const OPENING = D(60);
const GO_LIVE = D(30);
const BASE = "/api/integration/v1/participant-payments";

let fx: Fixtures;
let acct: string;
let acctCoa: string;
let creds: MachineCreds & { id: string; systemUserId: string | null };

type Json = Record<string, unknown>;
const isObj = (v: unknown): v is Json => typeof v === "object" && v !== null && !Array.isArray(v);
function merge<T>(base: T, over: unknown): T {
  if (!isObj(base) || !isObj(over)) return (over === undefined ? base : over) as T;
  const out: Json = { ...base };
  for (const [k, v] of Object.entries(over)) out[k] = v === undefined ? undefined : merge(out[k], v);
  return out as T;
}

/** Payload sah: DP Rp1.000.000 dari total Rp3.250.000, dibayar D(2) 14:03 WIB. */
function payload(over: Json = {}, orderId: string = randomUUID()): Json {
  return merge({
    registration: {
      orderId, registeredAt: `${D(2)}T13:58:41+07:00`,
      participant: { name: "Budi Santoso", email: "budi@example.com", phone: "08123456789", institution: "PT Maju Jaya" },
      program: { id: 17, title: "Training of Trainers BNSP", scheduleId: 42, scheduleStart: "2027-02-15", scheduleEnd: "2027-02-19" },
      pricing: { programPrice: 3_500_000, discountAmount: 250_000, promoCode: "ALUMNI25", totalBill: 3_250_000 },
    },
    payment: {
      externalId: `midtrans:${orderId}`, kind: "dp", amount: 1_000_000, serviceFee: 4_440, grossAmount: 1_004_440, method: "bank_transfer",
      paidAt: `${D(2)}T14:03:22+07:00`, source: "midtrans", midtrans: { orderId, transactionId: `trx-${orderId.slice(0, 8)}`, transactionStatus: "settlement" },
    },
  } as Json, over);
}
const reg = (p: Json) => p.registration as { orderId: string; participant: Json; program: Json; pricing: Json };
const pay = (p: Json) => p.payment as { externalId: string; amount: number; paidAt: string; kind: string; midtrans: { transactionId: string } };
const orderOf = (p: Json) => reg(p).orderId;
const extIdOf = (p: Json) => pay(p).externalId;
/** Event BERIKUTNYA untuk pesanan yang sama: ID pembayaran & transaksi baru. */
const next = (p: Json, over: Json = {}): Json => {
  const id = randomUUID();
  return merge(merge(p, { payment: { externalId: `midtrans:${id}`, midtrans: { transactionId: `trx-${id.slice(0, 8)}` } } }), over);
};
/** Pembayaran untuk pesanan BARU dengan peserta/program unik (tak saling mengunci). */
const fresh = (i: number, over: Json = {}): Json => {
  const id = randomUUID();
  return payload(merge({ registration: { participant: { email: `peserta${i}-${id.slice(0, 6)}@example.com`, name: `Peserta ${i}` }, program: { id: 1000 + i, title: `Program ${i}` } } }, over), id);
};

const post = (p: unknown, o: Partial<MachineReqOpts> = {}, c: MachineCreds = creds) => machineCall(POST, c, { path: BASE, json: p, ...o });
const getStatus = (orderId: string, c: MachineCreds = creds) => machineCall(GET_STATUS, c, { method: "GET", path: `${BASE}/${orderId}` }, { params: Promise.resolve({ orderId }) });
const getPdf = (orderId: string, c: MachineCreds = creds) => machineCall(GET_PDF, c, { method: "GET", path: `${BASE}/${orderId}/pdf` }, { params: Promise.resolve({ orderId }) });
const raw = (rawBody: string, o: Partial<MachineReqOpts> = {}, c: MachineCreds = creds) => machineCall(POST, c, { path: BASE, rawBody, ...o });

interface InvoiceData { id: string; number: string | null; status: string; documentType: string; paymentStatus: string; issuedAt: string; dueDate: string; total: number; paid: number; balance: number }
interface ResultData { invoice: InvoiceData; payment: { id: string; externalId: string; amount: number; paidAt: string }; customer: { id: string; name: string; email: string | null }; created: { invoice: boolean; payment: boolean; customer: boolean; product: boolean } }
const dataOf = (r: { body: MachineBody }) => r.body.data as ResultData;
const errOf = (r: { body: MachineBody }) => r.body.error;
const at = <T,>(a: T[], i: number): T => a[i]!;

const counts = async () => ({
  customers: await prisma.customer.count({ where: { externalSource: "web-utama" } }),
  products: await prisma.product.count({ where: { code: { startsWith: "WEB-" } } }),
  invoices: await prisma.invoice.count(),
  items: await prisma.invoiceItem.count(),
  payments: await prisma.payment.count(),
  nextNumber: (await prisma.invoiceNumberSequence.findUniqueOrThrow({ where: { scopeKey: "ALL" } })).nextValue,
});
const eventsOf = (extId: string) => prisma.integrationEvent.findMany({ where: { externalId: extId } });
const orderRow = (orderId: string) =>
  prisma.invoice.findUniqueOrThrow({
    where: { externalSource_externalRef: { externalSource: "web-utama", externalRef: orderId } },
    include: { items: { orderBy: { lineNo: "asc" } }, customer: true, payments: { orderBy: { createdAt: "asc" } } },
  });
const audit = (action: string) => prisma.auditLog.findMany({ where: { action }, orderBy: { createdAt: "asc" } });
const noServerError = (rs: { status: number; body: MachineBody }[]) => {
  const bad = rs.filter((r) => r.status >= 500);
  expect(bad.map((r) => `${r.status} ${JSON.stringify(r.body)}`), "tidak boleh ada 5xx").toEqual([]);
};

async function makeCredential(over: Record<string, unknown> = {}, name = "Web utama — pembayaran peserta"): Promise<typeof creds> {
  const { client, secret } = await createApiClient(fx.admin, {
    name, scopes: ["participant-payments:write", "participant-payments:read"], receivingCashAccountId: acct, goLiveDate: GO_LIVE, rateLimitPerMinute: 3000, ...over,
  });
  const row = await prisma.apiClient.findUniqueOrThrow({ where: { id: client.id } });
  return { keyId: client.keyId, secret, id: client.id, systemUserId: row.systemUserId };
}

beforeEach(async () => {
  await resetDb();
  fx = await seedFixtures({ finance: true, openingDate: OPENING });
  const coa = await prisma.coaAccount.create({ data: { code: "1-1210", name: "Midtrans (dalam penyelesaian)", type: "ASET", manualEntry: false } });
  acctCoa = coa.id;
  acct = (await prisma.cashAccount.create({
    data: { name: "Midtrans (dalam penyelesaian)", kind: "BANK", coaAccountId: coa.id, openingBalance: 0n, openingDate: new Date(`${OPENING}T00:00:00.000Z`) },
  })).id;
  await markClearing(fx.admin, acct);
  creds = await makeCredential();
});
afterEach(() => { vi.restoreAllMocks(); });
afterAll(async () => { await prisma.$disconnect(); });

const tmp = mkdtempSync(path.join(tmpdir(), "pp-adv-"));
const pdfBytes = (b64: string) => Buffer.from(b64, "base64");
const pdfText = (buf: Buffer, name: string): string => {
  const f = path.join(tmp, `${name}.pdf`);
  writeFileSync(f, buf);
  return execFileSync("pdftotext", ["-layout", f, "-"], { encoding: "utf8" });
};
const squash = (s: string) => s.replace(/\s+/g, "");
interface PdfData { filename: string; contentType: string; documentType: string; invoiceNumber: string | null; paymentStatus: string; sha256: string; paidAsOf: number; contentBase64: string }
const pdfOf = async (orderId: string) => {
  const r = await getPdf(orderId);
  expect(r.status, JSON.stringify(r.body)).toBe(200);
  const d = r.body.data as PdfData;
  const buf = pdfBytes(d.contentBase64);
  expect(buf.subarray(0, 5).toString("latin1")).toBe("%PDF-");
  expect(createHash("sha256").update(buf).digest("hex"), "sha256 harus hash byte PDF yang dikirim").toBe(d.sha256);
  return { d, buf };
};

const runReconcile = () => {
  try {
    return { code: 0, out: execFileSync("npx", ["tsx", "--conditions=react-server", "scripts/reconcile.ts"], { cwd: process.cwd(), env: { ...process.env, DATABASE_URL: process.env.TEST_DATABASE_URL }, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }) };
  } catch (e) {
    const x = e as { status?: number; stdout?: string; stderr?: string };
    return { code: x.status ?? 99, out: `${x.stdout ?? ""}${x.stderr ?? ""}` };
  }
};

// ═════════════════════════════════════ 1. KONKURENSI NYATA ═════════════════════════════════════

describe("konkurensi nyata: Promise.all pada route dengan DB tes asli", () => {
  it("10 kiriman IDENTIK bersamaan (externalId sama, kunci idempotensi BERBEDA): tepat satu 201, sembilan 200 dengan data yang SAMA; 1 invoice, 1 pembayaran, 1 nomor; tanpa 5xx", async () => {
    const p = payload();
    const before = await counts();
    const rs = await Promise.all(Array.from({ length: 10 }, () => post(p)));
    noServerError(rs);
    expect(rs.map((r) => r.status).sort()).toEqual([200, 200, 200, 200, 200, 200, 200, 200, 200, 201]);
    const winner = dataOf(at(rs.filter((r) => r.status === 201), 0));
    for (const r of rs.filter((x) => x.status === 200)) {
      expect(dataOf(r).invoice.id).toBe(winner.invoice.id);
      expect(dataOf(r).invoice.number).toBe(winner.invoice.number);
      expect(dataOf(r).payment.id).toBe(winner.payment.id);
      expect(dataOf(r).created).toEqual({ invoice: false, payment: false, customer: false, product: false });
    }
    const after = await counts();
    expect(after).toEqual({ customers: 1, products: 1, invoices: 1, items: 1, payments: 1, nextNumber: before.nextNumber + 1 });
    expect(await prisma.integrationEvent.count()).toBe(0);
  });

  it("8 kiriman dengan Idempotency-Key SAMA bersamaan: satu pemroses, sisanya 409 IDEMPOTENCY_IN_PROGRESS atau jawaban tersimpan; tidak ada 5xx; satu pembayaran; kunci yang sama sesudahnya memutar ulang jawaban asli", async () => {
    const p = payload();
    const key = `wp:${extIdOf(p)}`;
    const rs = await Promise.all(Array.from({ length: 8 }, () => post(p, { idem: key })));
    noServerError(rs);
    for (const r of rs) {
      if (r.status === 409) expect(r.body.error?.code).toBe("IDEMPOTENCY_IN_PROGRESS");
      else expect(r.status).toBe(201);
    }
    const originals = rs.filter((r) => r.status === 201 && r.res.headers.get("idempotent-replay") !== "true");
    expect(originals, "tepat satu pemrosesan nyata").toHaveLength(1);
    expect(await prisma.payment.count()).toBe(1);
    expect(await prisma.invoice.count()).toBe(1);
    const again = await post(p, { idem: key });
    expect(again.status).toBe(201);
    expect(again.res.headers.get("idempotent-replay")).toBe("true");
    expect(dataOf(again)).toEqual(dataOf(at(originals, 0)));
    expect(await prisma.payment.count()).toBe(1);
  });

  it("4 event DP berbeda (1jt) untuk pesanan yang sama bersamaan (total 3,25jt): tepat 3 diterima, 1 OVERPAYMENT; dibayar 3jt (tak pernah melebihi total); satu invoice; hanya satu yang membuat invoice", async () => {
    const p0 = payload();
    const evs = [p0, next(p0), next(p0), next(p0)];
    const rs = await Promise.all(evs.map((e) => post(e)));
    noServerError(rs);
    const ok = rs.filter((r) => r.status === 201);
    const bad = rs.filter((r) => r.status !== 201);
    expect(ok).toHaveLength(3);
    expect(bad).toHaveLength(1);
    expect(at(bad, 0).status).toBe(422);
    expect(errOf(at(bad, 0))?.reason).toBe("OVERPAYMENT");
    expect(ok.filter((r) => dataOf(r).created.invoice)).toHaveLength(1);
    expect(new Set(ok.map((r) => dataOf(r).invoice.id)).size).toBe(1);
    const inv = await orderRow(orderOf(p0));
    expect(inv.payments).toHaveLength(3);
    expect(Number(inv.paidAmount)).toBe(3_000_000);
    expect(Number(inv.balanceAmount)).toBe(250_000);
    expect(inv.paymentStatus).toBe("PARTIALLY_PAID");
    expect(await prisma.invoice.count()).toBe(1);
    const loserExt = evs.map(extIdOf).find((id) => !ok.some((r) => dataOf(r).payment.externalId === id))!;
    const events = await prisma.integrationEvent.findMany();
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({ externalId: loserExt, reason: "OVERPAYMENT", status: "OPEN", orderId: orderOf(p0) });
  });

  it("2 event DP 2jt bersamaan: satu diterima, satu OVERPAYMENT (2jt > sisa 1,25jt); 2 event 'penuh' bersamaan: satu diterima, satu OVERPAYMENT (sudah lunas)", async () => {
    const a = payload({ payment: { amount: 2_000_000, grossAmount: 2_004_440 } });
    const rs = await Promise.all([post(a), post(next(a))]);
    noServerError(rs);
    expect(rs.map((r) => r.status).sort()).toEqual([201, 422]);
    expect(errOf(at(rs.filter((r) => r.status === 422), 0))?.reason).toBe("OVERPAYMENT");
    expect(Number((await orderRow(orderOf(a))).paidAmount)).toBe(2_000_000);

    const f = payload({ payment: { kind: "penuh", amount: 3_250_000, grossAmount: 3_254_440 } });
    const rf = await Promise.all([post(f), post(next(f))]);
    noServerError(rf);
    expect(rf.map((r) => r.status).sort()).toEqual([201, 422]);
    expect(errOf(at(rf.filter((r) => r.status === 422), 0))?.reason).toBe("OVERPAYMENT");
    const inv = await orderRow(orderOf(f));
    expect(inv.payments).toHaveLength(1);
    expect(Number(inv.paidAmount)).toBe(3_250_000);
    expect(inv.paymentStatus).toBe("PAID");
  });

  it("6 pesanan BERBEDA dengan email sama (besar/kecil huruf berbeda) bersamaan → satu pelanggan, 6 invoice; created.customer true tepat sekali; tanpa 5xx", async () => {
    const emails = ["Sama@Example.com", "sama@example.COM", "SAMA@example.com", "sama@example.com", " sama@example.com ", "sAmA@eXaMpLe.CoM"];
    const evs = emails.map((email, i) => payload({ registration: { participant: { email }, program: { id: 2000 + i, title: `Program ${i}` } } }));
    const rs = await Promise.all(evs.map((e) => post(e)));
    noServerError(rs);
    expect(rs.map((r) => r.status)).toEqual(Array(6).fill(201));
    expect(rs.filter((r) => dataOf(r).created.customer)).toHaveLength(1);
    expect(await prisma.customer.count({ where: { externalSource: "web-utama" } })).toBe(1);
    expect(new Set(rs.map((r) => dataOf(r).customer.id)).size).toBe(1);
    expect((await prisma.customer.findFirstOrThrow({ where: { externalSource: "web-utama" } })).externalRef).toBe("sama@example.com");
    expect(await prisma.invoice.count()).toBe(6);
  });

  it("6 pesanan BERBEDA (peserta berbeda) untuk program yang SAMA bersamaan → satu produk WEB-<id>; created.product true tepat sekali", async () => {
    const evs = Array.from({ length: 6 }, (_, i) => payload({ registration: { participant: { email: `p${i}@example.com`, name: `Peserta ${i}` }, program: { id: 55, title: "Program Bersama" } } }));
    const rs = await Promise.all(evs.map((e) => post(e)));
    noServerError(rs);
    expect(rs.map((r) => r.status)).toEqual(Array(6).fill(201));
    expect(rs.filter((r) => dataOf(r).created.product)).toHaveLength(1);
    expect(await prisma.product.count({ where: { code: "WEB-55" } })).toBe(1);
    expect(await prisma.customer.count({ where: { externalSource: "web-utama" } })).toBe(6);
  });

  it("10 pesanan paralel → nomor invoice BERURUTAN tanpa celah dan tanpa duplikat; penghitung maju tepat 10", async () => {
    const start = (await counts()).nextNumber;
    const rs = await Promise.all(Array.from({ length: 10 }, (_, i) => post(fresh(i))));
    noServerError(rs);
    expect(rs.map((r) => r.status)).toEqual(Array(10).fill(201));
    const invs = await prisma.invoice.findMany({ select: { number: true, numberSeq: true }, orderBy: { numberSeq: "asc" } });
    expect(invs.map((i) => i.numberSeq)).toEqual(Array.from({ length: 10 }, (_, i) => start + i));
    expect(new Set(invs.map((i) => i.number)).size).toBe(10);
    expect((await counts()).nextNumber).toBe(start + 10);
  });

  it("badai campuran 12 permintaan serentak (4 pesanan × [DP, DP yang sama dikirim ulang, DP berikutnya]): tiap pesanan 2 pembayaran & 2jt; 4 invoice bernomor berurutan; tanpa 5xx", async () => {
    const start = (await counts()).nextNumber;
    const orders = Array.from({ length: 4 }, (_, i) => fresh(i));
    const calls = orders.flatMap((o) => [post(o), post(o), post(next(o))]);
    const rs = await Promise.all(calls);
    noServerError(rs);
    expect(rs.filter((r) => r.status === 201)).toHaveLength(8);
    expect(rs.filter((r) => r.status === 200)).toHaveLength(4);
    for (const o of orders) {
      const inv = await orderRow(orderOf(o));
      expect(inv.payments).toHaveLength(2);
      expect(Number(inv.paidAmount)).toBe(2_000_000);
    }
    expect((await prisma.invoice.findMany({ orderBy: { numberSeq: "asc" } })).map((i) => i.numberSeq)).toEqual([start, start + 1, start + 2, start + 3]);
    expect(await prisma.payment.count()).toBe(8);
  });

  it("kiriman web DP bersamaan dengan pembayaran manual Finance atas sisa tagihan: tepat satu yang menang, dibayar tak melebihi total, cache = ledger, tanpa 5xx", async () => {
    const p = payload();
    const first = await post(p);
    expect(first.status).toBe(201);
    const inv = dataOf(first).invoice;
    const manual = recordPayment(fx.finance, { invoiceId: inv.id, paymentDate: TODAY, amount: 2_250_000, method: "Transfer", cashAccountId: acct, requestKey: randomUUID() })
      .then((v) => ({ ok: true as const, v }), (e: unknown) => ({ ok: false as const, e }));
    const [web, man] = await Promise.all([post(next(p)), manual]);
    noServerError([web]);
    const webOk = web.status === 201;
    expect(Number(webOk) + Number(man.ok), "tepat satu pembayaran yang menang").toBe(1);
    const row = await prisma.invoice.findUniqueOrThrow({ where: { id: inv.id } });
    const ledger = await prisma.payment.aggregate({ where: { invoiceId: inv.id }, _sum: { amount: true } });
    expect(Number(row.paidAmount)).toBe(Number(ledger._sum.amount));
    expect(Number(row.paidAmount)).toBeLessThanOrEqual(Number(row.totalAmount));
    expect(Number(row.balanceAmount)).toBe(Number(row.totalAmount) - Number(row.paidAmount));
    if (!webOk) expect(errOf(web)?.reason).toBe("OVERPAYMENT");
  });

  it("kiriman web DP bersamaan dengan Finance membalik DP pertama: hasil apa pun konsisten (cache = ledger, status turunan benar), tanpa 5xx", async () => {
    const p = payload();
    const first = dataOf(await post(p));
    const firstPay = at((await orderRow(orderOf(p))).payments, 0);
    const [web, rev] = await Promise.all([
      post(next(p)),
      reversePayment(fx.finance, firstPay.id, { reason: "Salah catat uji konkurensi" }).then(() => true, () => false),
    ]);
    noServerError([web]);
    expect(rev).toBe(true);
    expect(web.status).toBe(201);
    const row = await prisma.invoice.findUniqueOrThrow({ where: { id: first.invoice.id } });
    const ledger = (await prisma.payment.aggregate({ where: { invoiceId: row.id }, _sum: { amount: true } }))._sum.amount;
    expect(Number(row.paidAmount)).toBe(Number(ledger));
    expect(Number(row.paidAmount)).toBe(1_000_000); // DP1 dibalik (−1jt) + DP1 (+1jt) + DP2 (+1jt)
    expect(row.paymentStatus).toBe("PARTIALLY_PAID");
  });
});

// ═════════════════════════════════════ 2. UANG ═════════════════════════════════════

describe("uang: nominal, jenis, dan hitungan harus tepat sampai satu rupiah", () => {
  /** Penolakan BENTUK (tanpa reason): tak ada yang tersimpan, nomor tak terpakai, tidak masuk pengecualian. */
  async function expectShapeRejected(p: Json, path?: string) {
    const before = await counts();
    const r = await post(p);
    expect(r.status, JSON.stringify(r.body)).toBe(422);
    expect(errOf(r)?.code).toBe("VALIDATION");
    expect(errOf(r)?.reason ?? null).toBeNull();
    if (path) expect(Object.keys(errOf(r)?.fieldErrors ?? {}), JSON.stringify(errOf(r))).toContain(path);
    expect(await counts()).toEqual(before);
    expect(await prisma.integrationEvent.count()).toBe(0);
    return r;
  }
  async function expectBusinessRejected(p: Json, reason: string, status = 422) {
    const before = await counts();
    const r = await post(p);
    expect(r.status, JSON.stringify(r.body)).toBe(status);
    expect(errOf(r)?.reason).toBe(reason);
    expect(await counts(), "rollback total").toEqual(before);
    const ev = await eventsOf(extIdOf(p));
    expect(ev).toHaveLength(1);
    expect(ev[0]).toMatchObject({ reason, status: "OPEN", orderId: orderOf(p) });
    return r;
  }

  it.each([
    ["0", 0], ["negatif", -1], ["pecahan", 1_000_000.5], ["string", "1000000"], ["null", null], ["boolean", true], ["1e21", 1e21], ["di atas batas aman JSON (2^53+1)", 9_007_199_254_740_993], ["array", [1_000_000]],
  ])("nominal pembayaran %s → 422 bentuk (payment.amount), tanpa reason, tak ada yang tersimpan", async (_label, amount) => {
    await expectShapeRejected(payload({ payment: { amount, grossAmount: 1_004_440 } }), "payment.amount");
  });

  it("grossAmount ≠ amount + serviceFee (selisih 1 rupiah, kedua arah), serviceFee negatif/pecahan, harga/diskon negatif/pecahan → 422 bentuk", async () => {
    await expectShapeRejected(payload({ payment: { grossAmount: 1_004_441 } }), "payment.grossAmount");
    await expectShapeRejected(payload({ payment: { grossAmount: 1_004_439 } }), "payment.grossAmount");
    await expectShapeRejected(payload({ payment: { serviceFee: -1, grossAmount: 999_999 } }), "payment.serviceFee");
    await expectShapeRejected(payload({ payment: { serviceFee: 4_440.5, grossAmount: 1_004_440.5 } }), "payment.serviceFee");
    await expectShapeRejected(payload({ registration: { pricing: { programPrice: 3_500_000.5 } } }), "registration.pricing.programPrice");
    await expectShapeRejected(payload({ registration: { pricing: { discountAmount: -1 } } }), "registration.pricing.discountAmount");
    await expectShapeRejected(payload({ registration: { pricing: { totalBill: 0, discountAmount: 3_500_000 } } }), "registration.pricing.totalBill");
  });

  it("totalBill berbeda SATU rupiah dari harga − diskon (lebih dan kurang) → 422 PRICE_MISMATCH + masuk pengecualian; diskon melebihi harga → PRICE_MISMATCH", async () => {
    await expectBusinessRejected(payload({ registration: { pricing: { totalBill: 3_250_001 } } }), "PRICE_MISMATCH");
    await expectBusinessRejected(payload({ registration: { pricing: { totalBill: 3_249_999 } } }), "PRICE_MISMATCH");
    await expectBusinessRejected(payload({ registration: { pricing: { programPrice: 100_000, discountAmount: 200_000, totalBill: 100_000 } }, payment: { amount: 50_000, grossAmount: 54_440 } }), "PRICE_MISMATCH");
  });

  it("kelebihan SATU rupiah di atas total → OVERPAYMENT; DP sebesar total → KIND_MISMATCH; penuh kurang satu rupiah → KIND_MISMATCH; penuh tepat total → 201 LUNAS + KWITANSI", async () => {
    await expectBusinessRejected(payload({ payment: { amount: 3_250_001, grossAmount: 3_254_441 } }), "OVERPAYMENT");
    await expectBusinessRejected(payload({ payment: { kind: "penuh", amount: 3_250_001, grossAmount: 3_254_441 } }), "OVERPAYMENT");
    const dpEqTotal = await expectBusinessRejected(payload({ payment: { amount: 3_250_000, grossAmount: 3_254_440 } }), "KIND_MISMATCH");
    expect(dpEqTotal.body.error?.fieldErrors).toHaveProperty("payment.kind");
    await expectBusinessRejected(payload({ payment: { kind: "penuh", amount: 3_249_999, grossAmount: 3_254_439 } }), "KIND_MISMATCH");
    await expectBusinessRejected(payload({ payment: { kind: "pelunasan" } }), "KIND_NOT_SUPPORTED");
    const ok = await post(payload({ payment: { kind: "penuh", amount: 3_250_000, grossAmount: 3_254_440 } }));
    expect(ok.status).toBe(201);
    expect(dataOf(ok).invoice).toMatchObject({ total: 3_250_000, paid: 3_250_000, balance: 0, paymentStatus: "PAID", documentType: "KWITANSI", status: "ISSUED" });
  });

  it("event kedua: sisa persis dengan kind dp → KIND_MISMATCH; sisa+1 → OVERPAYMENT; sisa−1 → diterima (sisa Rp1); lalu Rp1 (dp) → KIND_MISMATCH, Rp2 → OVERPAYMENT; kind pelunasan → KIND_NOT_SUPPORTED", async () => {
    const p = payload();
    expect((await post(p)).status).toBe(201); // dibayar 1.000.000, sisa 2.250.000
    await expectBusinessRejected(next(p, { payment: { amount: 2_250_000, grossAmount: 2_254_440 } }), "KIND_MISMATCH");
    await expectBusinessRejected(next(p, { payment: { amount: 2_250_001, grossAmount: 2_254_441 } }), "OVERPAYMENT");
    await expectBusinessRejected(next(p, { payment: { kind: "penuh", amount: 2_250_000, grossAmount: 2_254_440 } }), "KIND_MISMATCH");
    await expectBusinessRejected(next(p, { payment: { kind: "pelunasan", amount: 2_250_000, grossAmount: 2_254_440 } }), "KIND_NOT_SUPPORTED");
    const almost = await post(next(p, { payment: { amount: 2_249_999, grossAmount: 2_254_439 } }));
    expect(almost.status).toBe(201);
    expect(dataOf(almost).invoice).toMatchObject({ paid: 3_249_999, balance: 1, paymentStatus: "PARTIAL", documentType: "INVOICE" });
    await expectBusinessRejected(next(p, { payment: { amount: 1, grossAmount: 4_441 } }), "KIND_MISMATCH");
    await expectBusinessRejected(next(p, { payment: { amount: 2, grossAmount: 4_442 } }), "OVERPAYMENT");
  });

  it("registrasi kedua dengan harga berbeda (total sama, harga/diskon digeser) → REGISTRATION_MISMATCH menyebut kolomnya; email berbeda di event kedua → REGISTRATION_MISMATCH; program berbeda → REGISTRATION_MISMATCH; invoice tidak berubah", async () => {
    const p = payload();
    expect((await post(p)).status).toBe(201);
    const snap = async () => { const i = await orderRow(orderOf(p)); return { total: i.totalAmount, items: i.items.map((x) => [x.unitPrice, x.discountAmount, x.productCode]), paid: i.paidAmount, n: i.payments.length }; };
    const before = await snap();
    const r1 = await post(next(p, { registration: { pricing: { programPrice: 3_600_000, discountAmount: 350_000, totalBill: 3_250_000 } } }));
    expect(r1.status).toBe(422);
    expect(errOf(r1)?.reason).toBe("REGISTRATION_MISMATCH");
    expect(errOf(r1)?.fieldErrors).toMatchObject({ "registration.pricing.programPrice": expect.any(String), "registration.pricing.discountAmount": expect.any(String) });
    const r2 = await post(next(p, { registration: { participant: { email: "lain@example.com" } } }));
    expect(errOf(r2)?.reason).toBe("REGISTRATION_MISMATCH");
    expect(errOf(r2)?.fieldErrors).toHaveProperty("registration.participant.email");
    const r3 = await post(next(p, { registration: { program: { id: 18 } } }));
    expect(errOf(r3)?.reason).toBe("REGISTRATION_MISMATCH");
    const r4 = await post(next(p, { registration: { pricing: { programPrice: 4_000_000, discountAmount: 0, totalBill: 4_000_000 } } }));
    expect(errOf(r4)?.reason).toBe("REGISTRATION_MISMATCH");
    expect(await snap()).toEqual(before);
    expect(await prisma.customer.count({ where: { externalSource: "web-utama" } })).toBe(1);
    expect(await prisma.product.count({ where: { code: { startsWith: "WEB-" } } })).toBe(1);
    // nama peserta & judul program berbeda BUKAN ketidakcocokan: invoice lama tak berubah, pembayaran diterima
    const okNext = await post(next(p, { registration: { participant: { name: "Nama Lain Sekali" }, program: { title: "Judul Baru" } } }));
    expect(okNext.status).toBe(201);
    expect(dataOf(okNext).customer.name).toBe("Budi Santoso");
    expect(at((await orderRow(orderOf(p))).items, 0).description).toContain("Training of Trainers BNSP");
  });

  it("nilai sangat besar (Rp 999.999.999.999.000) dan sangat kecil (Rp 1) 'penuh' → 201, angka utuh tanpa pembulatan, PDF tetap terbentuk, respons memuat bilangan (bukan BigInt/string)", async () => {
    const big = payload({ registration: { pricing: { programPrice: 999_999_999_999_000, discountAmount: 0, totalBill: 999_999_999_999_000 } }, payment: { kind: "penuh", amount: 999_999_999_999_000, serviceFee: 0, grossAmount: 999_999_999_999_000 } });
    const r = await post(big);
    expect(r.status, JSON.stringify(r.body)).toBe(201);
    expect(dataOf(r).invoice).toMatchObject({ total: 999_999_999_999_000, paid: 999_999_999_999_000, balance: 0, paymentStatus: "PAID" });
    expect(typeof dataOf(r).invoice.total).toBe("number");
    expect(typeof dataOf(r).payment.amount).toBe("number");
    expect(Number((await orderRow(orderOf(big))).totalAmount)).toBe(999_999_999_999_000);
    const { d } = await pdfOf(orderOf(big));
    expect(d.paidAsOf).toBe(999_999_999_999_000);
    const one = payload({ registration: { pricing: { programPrice: 1, discountAmount: 0, totalBill: 1 } }, payment: { kind: "penuh", amount: 1, serviceFee: 0, grossAmount: 1 } });
    const r1 = await post(one);
    expect(dataOf(r1).invoice).toMatchObject({ total: 1, paid: 1, balance: 0, paymentStatus: "PAID" });
    expect((await pdfOf(orderOf(one))).d.documentType).toBe("KWITANSI");
  });
});

describe("tanggal & zona waktu: paymentDate = tanggal WIB dari instan paidAt; batas go-live, saldo awal akun, dan kunci buku", () => {
  const cases: [string, string][] = [
    ["tepat 00:00:00 WIB", `${D(5)}T00:00:00+07:00`],
    ["23:59:59.999 WIB", `${D(5)}T23:59:59.999+07:00`],
    ["00:00:00 WIB dinyatakan UTC (17:00Z hari sebelumnya)", `${D(6)}T17:00:00Z`],
    ["sedetik sebelum tengah malam WIB dinyatakan UTC (16:59:59.999Z)", `${D(6)}T16:59:59.999Z`],
    ["offset +00:00 (07:00 UTC = 14:00 WIB)", `${D(5)}T07:00:00+00:00`],
    ["offset +00:00 pukul 17:00 UTC = 00:00 WIB hari berikutnya", `${D(5)}T17:00:00+00:00`],
    ["offset −12:00 (06:59:59 = 18:59:59Z = 01:59:59 WIB esok)", `${D(5)}T06:59:59-12:00`],
    ["offset −05:00 pukul 23:00 = 04:00Z esok = 11:00 WIB esok", `${D(5)}T23:00:00-05:00`],
    ["offset +14:00 pukul 10:00 = 20:00Z kemarin = 03:00 WIB", `${D(5)}T10:00:00+14:00`],
    ["pecahan detik panjang", `${D(5)}T10:00:00.123456789+07:00`],
  ];
  it.each(cases)("%s", async (_label, paidAt) => {
    const p = payload({ payment: { paidAt } });
    const r = await post(p);
    expect(r.status, JSON.stringify(r.body)).toBe(201);
    const want = wibDate(paidAt.replace(/(\.\d{3})\d+/, "$1"));
    const row = await orderRow(orderOf(p));
    expect(row.payments[0]!.paymentDate.toISOString().slice(0, 10)).toBe(want);
    expect(row.invoiceDate.toISOString().slice(0, 10)).toBe(want);
    expect(row.dueDate.toISOString().slice(0, 10), "R7-C6: termin bawaan 4 hari kalender → jatuh tempo = tanggal terbit + 4 (tanggal WIB, bukan UTC)").toBe(addDays(want, 4));
    expect(dataOf(r).invoice.issuedAt).toBe(want);
    expect(dataOf(r).payment.paidAt, "paidAt dikembalikan apa adanya").toBe(paidAt);
  });

  it("instan yang SAMA dinyatakan dengan offset berbeda (+07:00 / Z / +00:00 / −05:00) → satu pembayaran: kiriman ulang bernilai 200 (isi sama), tanpa EXTERNAL_ID_REUSED", async () => {
    const p = payload({ payment: { paidAt: `${D(5)}T14:03:22+07:00` } });
    expect((await post(p)).status).toBe(201);
    for (const alt of [`${D(5)}T07:03:22Z`, `${D(5)}T07:03:22+00:00`, `${D(5)}T02:03:22-05:00`, `${D(5)}T07:03:22.000Z`]) {
      const r = await post(merge(p, { payment: { paidAt: alt } }));
      expect(r.status, alt).toBe(200);
    }
    expect(await prisma.payment.count()).toBe(1);
    // instan BERBEDA satu milidetik = pembayaran lain dengan ID sama → EXTERNAL_ID_REUSED
    const r = await post(merge(p, { payment: { paidAt: `${D(5)}T07:03:22.001Z` } }));
    expect(r.status).toBe(422);
    expect(errOf(r)?.reason).toBe("EXTERNAL_ID_REUSED");
  });

  it("go-live: tepat 00:00 WIB hari go-live diterima; satu milidetik sebelumnya (23:59:59.999 WIB sehari sebelum) → BEFORE_GO_LIVE (tanpa pengecualian); sama untuk UTC", async () => {
    const edge = await post(payload({ payment: { paidAt: `${GO_LIVE}T00:00:00+07:00` } }));
    expect(edge.status, JSON.stringify(edge.body)).toBe(201);
    const edgeUtc = await post(payload({ payment: { paidAt: `${D(31)}T17:00:00Z` } }));
    expect(edgeUtc.status).toBe(201);
    for (const paidAt of [`${D(31)}T23:59:59.999+07:00`, `${D(31)}T16:59:59.999Z`]) {
      const p = payload({ payment: { paidAt } });
      const before = await counts();
      const r = await post(p);
      expect(r.status).toBe(422);
      expect(errOf(r)?.reason).toBe("BEFORE_GO_LIVE");
      expect(await counts()).toEqual(before);
      expect(await eventsOf(extIdOf(p))).toHaveLength(0);
    }
    expect(await prisma.integrationEvent.count()).toBe(0);
  });

  it("saldo awal akun penerima: hari yang sama (sampai 23:59:59.999 WIB) → ACCOUNT_OPENING_DATE; mulai 00:00 WIB hari berikutnya → diterima", async () => {
    await prisma.cashAccount.update({ where: { id: acct }, data: { openingDate: new Date(`${D(5)}T00:00:00.000Z`) } });
    for (const paidAt of [`${D(5)}T00:00:00+07:00`, `${D(5)}T23:59:59.999+07:00`, `${D(6)}T17:00:00Z`]) {
      const p = payload({ payment: { paidAt } });
      const r = await post(p);
      expect(r.status, paidAt).toBe(409);
      expect(errOf(r)?.reason, paidAt).toBe("ACCOUNT_OPENING_DATE");
      expect(await eventsOf(extIdOf(p)), paidAt).toHaveLength(1);
    }
    expect(await prisma.invoice.count()).toBe(0);
    const ok = await post(payload({ payment: { paidAt: `${D(4)}T00:00:00+07:00` } }));
    expect(ok.status).toBe(201);
  });

  it("kunci buku: tanggal pembayaran TEPAT sama dengan tanggal kunci → BOOKS_CLOSED; sehari sesudahnya → diterima (juga untuk event kedua pada invoice yang sudah ada)", async () => {
    await lockBooksThrough(D(4));
    const sameDay = payload({ payment: { paidAt: `${D(4)}T23:59:59+07:00` } });
    const r = await post(sameDay);
    expect(r.status).toBe(409);
    expect(errOf(r)?.reason).toBe("BOOKS_CLOSED");
    expect(await prisma.invoice.count()).toBe(0);
    expect(await prisma.customer.count({ where: { externalSource: "web-utama" } })).toBe(0);
    const dayAfter = payload({ payment: { paidAt: `${D(3)}T00:00:00+07:00` } });
    expect((await post(dayAfter)).status).toBe(201);
    // event kedua pesanan itu bertanggal ≤ kunci → ditolak walau invoice-nya sendiri sah
    const early = next(dayAfter, { payment: { paidAt: `${D(4)}T10:00:00+07:00` } });
    const r2 = await post(early);
    expect(r2.status).toBe(409);
    expect(errOf(r2)?.reason).toBe("BOOKS_CLOSED");
    expect(await prisma.payment.count()).toBe(1);
  });

  it("event TIDAK berurutan (pembayaran lebih awal tiba belakangan): kedua diterima; invoice bertanggal event pertama yang diproses; tanggal pembayaran masing-masing benar; ledger & rekonsiliasi bersih", async () => {
    const later = payload({ payment: { paidAt: `${D(2)}T10:00:00+07:00` } });
    expect((await post(later)).status).toBe(201);
    const earlier = next(later, { payment: { paidAt: `${D(5)}T10:00:00+07:00`, amount: 500_000, grossAmount: 504_440 } });
    const r = await post(earlier);
    expect(r.status, JSON.stringify(r.body)).toBe(201);
    const row = await orderRow(orderOf(later));
    expect(row.invoiceDate.toISOString().slice(0, 10)).toBe(D(2));
    expect(row.payments.map((x) => x.paymentDate.toISOString().slice(0, 10)).sort()).toEqual([D(5), D(2)].sort());
    expect(Number(row.paidAmount)).toBe(1_500_000);
    expect((await getTrialBalance(fx.finance, { to: TODAY })).balanced).toBe(true);
    expect((await pdfOf(orderOf(later))).d.paidAsOf).toBe(1_500_000);
    const rec = runReconcile();
    expect(rec.code, rec.out).toBe(0);
  }, 120_000);

  it("paidAt di masa depan: > 5 menit → PAID_AT_IN_FUTURE (pengecualian); tahun 9000 juga PAID_AT_IN_FUTURE (bukan BEFORE_GO_LIVE yang menyesatkan)", async () => {
    const soon = new Date(Date.now() + 2 * 3_600_000).toISOString();
    const r = await post(payload({ payment: { paidAt: soon } }));
    expect(r.status).toBe(422);
    expect(errOf(r)?.reason).toBe("PAID_AT_IN_FUTURE");
    const far = payload({ payment: { paidAt: "9000-06-15T10:00:00Z" } });
    const r2 = await post(far);
    expect(r2.status).toBe(422);
    expect(errOf(r2)?.reason).toBe("PAID_AT_IN_FUTURE");
    expect(await prisma.invoice.count()).toBe(0);
  });
});

// ═════════════════════════════════════ 3. PEMBUKUAN ═════════════════════════════════════

describe("pembukuan: jurnal, neraca saldo, kas, pemeriksaan pembayaran, refund/pembalikan, rekonsiliasi", () => {
  /** 3 pembayaran dari 2 pesanan: DP 1jt + DP 500rb (pesanan A), penuh 3,25jt (pesanan B). */
  async function seedThree() {
    const a = payload({ registration: { participant: { email: "a@example.com" } } });
    const b = payload({ registration: { participant: { email: "b@example.com" }, program: { id: 18, title: "Program B" } }, payment: { kind: "penuh", amount: 3_250_000, grossAmount: 3_254_440, paidAt: `${D(1)}T09:00:00+07:00` } });
    const a2 = next(a, { payment: { amount: 500_000, grossAmount: 504_440, paidAt: `${D(1)}T10:00:00+07:00` } });
    for (const e of [a, b, a2]) expect((await post(e)).status).toBe(201);
    return { a, b, a2 };
  }

  it("buku besar: tiap pembayaran Dr akun penerima / Cr 4-1100 sebesar nominal PROGRAM; neraca saldo seimbang; saldo akun = Σ; buku besar akun harian benar", async () => {
    await seedThree();
    const tb = await getTrialBalance(fx.finance, { to: TODAY });
    const row = (code: string) => tb.rows.find((r) => r.code === code);
    expect(row("1-1210")).toMatchObject({ debit: 4_750_000, credit: 0 });
    expect(row("4-1100")).toMatchObject({ debit: 0, credit: 4_750_000 });
    expect(tb.balanced).toBe(true);
    const gl = await getGeneralLedger(fx.finance, { accountId: acctCoa, from: OPENING, to: TODAY });
    expect(gl.closing).toBe(4_750_000);
    expect(gl.rows.filter((x) => x.source === "INVOICE_PAYMENT")).toHaveLength(3);
    expect((await listCashAccounts(fx.finance)).find((x) => x.id === acct)!.balance).toBe(4_750_000);
    const gl4 = await getGeneralLedger(fx.finance, { accountId: fx.coa["4-1100"]!, from: OPENING, to: TODAY });
    expect(gl4.rows.filter((x) => x.source === "INVOICE_PAYMENT")).toHaveLength(3);
    expect(await prisma.journalEntry.count(), "basis kas: tak ada jurnal manual otomatis dari integrasi").toBe(0);
  });

  it("payment-cash & dashboard menghitung pembayaran mesin sebagai UANG MASUK: dihitung sebagai kas = riwayat = Σ; tak ada yang 'tidak dihitung'; selisih 0", async () => {
    await seedThree();
    const pc = await loadInvoicePaymentCash({ from: D(10), to: TODAY });
    expect(pc.total.history).toBe(4_750_000);
    expect(pc.total.counted).toEqual({ count: 3, amount: 4_750_000 });
    expect(Object.values(pc.total.notCounted).every((b) => b.amount === 0 && b.count === 0)).toBe(true);
    expect(pc.total.difference).toBe(0);
    const dash = await getDashboard(fx.finance, { from: D(10), to: TODAY });
    expect(dash.receivedAmount).toBe(4_750_000);
    expect(dash.paymentCash).toMatchObject({ countedAmount: 4_750_000, difference: 0, notCounted: { beforeOpening: 0, noAccount: 0, skippedReversal: 0 } });
    expect(dash.issuedCount).toBe(2);
    expect(dash.invoicedAmount).toBe(6_500_000);
    expect(dash.outstandingAmount).toBe(1_750_000); // A: 3,25jt − 1,5jt ; B lunas
    expect(dash.paidCount).toBe(1);
  });

  it("mesin pemeriksaan pembayaran TIDAK menandai pembayaran mesin sebagai bendera merah (tak perlu perhatian, ringkasan nol); [R7-C2, #113] satu-satunya bendera = PERINGATAN 'menunggu settlement Midtrans' karena belum dicocokkan dengan laporan settlement", async () => {
    await seedThree();
    const items = await loadPaymentChecks(prisma);
    expect(items).toHaveLength(3);
    for (const it of items) {
      // R7-C2: dulu `[]` (pembayaran web dianggap terbukti begitu diterima); kini belum terbukti sampai COCOK dengan laporan settlement — peringatan saja, bukan temuan.
      expect(it.flags, `bendera pada ${it.invoiceNumber}`).toEqual(["SETTLEMENT_PENDING"]);
      expect(it.accountProof).toBe("EXTERNAL_PENDING");
      expect(it.needsAttention).toBe(false);
      expect(it.open).toEqual([]);
    }
    expect((await listPaymentChecks(fx.finance)).summary).toMatchObject({ total: 3, open: 0, settlement: { pending: 3, mismatch: 0, matched: 0 } });
  });

  it("pelunasan MANUAL Finance ke akun LAIN (BCA) setelah DP web (alur fase 1 yang disarankan sistem): pembayaran mesin tetap TIDAK ditandai merah, juga pembayaran manualnya tak salah ditandai gara-gara akun Midtrans", async () => {
    const p = payload();
    const r = await post(p);
    const bca = fx.bankAcctId;
    await recordPayment(fx.finance, { invoiceId: dataOf(r).invoice.id, paymentDate: TODAY, amount: 2_250_000, method: "Transfer", cashAccountId: bca, requestKey: randomUUID() });
    const items = await loadPaymentChecks(prisma);
    const web = items.find((i) => i.method.startsWith("Midtrans"))!;
    expect(web, "baris pembayaran mesin ditemukan").toBeTruthy();
    expect(web.flags, JSON.stringify(web.notes)).not.toContain("ACCOUNT_UNPROVEN");
    expect(web.needsAttention, JSON.stringify(web.notes)).toBe(false);
  });

  it("entri kas manual yang MIRIP → pembayaran mesin tetap tercatat dengan duplicateOverrideReason (AUTO:…) dan masuk audit; mesin pemeriksaan menandainya sebagai kemungkinan ganda (keputusan D7), bukan menolak", async () => {
    const cash = await createEntry(fx.finance, {
      requestKey: randomUUID(), entryDate: D(4), cashAccountId: acct, counterAccountId: fx.coa["4-2200"], direction: "IN", amount: 1_000_000, description: "Setoran lain yang mirip",
    }, { requireKey: true });
    const p = payload();
    const r = await post(p);
    expect(r.status).toBe(201);
    const row = await prisma.payment.findFirstOrThrow({ where: { externalRef: extIdOf(p) } });
    expect(row.duplicateOverrideReason).toBe(`AUTO: pembayaran web-utama terverifikasi ${pay(p).midtrans.transactionId}; mirip entri kas ${cash.id}`);
    expect(JSON.stringify((await audit("integration.participant-payment.recorded"))[0]!.after)).toContain(cash.id);
    const it = (await loadPaymentChecks(prisma)).find((i) => i.paymentId === row.id)!;
    expect(it.flags).toContain("POSSIBLE_DUPLICATE");
  });

  it("duplicate heuristics (D7) tidak pernah menolak 2 peserta berbeda bernominal sama pada akun & hari yang sama — juga 6 serentak; tak satu pun diberi penanda duplikat", async () => {
    const evs = Array.from({ length: 6 }, (_, i) => payload({ registration: { participant: { email: `kembar${i}@example.com`, name: `Kembar ${i}` } } }));
    const rs = await Promise.all(evs.map((e) => post(e)));
    noServerError(rs);
    expect(rs.map((r) => r.status)).toEqual(Array(6).fill(201));
    expect(await prisma.payment.count({ where: { duplicateOverrideReason: { not: null } } })).toBe(0);
    expect(await prisma.payment.count({ where: { amount: 1_000_000n } })).toBe(6);
  });

  it("sebaliknya: entri kas manual yang mirip dengan pembayaran mesin DITAHAN pengamannya (DUPLICATE_SUSPECTED) — pembayaran mesin ikut dihitung sebagai penerimaan serupa", async () => {
    await post(payload());
    const e = await createEntry(fx.finance, {
      requestKey: randomUUID(), entryDate: D(2), cashAccountId: acct, counterAccountId: fx.coa["4-2200"], direction: "IN", amount: 1_000_000, description: "Setoran mirip",
    }, { requireKey: true }).then(() => null, (x: unknown) => x as AppError);
    expect(e).toBeInstanceOf(AppError);
    expect(e!.code).toBe("DUPLICATE_SUSPECTED");
  });

  it("Finance MEMBALIK pembayaran asal-web: dibayar turun, status UNPAID, GET status reversed:true, buku besar saldo kembali 0; kiriman ulang externalId yang sama tetap 200 (tidak dicatat ulang); event 'penuh' baru diterima", async () => {
    const p = payload();
    const first = dataOf(await post(p));
    const row = await orderRow(orderOf(p));
    await reversePayment(fx.finance, at(row.payments, 0).id, { reason: "Salah catat uji pembalikan" });
    const inv = await prisma.invoice.findUniqueOrThrow({ where: { id: first.invoice.id } });
    expect(Number(inv.paidAmount)).toBe(0);
    expect(inv.paymentStatus).toBe("UNPAID");
    const st = (await getStatus(orderOf(p))).body.data as { invoice: InvoiceData; payments: { reversed: boolean; amount: number }[] };
    expect(st.invoice).toMatchObject({ paid: 0, balance: 3_250_000, paymentStatus: "UNPAID", documentType: "INVOICE" });
    expect(st.payments).toHaveLength(1);
    expect(st.payments[0]).toMatchObject({ reversed: true, amount: 1_000_000 });
    const tb = await getTrialBalance(fx.finance, { to: TODAY });
    const r1210 = tb.rows.find((r) => r.code === "1-1210");
    expect((r1210?.debit ?? 0) - (r1210?.credit ?? 0), "saldo akun penerima setelah pembalikan").toBe(0);
    expect(tb.balanced).toBe(true);
    expect((await listCashAccounts(fx.finance)).find((x) => x.id === acct)!.balance).toBe(0);
    const again = await post(p);
    expect(again.status).toBe(200);
    expect(await prisma.payment.count({ where: { entryType: "PAYMENT" } })).toBe(1);
    const full = await post(next(p, { payment: { kind: "penuh", amount: 3_250_000, grossAmount: 3_254_440 } }));
    expect(full.status, JSON.stringify(full.body)).toBe(201);
    expect(dataOf(full).invoice).toMatchObject({ paid: 3_250_000, paymentStatus: "PAID", documentType: "KWITANSI" });
  });

  it("refundPayment oleh Finance pada pembayaran asal-web bekerja; refund PENUH + batalkan invoice → CANCELLED; GET status & PDF mencerminkannya; pembayaran baru ditolak INVOICE_CANCELLED; saldo akun & neraca konsisten; db:reconcile bersih", async () => {
    const p = payload();
    const first = dataOf(await post(p));
    const row = await orderRow(orderOf(p));
    const refund = await refundPayment(fx.finance, at(row.payments, 0).id, {
      amount: 1_000_000, refundDate: TODAY, method: "Transfer", cashAccountId: acct, reason: "Peserta mengundurkan diri sebelum acara",
      cancelInvoice: { reason: "Pesanan dibatalkan setelah refund penuh" }, requestKey: randomUUID(),
    });
    expect(refund.invoiceCancelled).toBe(true);
    const inv = await prisma.invoice.findUniqueOrThrow({ where: { id: first.invoice.id } });
    expect(inv.status).toBe("CANCELLED");
    expect(Number(inv.paidAmount)).toBe(0);
    const st = (await getStatus(orderOf(p))).body.data as { invoice: InvoiceData };
    expect(st.invoice).toMatchObject({ status: "CANCELLED", balance: 0, documentType: "INVOICE" });
    const { d, buf } = await pdfOf(orderOf(p));
    expect(d.paidAsOf).toBe(0);
    expect(pdfText(buf, "cancelled")).toMatch(/DIBATALKAN/i);
    const late = await post(next(p));
    expect(late.status).toBe(409);
    expect(errOf(late)?.reason).toBe("INVOICE_CANCELLED");
    expect((await listCashAccounts(fx.finance)).find((x) => x.id === acct)!.balance).toBe(0);
    expect((await getTrialBalance(fx.finance, { to: TODAY })).balanced).toBe(true);
    const rec = runReconcile();
    expect(rec.code, rec.out).toBe(0);
    expect(rec.out).toContain("Rekonsiliasi bersih");
  }, 120_000);

  it("refund SEBAGIAN lalu pembalikan refund: invoice tetap terbit; 'dibayar' dan PDF paidAsOf mengikuti ledger; kiriman ulang externalId tetap 200", async () => {
    const p = payload();
    await post(p);
    const row = await orderRow(orderOf(p));
    const rf = await refundPayment(fx.finance, at(row.payments, 0).id, { amount: 400_000, refundDate: TODAY, method: "Transfer", cashAccountId: acct, reason: "Refund sebagian uji", requestKey: randomUUID() });
    expect(Number((await orderRow(orderOf(p))).paidAmount)).toBe(600_000);
    expect((await pdfOf(orderOf(p))).d.paidAsOf).toBe(600_000);
    await reversePayment(fx.finance, rf.id, { reason: "Refund salah catat uji" });
    expect(Number((await orderRow(orderOf(p))).paidAmount)).toBe(1_000_000);
    expect((await post(p)).status).toBe(200);
    expect(await prisma.payment.count({ where: { entryType: "PAYMENT" } })).toBe(1);
  });

  it("db:reconcile (SQL murni) bersih atas data campuran hasil integrasi: DP+DP, penuh, urutan tak berurutan, pembalikan Finance, pembayaran manual", async () => {
    const { a, b } = await seedThree();
    const rowA = await orderRow(orderOf(a));
    await reversePayment(fx.finance, at(rowA.payments, 1).id, { reason: "Salah catat DP kedua uji" });
    await recordPayment(fx.finance, { invoiceId: rowA.id, paymentDate: TODAY, amount: 200_000, method: "Tunai", cashAccountId: fx.cashAcctId, requestKey: randomUUID() });
    await post(fresh(77, { registration: { pricing: { programPrice: 750_000, discountAmount: 0, totalBill: 750_000 } }, payment: { kind: "penuh", amount: 750_000, grossAmount: 754_440, paidAt: `${D(9)}T00:00:00+07:00` } }));
    expect(orderOf(b)).toBeTruthy();
    const rec = runReconcile();
    expect(rec.code, rec.out).toBe(0);
    expect(rec.out).toContain("Rekonsiliasi bersih");
    expect(rec.out).toMatch(/Saldo kas\/bank.*Midtrans \(dalam penyelesaian\)=\d+/);
  }, 120_000);
});

// ═════════════════════════════════════ 4. KEAMANAN & ROBUSTNESS ═════════════════════════════════════

describe("keamanan lapisan mesin untuk endpoint ini: tidak ada yang tersimpan pada penolakan", () => {
  const nothingStored = async (fn: () => Promise<void>) => {
    const before = await counts();
    await fn();
    expect(await counts()).toEqual(before);
    expect(await prisma.integrationEvent.count()).toBe(0);
  };

  it("tanda tangan salah (rahasia lain) → 401; badan diubah setelah ditandatangani → 401; path lain → 401; kunci tak dikenal → 401 dengan jawaban yang sama", async () => {
    await nothingStored(async () => {
      const p = payload();
      const wrongSecret = await post(p, {}, { keyId: creds.keyId, secret: "fmss_" + "1".repeat(43) });
      expect(wrongSecret.status).toBe(401);
      const req = machineRequest(creds, { path: BASE, json: p });
      const tampered = await POST(new Request(req.url, { method: "POST", headers: req.headers, body: JSON.stringify(merge(p, { payment: { amount: 2_000_000, grossAmount: 2_004_440 } })) }));
      expect(tampered.status).toBe(401);
      const req2 = machineRequest(creds, { path: BASE, json: p });
      const otherPath = await POST(new Request(`${req2.url}/lain`, { method: "POST", headers: req2.headers, body: JSON.stringify(p) }));
      expect(otherPath.status).toBe(401);
      const unknown = await post(p, {}, { keyId: "fmsk_" + "a".repeat(20), secret: creds.secret });
      expect(unknown.status).toBe(401);
      expect(unknown.body.error?.code).toBe(wrongSecret.body.error?.code);
      expect(unknown.body.error?.message).toBe(wrongSecret.body.error?.message);
    });
  });

  it("tanda tangan kedaluwarsa (10 menit lalu) dan dari masa depan → 401 TIMESTAMP_SKEW; nonce yang diulang → 401 NONCE_REPLAYED (pembayaran tak tercatat dua kali walau badan sama)", async () => {
    await nothingStored(async () => {
      const old = await post(payload(), { now: Date.now() - 10 * 60_000 });
      expect(old.status).toBe(401);
      expect(old.body.error?.code).toBe("TIMESTAMP_SKEW");
      const future = await post(payload(), { now: Date.now() + 10 * 60_000 });
      expect(future.status).toBe(401);
      expect(future.body.error?.code).toBe("TIMESTAMP_SKEW");
    });
    const p = payload();
    const nonce = randomUUID().replace(/-/g, "");
    const a = await post(p, { nonce });
    expect(a.status).toBe(201);
    const b = await post(next(p), { nonce }); // badan berbeda pun ditolak: nonce sekali pakai
    expect(b.status).toBe(401);
    expect(b.body.error?.code).toBe("NONCE_REPLAYED");
    expect(await prisma.payment.count()).toBe(1);
  });

  it("scope kurang → 403 FORBIDDEN (POST tanpa :write; GET tanpa :read); kredensial DICABUT → 401 untuk POST/GET/PDF; tak ada yang tersimpan", async () => {
    const ro = await makeCredential({ scopes: ["participant-payments:read"] }, "Hanya baca");
    const wo = await makeCredential({ scopes: ["participant-payments:write"] }, "Hanya tulis");
    const p = payload();
    await nothingStored(async () => {
      const r = await post(p, {}, ro);
      expect(r.status).toBe(403);
      expect(r.body.error?.code).toBe("FORBIDDEN");
    });
    expect((await post(p, {}, wo)).status).toBe(201);
    expect((await getStatus(orderOf(p), wo)).status).toBe(403);
    expect((await getPdf(orderOf(p), wo)).status).toBe(403);
    // R7-C5: scope baca saja tidak cukup untuk membaca pesanan kredensial lain (wo yang membuatnya) → 404 seragam; kredensial berscope tulis+baca membaca pesanannya sendiri → 200
    expect((await getStatus(orderOf(p), ro)).status).toBe(404);
    expect((await getPdf(orderOf(p), ro)).status).toBe(404);
    const own = payload();
    expect((await post(own)).status).toBe(201);
    expect((await getStatus(orderOf(own))).status).toBe(200);
    expect((await getStatus(orderOf(own), ro)).status).toBe(404);
    await revokeApiClient(fx.admin, ro.id, { reason: "Dicabut untuk uji" });
    expect((await getStatus(orderOf(p), ro)).status).toBe(401);
    expect((await getPdf(orderOf(p), ro)).status).toBe(401);
    await revokeApiClient(fx.admin, creds.id, { reason: "Dicabut untuk uji" });
    const before = await counts();
    const r = await post(next(p));
    expect(r.status).toBe(401);
    expect(await counts()).toEqual(before);
  });

  it("IP tak diizinkan → 403 FORBIDDEN_IP; IP terdaftar → 201; tanpa IP terbaca (tak ada header proxy) → 403; PATCH nama kredensial tidak mengosongkan daftar IP", async () => {
    await updateApiClient(fx.admin, creds.id, { allowedIps: ["10.1.2.3"] });
    await updateApiClient(fx.admin, creds.id, { name: "Web utama — nama baru" });
    expect((await prisma.apiClient.findUniqueOrThrow({ where: { id: creds.id } })).allowedIps).toEqual(["10.1.2.3"]);
    const p = payload();
    await nothingStored(async () => {
      const bad = await post(p, { extra: { "x-test-ip": "10.9.9.9" } });
      expect(bad.status).toBe(403);
      expect(bad.body.error?.code).toBe("FORBIDDEN_IP");
      const none = await post(p);
      expect(none.status).toBe(403);
    });
    const ok = await post(p, { extra: { "x-test-ip": "10.1.2.3" } });
    expect(ok.status).toBe(201);
    expect((await prisma.auditLog.findMany({ where: { action: "payment.record" } }))[0]!.ip, "IP pengirim tercatat pada audit atas nama pengguna sistem").toBe("10.1.2.3");
  });

  it("badan > 1 MB → 413 PAYLOAD_TOO_LARGE; ~900 KB berisi field tak dikenal → diabaikan dan diproses 201; JSON tidak valid / kosong / bukan objek → 400/422 (bukan 500); Content-Type salah → 400", async () => {
    await nothingStored(async () => {
      const huge = await post(merge(payload(), { pad: "x".repeat(1_100_000) }));
      expect(huge.status).toBe(413);
      expect(huge.body.error?.code).toBe("PAYLOAD_TOO_LARGE");
      const bad = await raw("{ ini bukan json");
      expect(bad.status).toBe(400);
      expect(bad.body.error?.code).toBe("BAD_REQUEST");
      expect((await raw("")).status).toBe(400);
      for (const body of ["[]", "null", "123", "\"teks\"", "true", "{}", "{\"registration\":null,\"payment\":null}", "{\"registration\":[],\"payment\":\"x\"}"]) {
        const r = await raw(body);
        expect([400, 422], `${body} → ${r.status}`).toContain(r.status);
        expect(r.status).toBeLessThan(500);
      }
      const ct = await post(payload(), { noContentType: true });
      expect(ct.status).toBe(400);
      const base = machineRequest(creds, { path: BASE, json: payload() });
      const h = new Headers(base.headers);
      h.set("content-type", "text/plain");
      const wrongCt = await POST(new Request(base.url, { method: "POST", headers: h, body: await base.text() }));
      expect(wrongCt.status).toBe(400);
    });
    const p = payload();
    const padded = await post(merge(p, { extra: { a: 1 }, registration: { surprise: "x".repeat(900_000), participant: { favoriteColor: "biru" } }, payment: { couponX: 1 } }));
    expect(padded.status, JSON.stringify(padded.body).slice(0, 200)).toBe(201);
  });

  it("kunci prototipe ('__proto__', 'constructor') dalam badan: diabaikan, tidak mencemari objek, tidak menggagalkan", async () => {
    const p = payload();
    const body = JSON.stringify(p).replace('"registration":{', '"registration":{"__proto__":{"polluted":true},"constructor":{"x":1},');
    const r = await raw(body);
    expect(r.status, JSON.stringify(r.body)).toBe(201);
    expect(({} as Json).polluted).toBeUndefined();
    expect(Object.prototype.hasOwnProperty.call(Object.prototype, "polluted")).toBe(false);
  });
});

describe("injeksi & karakter aneh: tidak merusak DB, PDF, atau respons; tidak ada 500", () => {
  const withName = (name: string) => payload({ registration: { participant: { name, email: `u${randomUUID().slice(0, 8)}@example.com` } } });

  it.each([
    ["HTML/script & tanda kutip", "<script>alert(1)</script> & \"Budi\" 'x' <img src=x onerror=1>"],
    ["injeksi SQL", "Robert'); DROP TABLE invoices;--"],
    ["emoji (pasangan surrogate)", "Budi 😀🎉 Santoso 👨‍👩‍👧"],
    ["hanya emoji", "😀😀"],
    ["RTL override & penanda arah", "Budi \u202Eosnatnas\u202C \u200F\u200E"],
    ["Arab/Ibrani", "محمد علي — דוד"],
    ["CJK / Devanagari / Cyrillic", "张伟 राहुल Иван"],
    ["huruf bertanda gabung (NFD)", "Jose\u0301 Mu\u0308ller"],
    ["karakter kontrol & tab", "Bu\tdi\u0007 San\u001Ftoso"],
    ["150 karakter tanpa spasi", "W".repeat(150)],
    ["150 emoji (300 unit UTF-16)", "😀".repeat(75)],
    ["templat/format string", "${7*7} {{7*7}} %s %n %(x)s"],
  ])("nama: %s → 201; tersimpan persis (spasi dilipat), respons & PDF terbentuk tanpa kesalahan", async (_label, name) => {
    const p = withName(name);
    const r = await post(p);
    expect(r.status, JSON.stringify(r.body)).toBe(201);
    const want = name.replace(/\s+/g, " ").trim();
    expect(dataOf(r).customer.name).toBe(want);
    const row = await orderRow(orderOf(p));
    expect(row.customer.name).toBe(want);
    expect(row.customerNameSnapshot).toBe(want);
    expect(JSON.stringify(row.items[0]!.description)).not.toMatch(/[\r\n]/);
    const { d, buf } = await pdfOf(orderOf(p));
    expect(d.filename).toMatch(/^Invoice_[A-Za-z0-9._-]+_[A-Za-z0-9_]*\.pdf$/);
    expect(d.filename).not.toMatch(/[\r\n"/\\;]/);
    expect(pdfText(buf, "inj").length).toBeGreaterThan(50);
    expect(await prisma.invoice.count()).toBe(1);
  });

  it("nama berawalan = + - @ (injeksi formula CSV/Excel) dari peserta web: ekspor daftar invoice menetralkannya dengan apostrof di CSV dan menyimpannya sebagai teks (bukan rumus) di XLSX", async () => {
    const names = ["=HYPERLINK(\"http://jahat.example\",\"klik\")", "@SUM(1+1)", "+1+1", "-2+3", "=cmd|' /C calc'!A0"];
    for (const name of names) expect((await post(withName(name))).status, name).toBe(201);
    const { exportInvoiceList } = await import("@/server/services/export-invoices");
    const csv = (await exportInvoiceList(fx.finance, {}, "csv")).body.toString("utf8");
    for (const name of names) {
      expect(csv, name).toContain(`'${name}`.replace(/"/g, '""'));
      expect(csv).not.toMatch(new RegExp(`(^|,)${name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&").replace(/"/g, '""')}`, "m"));
    }
    const ExcelJS = (await import("exceljs")).default;
    const wb = new ExcelJS.Workbook();
    await wb.xlsx.load((await exportInvoiceList(fx.finance, {}, "xlsx")).body as unknown as ArrayBuffer);
    const customers: unknown[] = [];
    wb.worksheets[0]!.eachRow((row) => { customers.push(row.getCell(3).value); });
    for (const name of names) {
      const cell = customers.find((v) => typeof v === "string" && v.includes(name.slice(1)));
      expect(typeof cell, name).toBe("string"); // bukan objek { formula }
    }
  });

  it("CRLF dalam nama (injeksi header/baris): dilipat menjadi satu baris di nama tersimpan, deskripsi, nama berkas; tanpa CR/LF di mana pun", async () => {
    const p = withName("Budi\r\nSantoso\r\nBcc: korban@example.com");
    const r = await post(p);
    expect(r.status).toBe(201);
    expect(dataOf(r).customer.name).toBe("Budi Santoso Bcc: korban@example.com");
    const { d } = await pdfOf(orderOf(p));
    expect(d.filename).not.toMatch(/[\r\n]/);
    r.res.headers.forEach((v, k) => expect(`${k}:${v}`).not.toMatch(/[\r\n]/));
  });

  it("nama 151 karakter → 422 batas bentuk; NUL → 422; hanya spasi/1 karakter → 422; semuanya tanpa reason, tanpa pengecualian, tanpa jejak", async () => {
    for (const [name, path] of [["W".repeat(151), "registration.participant.name"], ["Bu\u0000di", "registration.participant.name"], ["   ", "registration.participant.name"], ["B", "registration.participant.name"]] as const) {
      const before = await counts();
      const r = await post(withName(name));
      expect(r.status, name).toBe(422);
      expect(errOf(r)?.reason ?? null).toBeNull();
      expect(Object.keys(errOf(r)?.fieldErrors ?? {})).toContain(path);
      expect(await counts()).toEqual(before);
    }
    expect(await prisma.integrationEvent.count()).toBe(0);
  });

  it.each([
    ["registration.participant.name", { registration: { participant: { name: "Bu\uD800di" } } }],
    ["registration.participant.name (pasangan surrogate terbelah)", { registration: { participant: { name: "Budi \uDE00" } } }],
    ["registration.program.title", { registration: { program: { title: "Kelas \uD83D" } } }],
    ["payment.externalId", { payment: { externalId: "midtrans:\uD800abc" } }],
    ["payment.midtrans.transactionId", { payment: { midtrans: { transactionId: "trx-\uD800" } } }],
    ["payment.midtrans.orderId", { payment: { midtrans: { orderId: "ord-\uD800" } } }],
  ])("surrogate TUNGGAL (JSON \\ud800) pada %s → 422 bentuk (bukan 500 yang diulang web tanpa akhir); tak ada yang tersimpan", async (path, over) => {
    const path0 = path.split(" ")[0]!;
    const before = await counts();
    const r = await post(payload(over as Json));
    expect(r.status, JSON.stringify(r.body)).toBe(422);
    expect(errOf(r)?.code).toBe("VALIDATION");
    expect(Object.keys(errOf(r)?.fieldErrors ?? {})).toContain(path0);
    expect(await counts()).toEqual(before);
    expect(await prisma.integrationEvent.count()).toBe(0);
    expect(await prisma.apiIdempotency.count({ where: { state: "IN_PROGRESS" } }), "kunci idempotensi tidak menggantung").toBe(0);
  });

  it("surrogate tunggal pada field OPSIONAL (instansi, telepon, kode promo) tidak menggagalkan pesanan berbayar: diganti U+FFFD (telepon yang tak lolos aturan FMS dibuang); emoji utuh tidak terpengaruh", async () => {
    const p = payload({ registration: { participant: { institution: "PT \uD800 Maju 😀", phone: "0812\uDC00" }, pricing: { promoCode: "X\uD83D" } } });
    const r = await post(p);
    expect(r.status, JSON.stringify(r.body)).toBe(201);
    const row = await orderRow(orderOf(p));
    expect(row.customer.internalNote).toBe("Instansi: PT \uFFFD Maju 😀");
    expect(row.customer.phone).toBeNull();
    expect(((await prisma.payment.findFirstOrThrow({ where: { externalRef: extIdOf(p) } })).externalMeta as Json).promoCode).toBe("X\uFFFD");
  });

  it("email: huruf besar/tanda + dan titik valid disimpan huruf kecil & dipangkas; bentuk salah (spasi, CRLF, tanda kurung, dua alamat, tanpa TLD, unicode) → 422 bentuk", async () => {
    const good = payload({ registration: { participant: { email: "  Nama.Belakang+Tag@Sub.Example.COM  " } } });
    const r = await post(good);
    expect(r.status).toBe(201);
    expect(dataOf(r).customer.email).toBe("nama.belakang+tag@sub.example.com");
    expect((await prisma.customer.findFirstOrThrow({ where: { externalSource: "web-utama" } })).externalRef).toBe("nama.belakang+tag@sub.example.com");
    for (const email of ["a b@example.com", "a@example.com\r\nBcc: z@z.com", "<a@example.com>", "a@example.com; b@example.com", "a@b", "ü@example.com", "a@@example.com", "", "   ", "@example.com", "a@example.com\u0000"]) {
      const bad = await post(payload({ registration: { participant: { email } } }));
      expect(bad.status, JSON.stringify(email)).toBe(422);
      expect(Object.keys(errOf(bad)?.fieldErrors ?? {})).toContain("registration.participant.email");
    }
    expect(await prisma.invoice.count()).toBe(1);
  });

  it("telepon/instansi/promo aneh: telepon tak lolos aturan FMS dibuang DIAM-DIAM (pesanan berbayar tidak gagal); instansi & promo tersimpan utuh sebagai teks; HTML tidak diinterpretasi", async () => {
    const p = payload({ registration: { participant: { phone: "<b>bukan telepon</b>", institution: "<i>PT</i> 'Maju' \"Jaya\" 😀" }, pricing: { promoCode: "<script>x</script>" } } });
    const r = await post(p);
    expect(r.status).toBe(201);
    const row = await orderRow(orderOf(p));
    expect(row.customer.phone).toBeNull();
    expect(row.customer.internalNote).toBe("Instansi: <i>PT</i> 'Maju' \"Jaya\" 😀");
    const meta = (await prisma.payment.findFirstOrThrow({ where: { externalRef: extIdOf(p) } })).externalMeta as Json;
    expect(meta.promoCode).toBe("<script>x</script>");
  });

  it("judul program ekstrem: 1000 karakter tanpa spasi, emoji, HTML, satu karakter → semua 201 dengan PDF sah; produk dipotong ≤ 160 karakter; 1001 karakter → 422", async () => {
    let id = 3000;
    for (const title of ["A".repeat(1000), "Kursus 😀 K3 \u202E", "<b>Tebal</b>&amp;", "X", "Baris\nBaru\n\nDua"]) {
      const p = payload({ registration: { program: { id: ++id, title }, participant: { email: `t${id}@example.com` } } });
      const r = await post(p);
      expect(r.status, title.slice(0, 20)).toBe(201);
      expect((await pdfOf(orderOf(p))).buf.length).toBeGreaterThan(500);
    }
    expect((await prisma.product.findFirstOrThrow({ where: { code: "WEB-3001" } })).name.length).toBeLessThanOrEqual(160);
    expect((await post(payload({ registration: { program: { title: "A".repeat(1001) } } }))).status).toBe(422);
  }, 120_000);
});

describe("GET: parameter orderId, bentuk respons, dan batas data", () => {
  it("orderId bukan UUID → 422 (status & pdf) dengan fieldErrors.orderId; UUID tak dikenal → 404 INVOICE_NOT_FOUND; UUID huruf besar dinormalkan → 200", async () => {
    const p = payload();
    await post(p);
    for (const bad of ["bukan-uuid", "%20", "9b1f2c1e3a454c0e9d3b0f6a7e1b2c3d", "..%2f..", "a".repeat(2000)]) {
      for (const call of [getStatus, getPdf]) {
        const r = await call(bad);
        expect(r.status, `${bad.slice(0, 20)}`).toBe(422);
        expect(errOf(r)?.code).toBe("VALIDATION");
      }
    }
    const missing = await getStatus(randomUUID());
    expect(missing.status).toBe(404);
    expect(errOf(missing)).toMatchObject({ code: "NOT_FOUND", reason: "INVOICE_NOT_FOUND" });
    expect((await getPdf(randomUUID())).status).toBe(404);
    expect((await getStatus(orderOf(p).toUpperCase())).status).toBe(200);
    expect((await getPdf(orderOf(p).toUpperCase())).status).toBe(200);
  });

  it("respons tidak pernah memuat BigInt mentah: seluruh angka POST/GET status/GET pdf bertipe number; tidak ada kolom internal bocor (telepon, catatan internal, akun, pengguna)", async () => {
    const p = payload();
    const post1 = await post(p);
    const status = await getStatus(orderOf(p));
    const walk = (v: unknown, where: string) => {
      if (typeof v === "bigint") throw new Error(`BigInt di ${where}`);
      if (isObj(v)) for (const [k, x] of Object.entries(v)) walk(x, `${where}.${k}`);
      if (Array.isArray(v)) v.forEach((x, i) => walk(x, `${where}[${i}]`));
    };
    walk(post1.body, "post"); walk(status.body, "status");
    const inv = (status.body.data as { invoice: InvoiceData }).invoice;
    for (const k of ["total", "paid", "balance"] as const) expect(typeof inv[k]).toBe("number");
    expect(Object.keys(dataOf(post1)).sort()).toEqual(["created", "customer", "invoice", "payment"]);
    expect(Object.keys(dataOf(post1).customer).sort()).toEqual(["email", "id", "name"]);
    // v1.1 menambah (aditif) credited, payable, settledByCreditNote; tidak ada kolom internal lain
    expect(Object.keys(dataOf(post1).invoice).sort()).toEqual(["balance", "credited", "documentType", "dueDate", "id", "issuedAt", "number", "paid", "payable", "paymentStatus", "settledByCreditNote", "status", "total"]);
    const text = JSON.stringify(status.body) + JSON.stringify(post1.body);
    expect(text).not.toContain("08123456789");
    expect(text).not.toContain("PT Maju Jaya");
    expect(text).not.toContain(acct);
    expect(text).not.toContain(creds.systemUserId ?? "—");
    expect(text).not.toMatch(/\d+n\b/);
  });

  it("R7-C5 (temuan audit P7-3, sebelumnya \"TEMUAN\"): pesanan TERIKAT ke kredensial pembuatnya — kredensial B (scope baca) TIDAK dapat membaca status/PDF pesanan kredensial A (404 seragam), dan kiriman B atas pesanan/ID pembayaran A ditolak tanpa data; A tetap dapat semuanya", async () => {
    const p = payload();
    const first = await post(p);
    const other = await makeCredential({}, "Kredensial lain");
    const st = await getStatus(orderOf(p), other);
    expect(st.status).toBe(404);
    expect(errOf(st)).toMatchObject({ code: "NOT_FOUND", reason: "INVOICE_NOT_FOUND" });
    expect(st.body.data).toBeUndefined();
    expect((await getPdf(orderOf(p), other)).status).toBe(404);
    // ID pembayaran yang sama dari B: ditolak (bukan 200 yang membawa nama/email/nomor invoice milik A); kunci alami global tetap satu baris
    const dup = await post(p, {}, other);
    expect(dup.status).toBe(422);
    expect(errOf(dup)).toMatchObject({ reason: "EXTERNAL_ID_REUSED" });
    expect(dup.body.data).toBeUndefined();
    expect(await prisma.payment.count()).toBe(1);
    // A (pembuat) tidak terpengaruh
    const mine = await getStatus(orderOf(p));
    expect(mine.status).toBe(200);
    expect(Object.keys(mine.body.data as Json).sort()).toEqual(["invoice", "lastChangedAt", "payments"]);
    expect((await getPdf(orderOf(p))).status).toBe(200);
    expect(dataOf(await post(p)).payment.id).toBe(dataOf(first).payment.id);
  });
});

// ═════════════════════════════════════ 5. KOTAK MASUK PENGECUALIAN ═════════════════════════════════════

describe("pengecualian (D12): pencatatan, putar ulang kunci idempotensi, dan Proses ulang vs kiriman ulang web", () => {
  it("alasan dalam daftar masuk kotak (1 baris OPEN per externalId, payload LENGKAP & sah menurut skema); alasan di luar daftar (BEFORE_GO_LIVE), bentuk skema, dan kegagalan autentikasi TIDAK masuk", async () => {
    const recorded: [string, Json][] = [
      ["PRICE_MISMATCH", payload({ registration: { pricing: { totalBill: 3_250_001 } } })],
      ["KIND_MISMATCH", payload({ payment: { amount: 3_250_000, grossAmount: 3_254_440 } })],
      ["KIND_NOT_SUPPORTED", payload({ payment: { kind: "pelunasan" } })],
      ["OVERPAYMENT", payload({ payment: { amount: 3_250_001, grossAmount: 3_254_441 } })],
      ["PAID_AT_IN_FUTURE", payload({ payment: { paidAt: new Date(Date.now() + 3_600_000).toISOString() } })],
    ];
    for (const [reason, p] of recorded) {
      const r = await post(p);
      expect(errOf(r)?.reason, reason).toBe(reason);
      const ev = await eventsOf(extIdOf(p));
      expect(ev, reason).toHaveLength(1);
      expect(ev[0]).toMatchObject({ reason, status: "OPEN", attempts: 1, clientId: creds.id, orderId: orderOf(p) });
      expect(participantPaymentSchema.parse(ev[0]!.requestBody), "payload tersimpan lolos skema lagi").toEqual(participantPaymentSchema.parse(p));
    }
    expect(await prisma.integrationEvent.count()).toBe(recorded.length);
    // tidak dicatat
    const before = await prisma.integrationEvent.count();
    await post(payload({ payment: { paidAt: `${D(40)}T10:00:00+07:00` } })); // BEFORE_GO_LIVE
    await post(payload({ payment: { amount: -5 } }));
    await post(payload(), {}, { keyId: creds.keyId, secret: "fmss_" + "2".repeat(43) });
    await post(payload(), { idem: null });
    expect(await prisma.integrationEvent.count()).toBe(before);
  });

  it("kunci SAMA setelah penolakan memutar ulang galat lama (Idempotent-Replay, percobaan TIDAK naik) — walau penyebabnya sudah diperbaiki; kunci BARU memproses ulang dan menutup baris OPEN", async () => {
    await lockBooksThrough(D(2));
    const p = payload();
    const key = `wp:${extIdOf(p)}`;
    const r1 = await post(p, { idem: key });
    expect(r1.status).toBe(409);
    expect(errOf(r1)?.reason).toBe("BOOKS_CLOSED");
    expect(r1.res.headers.get("idempotent-replay")).toBeNull();
    expect(at(await eventsOf(extIdOf(p)), 0).attempts).toBe(1);
    await lockBooksThrough(null);
    const r2 = await post(p, { idem: key });
    expect(r2.status).toBe(409);
    expect(errOf(r2)?.reason).toBe("BOOKS_CLOSED");
    expect(r2.res.headers.get("idempotent-replay")).toBe("true");
    expect(at(await eventsOf(extIdOf(p)), 0).attempts, "replay tidak menambah percobaan").toBe(1);
    expect(await prisma.invoice.count()).toBe(0);
    const r3 = await post(p, { idem: `${key}:r2` });
    expect(r3.status).toBe(201);
    expect(r3.res.headers.get("idempotent-replay")).toBeNull();
    const ev = at(await eventsOf(extIdOf(p)), 0);
    expect(ev).toMatchObject({ status: "RESOLVED", resolution: "PROCESSED", invoiceId: dataOf(r3).invoice.id });
    expect(ev.resolvedAt).not.toBeNull();
    expect(await prisma.invoice.count()).toBe(1);
  });

  it("penolakan berulang dengan kunci berbeda menaikkan attempts pada SATU baris (bukan baris baru); alasan terbaru menimpa; payload terbaru tersimpan", async () => {
    await lockBooksThrough(D(2));
    const p = payload();
    for (let i = 1; i <= 3; i++) {
      expect((await post(p)).status).toBe(409);
      const ev = await eventsOf(extIdOf(p));
      expect(ev).toHaveLength(1);
      expect(ev[0]!.attempts).toBe(i);
    }
    await lockBooksThrough(null);
    await prisma.companySettings.update({ where: { id: 1 }, data: { invoiceNumberConfirmedAt: null } });
    expect(errOf(await post(p))?.reason).toBe("NUMBERING_NOT_CONFIRMED");
    expect(at(await eventsOf(extIdOf(p)), 0)).toMatchObject({ reason: "NUMBERING_NOT_CONFIRMED", attempts: 4, status: "OPEN" });
  });

  /** Siapkan penolakan BOOKS_CLOSED (baris OPEN) lalu perbaiki penyebabnya. */
  async function rejectedThenFixed(p: Json) {
    await lockBooksThrough(D(2));
    const r = await post(p);
    expect(errOf(r)?.reason).toBe("BOOKS_CLOSED");
    await lockBooksThrough(null);
    return at(await eventsOf(extIdOf(p)), 0);
  }

  it("Proses ulang dulu, lalu kiriman ulang web (kunci baru): invoice, nomor, pembayaran SAMA PERSIS (200, created semua false); tidak ada yang ganda", async () => {
    const p = payload();
    const ev = await rejectedThenFixed(p);
    const res = await reprocessIntegrationException(fx.finance, ev.id, {});
    expect(res.alreadyRecorded).toBe(false);
    const afterReprocess = await counts();
    const row = await orderRow(orderOf(p));
    const resend = await post(p, { idem: `wp:${extIdOf(p)}:r2` });
    expect(resend.status).toBe(200);
    expect(dataOf(resend).invoice.id).toBe(res.invoiceId);
    expect(dataOf(resend).invoice.number).toBe(res.invoiceNumber);
    expect(dataOf(resend).payment.id).toBe(at(row.payments, 0).id);
    expect(dataOf(resend).created).toEqual({ invoice: false, payment: false, customer: false, product: false });
    expect(await counts()).toEqual(afterReprocess);
    expect(at(await eventsOf(extIdOf(p)), 0)).toMatchObject({ status: "RESOLVED", resolution: "PROCESSED", resolvedById: fx.finance.userId });
  });

  it("kiriman ulang web dulu (201), lalu Proses ulang → 409 EXCEPTION_NOT_OPEN (baris sudah ditutup otomatis); tidak ada yang ganda", async () => {
    const p = payload();
    const ev = await rejectedThenFixed(p);
    const resend = await post(p, { idem: `wp:${extIdOf(p)}:r2` });
    expect(resend.status).toBe(201);
    const snap = await counts();
    const e = await reprocessIntegrationException(fx.finance, ev.id, {}).then(() => null, (x: unknown) => x as AppError);
    expect(e).toBeInstanceOf(AppError);
    expect(e!.extra?.reason).toBe("EXCEPTION_NOT_OPEN");
    expect(await counts()).toEqual(snap);
    expect(at(await eventsOf(extIdOf(p)), 0)).toMatchObject({ status: "RESOLVED", resolution: "PROCESSED", resolvedById: null });
  });

  it("Proses ulang dan kiriman ulang web SERENTAK: tepat satu invoice/pembayaran/nomor; keduanya sukses (satu 201, satu 200/alreadyRecorded); baris RESOLVED; tanpa 5xx", async () => {
    for (let round = 0; round < 3; round++) {
      await resetDb();
      fx = await seedFixtures({ finance: true, openingDate: OPENING });
      const coa = await prisma.coaAccount.create({ data: { code: "1-1210", name: "Midtrans (dalam penyelesaian)", type: "ASET", manualEntry: false } });
      acctCoa = coa.id;
      acct = (await prisma.cashAccount.create({ data: { name: "Midtrans (dalam penyelesaian)", kind: "BANK", coaAccountId: coa.id, openingBalance: 0n, openingDate: new Date(`${OPENING}T00:00:00.000Z`) } })).id;
      await markClearing(fx.admin, acct);
      creds = await makeCredential();
      const p = payload();
      const ev = await rejectedThenFixed(p);
      const start = (await counts()).nextNumber;
      const [rep, web] = await Promise.all([
        reprocessIntegrationException(fx.finance, ev.id, {}).then((v) => ({ ok: true as const, v }), (e: unknown) => ({ ok: false as const, e })),
        post(p, { idem: `wp:${extIdOf(p)}:r2` }),
      ]);
      noServerError([web]);
      expect([200, 201]).toContain(web.status);
      if (!rep.ok) expect((rep.e as AppError).extra?.reason, "satu-satunya penolakan yang sah").toBe("EXCEPTION_NOT_OPEN");
      expect(await prisma.invoice.count()).toBe(1);
      expect(await prisma.payment.count()).toBe(1);
      expect((await counts()).nextNumber).toBe(start + 1);
      expect(at(await eventsOf(extIdOf(p)), 0)).toMatchObject({ status: "RESOLVED", resolution: "PROCESSED" });
    }
  }, 120_000);

  it("invoice hasil Proses ulang IDENTIK dengan hasil kiriman web langsung (ekuivalen): semua kolom bermakna sama, pelaku = pengguna sistem kredensial", async () => {
    const x = payload({ registration: { program: { id: 91, title: "Program Kembar" } } });
    const ev = await rejectedThenFixed(x);
    const res = await reprocessIntegrationException(fx.finance, ev.id, {});
    expect(res.invoiceId).toBeTruthy();
    const y = payload({ registration: { program: { id: 91, title: "Program Kembar" } } });
    expect((await post(y)).status).toBe(201);
    const norm = async (orderId: string) => {
      const i = await orderRow(orderId);
      const pay0 = at(i.payments, 0);
      return {
        invoice: {
          status: i.status, invoiceDate: i.invoiceDate, dueDate: i.dueDate, paymentMethod: i.paymentMethod, paymentTermDays: i.paymentTermDays, dueDateBasis: i.dueDateBasis,
          total: i.totalAmount, subtotal: i.subtotalAmount, tax: i.taxAmount, paid: i.paidAmount, balance: i.balanceAmount, paymentStatus: i.paymentStatus, customerId: i.customerId,
          customerNameSnapshot: i.customerNameSnapshot, createdById: i.createdById, issuedById: i.issuedById, bankLabel: i.bankLabel, downPaymentAmount: i.downPaymentAmount,
          externalSource: i.externalSource, reference: i.reference === orderId ? "ORDER" : i.reference,
        },
        items: i.items.map((it) => ({ productCode: it.productCode, description: it.description, quantity: it.quantity.toString(), unit: it.unit, unitPrice: it.unitPrice, discount: it.discountAmount, net: it.netAmount })),
        payment: {
          entryType: pay0.entryType, date: pay0.paymentDate, amount: pay0.amount, method: pay0.method, isDownPayment: pay0.isDownPayment, proofFileId: pay0.proofFileId, cashAccountId: pay0.cashAccountId,
          recordedById: pay0.recordedById, vat: pay0.vatAmount, withholding: pay0.withholdingAmount, override: pay0.duplicateOverrideReason, requestKey: pay0.requestKey,
          meta: { ...(pay0.externalMeta as Json), paidAt: "T", midtrans: "M" },
        },
      };
    };
    expect(await norm(orderOf(x))).toEqual(await norm(orderOf(y)));
    expect((await orderRow(orderOf(x))).createdById).toBe(creds.systemUserId);
    expect(at((await orderRow(orderOf(x))).payments, 0).recordedById).toBe(creds.systemUserId);
  });
});

// ═════════════════════════════════════ 6. PDF ═════════════════════════════════════

describe("PDF: DP vs lunas, judul/watermark, nama berkas, hash, snapshot, nama non-Latin", () => {
  it("DP → INVOICE (Sisa Tagihan 2.250.000, tanpa KWITANSI/LUNAS); sesudah Finance melunasi → KWITANSI + LUNAS, nama berkas 'Kwitansi_…', hash berubah, paidAsOf = total; nama berkas mengikuti nomor invoice", async () => {
    const p = payload();
    const r = await post(p);
    const num = dataOf(r).invoice.number!;
    const dp = await pdfOf(orderOf(p));
    expect(dp.d).toMatchObject({ contentType: "application/pdf", documentType: "INVOICE", paymentStatus: "PARTIAL", paidAsOf: 1_000_000, invoiceNumber: num });
    expect(dp.d.filename).toBe(`Invoice_${numberForFilename(num)}_Budi_Santoso.pdf`);
    const t1 = squash(pdfText(dp.buf, "dp"));
    expect(t1).toContain("INVOICE");
    expect(t1).toContain("SisaTagihan");
    expect(t1).toContain("2.250.000");
    expect(t1).not.toMatch(/KWITANSI|LUNAS/);
    await recordPayment(fx.finance, { invoiceId: dataOf(r).invoice.id, paymentDate: TODAY, amount: 2_250_000, method: "Transfer", cashAccountId: acct, requestKey: randomUUID() });
    const lunas = await pdfOf(orderOf(p));
    expect(lunas.d).toMatchObject({ documentType: "KWITANSI", paymentStatus: "PAID", paidAsOf: 3_250_000 });
    expect(lunas.d.filename).toBe(`Kwitansi_${numberForFilename(num)}_Budi_Santoso.pdf`);
    expect(lunas.d.sha256).not.toBe(dp.d.sha256);
    const t2 = squash(pdfText(lunas.buf, "lunas"));
    expect(t2).toContain("KWITANSI");
    expect(t2).toContain("LUNAS");
    const st = (await getStatus(orderOf(p))).body.data as { invoice: InvoiceData };
    expect(st.invoice).toMatchObject({ documentType: "KWITANSI", paymentStatus: "PAID", paid: 3_250_000 });
  }, 120_000);

  it("pembayaran penuh langsung → KWITANSI + LUNAS pada permintaan PDF pertama; pembalikan oleh Finance → kembali INVOICE tanpa watermark (keadaan TERKINI)", async () => {
    const p = payload({ payment: { kind: "penuh", amount: 3_250_000, grossAmount: 3_254_440 } });
    await post(p);
    const a = await pdfOf(orderOf(p));
    expect(a.d).toMatchObject({ documentType: "KWITANSI", paymentStatus: "PAID", paidAsOf: 3_250_000 });
    expect(squash(pdfText(a.buf, "p1"))).toContain("LUNAS");
    await reversePayment(fx.finance, at((await orderRow(orderOf(p))).payments, 0).id, { reason: "Dibalik untuk uji PDF" });
    const b = await pdfOf(orderOf(p));
    expect(b.d).toMatchObject({ documentType: "INVOICE", paymentStatus: "UNPAID", paidAsOf: 0 });
    expect(squash(pdfText(b.buf, "p2"))).not.toContain("LUNAS");
  }, 120_000);

  it("invoice terbit TANPA pengaturan cap/tanda tangan/logo (snapshot kosong) tetap dirender; perubahan pengaturan perusahaan sesudah terbit TIDAK mengubah PDF lama (snapshot)", async () => {
    const p = payload();
    await post(p);
    const inv = await orderRow(orderOf(p));
    const snap = inv.companySnapshot as { stampFileId: string | null; signatureFileId: string | null; logoFileId: string | null; name: string };
    expect([snap.stampFileId, snap.signatureFileId, snap.logoFileId]).toEqual([null, null, null]);
    const before = squash(pdfText((await pdfOf(orderOf(p))).buf, "snap1"));
    expect(before).toContain(squash("TRILOGIKA EDUTAMA"));
    await prisma.companySettings.update({ where: { id: 1 }, data: { name: "NAMA BARU PERUSAHAAN", signerName: "Penanda Baru" } });
    const after = squash(pdfText((await pdfOf(orderOf(p))).buf, "snap2"));
    expect(after).toContain(squash("TRILOGIKA EDUTAMA"));
    expect(after).not.toContain(squash("NAMA BARU PERUSAHAAN"));
  }, 120_000);

  it("nama pelanggan non-Latin (Mandarin, Arab, Rusia, Devanagari, Thai) → PDF terbentuk, nama berkas aman (hanya [A-Za-z0-9_]), data utuh", async () => {
    for (const name of ["张伟", "محمد علي", "Иван Петров", "राहुल शर्मा", "สมชาย ใจดี"]) {
      const p = payload({ registration: { participant: { name, email: `nl${randomUUID().slice(0, 6)}@example.com` } } });
      const r = await post(p);
      expect(r.status, name).toBe(201);
      expect(dataOf(r).customer.name).toBe(name);
      const { d } = await pdfOf(orderOf(p));
      expect(d.filename).toMatch(/^Invoice_[A-Za-z0-9._-]+_[A-Za-z0-9_]*\.pdf$/);
    }
  }, 120_000);

  it("invoice yang dibatalkan Finance: PDF berwatermark DIBATALKAN, documentType INVOICE, paidAsOf 0; invoice bukan asal-web / pesanan tak dikenal → 404", async () => {
    const p = payload();
    const r = await post(p);
    const row = await orderRow(orderOf(p));
    await reversePayment(fx.finance, at(row.payments, 0).id, { reason: "Dibalik sebelum pembatalan uji" });
    await cancelInvoice(fx.finance, dataOf(r).invoice.id, { reason: "Pesanan dibatalkan uji PDF" });
    const c = await pdfOf(orderOf(p));
    expect(c.d).toMatchObject({ documentType: "INVOICE", paidAsOf: 0 });
    expect(pdfText(c.buf, "cancel")).toMatch(/DIBATALKAN/i);
    expect((await getPdf(randomUUID())).status).toBe(404);
  }, 120_000);
});

// ═════════════════════════════════════ 7. PUTARAN LANJUTAN ═════════════════════════════════════

describe("putaran lanjutan: tekanan, balapan kunci alami, batas kunci idempotensi, PDF paralel, tutup buku", () => {
  it("24 pesanan berbeda serentak (kolam koneksi DB jauh lebih kecil dari beban): semua 201, nomor berurutan tanpa celah, tak ada pembayaran ganda, tak ada 5xx", async () => {
    const start = (await counts()).nextNumber;
    const rs = await Promise.all(Array.from({ length: 24 }, (_, i) => post(fresh(i))));
    noServerError(rs);
    expect(rs.map((r) => r.status)).toEqual(Array(24).fill(201));
    expect((await prisma.invoice.findMany({ orderBy: { numberSeq: "asc" } })).map((i) => i.numberSeq)).toEqual(Array.from({ length: 24 }, (_, i) => start + i));
    expect(await prisma.payment.count()).toBe(24);
    expect(await prisma.customer.count({ where: { externalSource: "web-utama" } })).toBe(24);
    expect(await prisma.product.count()).toBeGreaterThanOrEqual(24);
  }, 120_000);

  it("externalId SAMA untuk 4 pesanan BERBEDA bersamaan (kesalahan klien): tepat satu diterima; sisanya EXTERNAL_ID_REUSED (bukan 5xx, bukan ganda); hanya satu invoice, satu nomor terpakai", async () => {
    const base = payload();
    const evs = Array.from({ length: 4 }, () => {
      const oid = randomUUID();
      return merge(base, { registration: { orderId: oid }, payment: { midtrans: { orderId: oid } } }); // externalId & transactionId tetap sama
    });
    const start = (await counts()).nextNumber;
    const rs = await Promise.all(evs.map((e) => post(e)));
    noServerError(rs);
    expect(rs.filter((r) => r.status === 201)).toHaveLength(1);
    for (const r of rs.filter((x) => x.status !== 201)) {
      expect(r.status).toBe(422);
      expect(errOf(r)?.reason).toBe("EXTERNAL_ID_REUSED");
      expect(errOf(r)?.fieldErrors).toHaveProperty("payment.externalId");
    }
    expect(await prisma.invoice.count()).toBe(1);
    expect(await prisma.payment.count()).toBe(1);
    expect((await counts()).nextNumber).toBe(start + 1);
    expect(await prisma.customer.count({ where: { externalSource: "web-utama" } })).toBe(1);
  });

  it("batas Idempotency-Key: 8 dan 128 karakter sah; 7, 129, spasi, karakter di luar [A-Za-z0-9_.:-] → 400 IDEMPOTENCY_KEY_INVALID; tanpa kunci → 400 IDEMPOTENCY_KEY_REQUIRED; tak ada yang tersimpan", async () => {
    const before = await counts();
    for (const idem of ["a".repeat(7), "a".repeat(129), "kunci dengan spasi", "kunci/miring-slash", "kunci;titikkoma", "kunci\u00e9aksen"]) {
      const r = await post(payload(), { idem });
      expect(r.status, JSON.stringify(idem)).toBe(400);
      expect(r.body.error?.code).toBe("IDEMPOTENCY_KEY_INVALID");
    }
    const none = await post(payload(), { idem: null });
    expect(none.status).toBe(400);
    expect(none.body.error?.code).toBe("IDEMPOTENCY_KEY_REQUIRED");
    expect(await counts()).toEqual(before);
    expect((await post(payload(), { idem: "a".repeat(8) })).status).toBe(201);
    expect((await post(payload(), { idem: `wp:${"b".repeat(125)}` })).status).toBe(201);
  });

  it("8 permintaan PDF paralel untuk pesanan yang sama: semua 200 dengan isi konsisten (paidAsOf, nomor, jenis dokumen); hash cocok dengan byte masing-masing", async () => {
    const p = payload();
    await post(p);
    const rs = await Promise.all(Array.from({ length: 8 }, () => getPdf(orderOf(p))));
    noServerError(rs);
    for (const r of rs) {
      expect(r.status).toBe(200);
      const d = r.body.data as PdfData;
      expect(d).toMatchObject({ documentType: "INVOICE", paymentStatus: "PARTIAL", paidAsOf: 1_000_000 });
      expect(createHash("sha256").update(pdfBytes(d.contentBase64)).digest("hex")).toBe(d.sha256);
    }
    expect(new Set(rs.map((r) => (r.body.data as PdfData).invoiceNumber)).size).toBe(1);
  }, 120_000);

  it("daftar pengecualian: kata kunci berisi injeksi SQL/LIKE/regex tidak merusak kueri dan tidak membocorkan baris lain; nama peserta ber-HTML tampil apa adanya sebagai teks", async () => {
    await lockBooksThrough(D(2));
    const evil = payload({ registration: { participant: { name: "<img src=x onerror=alert(1)> Evil", email: "evil@example.com" } } });
    await post(evil);
    await post(payload({ registration: { participant: { name: "Orang Biasa", email: "biasa@example.com" } } }));
    const { listIntegrationExceptions } = await import("@/server/services/integration-exceptions");
    for (const q of ["'; DROP TABLE integration_events; --", "%", "_", "\\", ".*", "[a-z]+", "\" OR \"1\"=\"1"]) {
      const r = await listIntegrationExceptions(fx.finance, { q });
      expect(r.items, JSON.stringify(q)).toHaveLength(0); // pencocokan harafiah: tanda LIKE/regex/SQL bukan wildcard
    }
    expect((await listIntegrationExceptions(fx.finance, { q: "(" })).items.map((i) => i.participantName)).toEqual(["<img src=x onerror=alert(1)> Evil"]);
    const found = await listIntegrationExceptions(fx.finance, { q: "onerror" });
    expect(found.items).toHaveLength(1);
    expect(found.items[0]!.participantName).toBe("<img src=x onerror=alert(1)> Evil");
    expect((await listIntegrationExceptions(fx.finance, {})).counts.OPEN).toBe(2);
    expect(await prisma.integrationEvent.count()).toBe(2);
  });

  it("TUTUP BUKU serentak dengan 6 pembayaran bertanggal di bulan yang ditutup: tiap pembayaran tercatat SEBELUM penutupan (masuk foto) atau ditolak BOOKS_CLOSED — tidak ada yang menyelinap sesudah foto; db:reconcile (foto = hitung ulang SQL) bersih; tanpa 5xx", async () => {
    // Buku mulai bulan OPENING; tutup semua bulan sebelum bulan pembayaran, lalu balapan menutup bulan pembayaran.
    const month = (iso: string) => ({ year: Number(iso.slice(0, 4)), month: Number(iso.slice(5, 7)) });
    const payDate = GO_LIVE; // semua pembayaran bertanggal pada bulan go-live
    const target = month(payDate);
    for (let m = month(OPENING); m.year * 12 + m.month < target.year * 12 + target.month; m = m.month === 12 ? { year: m.year + 1, month: 1 } : { year: m.year, month: m.month + 1 }) {
      const cl = await getPeriodChecklistAck(m);
      await closePeriodWith(m, cl);
    }
    const evs = Array.from({ length: 6 }, (_, i) => fresh(i, { payment: { paidAt: `${payDate}T1${i}:00:00+07:00` } }));
    // R7-B2: peringatan SOFT "bank-recon" (rekening Midtrans bermutasi di bulan itu, belum direkonsiliasi) muncul begitu pembayaran pertama masuk. Daftar pengakuan dihitung SERENTAK
    // dengan pembayaran, jadi bergantung siapa yang lebih dulu — kadang tanpa "bank-recon" lalu penutupan ditolak 422 (pernah gagal di mode prestart). Diakui eksplisit agar deterministik.
    // R7-E3 (#123): butir SOFT "settlement-review" (pembayaran web belum dicocokkan > 2 hari dan belum ditinjau) punya sifat yang sama: ia muncul begitu pembayaran pertama masuk,
    // jadi daftar pengakuan yang dihitung lebih dulu bisa tanpa butir itu (gagal di CI GitHub run 51058936865: 422 "Akui peringatan berikut sebelum menutup"). Diakui eksplisit pula.
    const closeP = getPeriodChecklistAck(target).then((ack) => closePeriodWith(target, [...new Set([...ack, "bank-recon", "settlement-review"])])).then(() => "closed" as const, (e: unknown) => e as AppError);
    const [closed, ...rs] = await Promise.all([closeP, ...evs.map((e) => post(e))]);
    expect(closed, JSON.stringify(closed)).toBe("closed");
    noServerError(rs);
    for (const r of rs) {
      if (r.status === 201) continue;
      expect(r.status).toBe(409);
      expect(errOf(r)?.reason).toBe("BOOKS_CLOSED");
    }
    const recorded = await prisma.payment.count();
    expect(recorded).toBe(rs.filter((r) => r.status === 201).length);
    const rec = runReconcile();
    expect(rec.code, rec.out).toBe(0);
    // sesudah ditutup, tak satu pun yang bisa masuk lagi
    const late = await post(fresh(99, { payment: { paidAt: `${payDate}T20:00:00+07:00` } }));
    expect(late.status).toBe(409);
    expect(errOf(late)?.reason).toBe("BOOKS_CLOSED");
  }, 180_000);
});

// ═════════════════════════════════════ TEMUAN REVIEW (TAHAP 8b) ═════════════════════════════════════

describe("temuan review: potongan teks aman surrogate, label metode bukan anggota prototipe, nomor invoice bentrok", () => {
  const LONE_SURROGATE = /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/;
  const CAP = "\u{1F393}"; // topi wisuda: 2 unit UTF-16

  it("judul program 159 huruf + emoji tepat di batas 160 → 201 (bukan 500 yang diulang web tanpa akhir); nama produk dipotong tanpa separuh emoji; PDF terbentuk; kiriman ulang & pesanan lain untuk program itu tetap normal", async () => {
    const title = `${"A".repeat(159)}${CAP}`; // 161 unit UTF-16: emoji menempati indeks 159–160
    const p = payload({ registration: { program: { id: 4101, title } } });
    const r = await post(p);
    expect(r.status, JSON.stringify(r.body)).toBe(201);
    const prod = await prisma.product.findFirstOrThrow({ where: { code: "WEB-4101" } });
    expect(prod.name).toBe("A".repeat(159));
    expect(LONE_SURROGATE.test(prod.name)).toBe(false);
    // deskripsi baris memuat judul utuh (emoji tidak terpotong)
    expect((await orderRow(orderOf(p))).items[0]!.description).toContain(`${"A".repeat(159)}${CAP}`);
    expect((await pdfOf(orderOf(p))).buf.length).toBeGreaterThan(500);
    // kiriman ulang (kunci alami) dan pesanan LAIN untuk program yang sama: normal, produk tidak berubah
    expect((await post(p, { idem: `wp:${extIdOf(p)}:r2` })).status).toBe(200);
    const other = payload({ registration: { program: { id: 4101, title }, participant: { email: "lain@example.com" } } });
    expect((await post(other)).status).toBe(201);
    expect((await prisma.product.findFirstOrThrow({ where: { code: "WEB-4101" } })).name).toBe("A".repeat(159));
    expect(await prisma.integrationEvent.count()).toBe(0);
  }, 60_000);

  it("emoji yang MUAT di batas 160 dipertahankan utuh; emoji berderet di sekitar batas tidak pernah menghasilkan teks rusak (semua 201)", async () => {
    let id = 4200;
    for (const title of [`${"A".repeat(158)}${CAP}XYZ`, CAP.repeat(200), `${"B".repeat(158)}${CAP}${CAP}`, `${"é".repeat(159)}${CAP}`]) {
      const p = payload({ registration: { program: { id: ++id, title }, participant: { email: `emoji${id}@example.com` } } });
      const r = await post(p);
      expect(r.status, `${title.slice(0, 12)}…: ${JSON.stringify(r.body)}`).toBe(201);
      const name = (await prisma.product.findFirstOrThrow({ where: { code: `WEB-${id}` } })).name;
      expect(name.length).toBeLessThanOrEqual(160);
      expect(LONE_SURROGATE.test(name)).toBe(false);
    }
    expect((await prisma.product.findFirstOrThrow({ where: { code: "WEB-4201" } })).name).toBe(`${"A".repeat(158)}${CAP}`);
  }, 60_000);

  it("payment.method berupa nama anggota prototipe objek ('constructor', '__proto__', 'toString') → label 'Midtrans – <apa adanya>' di pembayaran, invoice, dan PDF — bukan teks fungsi/objek", async () => {
    let i = 0;
    for (const method of ["constructor", "__proto__", "toString"]) {
      const p = fresh(++i, { payment: { method } });
      const r = await post(p);
      expect(r.status, `${method}: ${JSON.stringify(r.body)}`).toBe(201);
      const row = await orderRow(orderOf(p));
      expect(row.paymentMethod, method).toBe(`Midtrans – ${method}`);
      expect(at(row.payments, 0).method, method).toBe(`Midtrans – ${method}`);
      expect((at(row.payments, 0).externalMeta as { method: string }).method).toBe(method);
      const { buf } = await pdfOf(orderOf(p));
      expect(squash(pdfText(buf, `method-${method}`))).toContain(squash(`Midtrans – ${method}`));
    }
    // jenis dikenal tetap berlabel
    const known = fresh(9, { payment: { method: "QRIS" } });
    expect((await post(known)).status).toBe(201);
    expect((await orderRow(orderOf(known))).paymentMethod).toBe("Midtrans – QRIS");
  }, 60_000);

  it("ID mentah di badan yang gagal skema, dengan emoji tepat di batas 200 karakter: audit penolakan tetap tercatat (ID dipotong tanpa separuh emoji), jawaban tetap 422", async () => {
    const bad = { registration: { orderId: `${"a".repeat(199)}${CAP}zzz` }, payment: { externalId: `${"b".repeat(199)}${CAP}zzz` } };
    const r = await post(bad);
    expect(r.status).toBe(422);
    const rows = await audit("integration.participant-payment.rejected");
    expect(rows).toHaveLength(1);
    const after = rows[0]!.after as { orderId: string; externalId: string };
    expect([after.orderId, after.externalId]).toEqual(["a".repeat(199), "b".repeat(199)]);
    expect(await prisma.integrationEvent.count()).toBe(0);
  });

  /** Penghitung nomor mundur ke angka yang sudah terpakai (mis. reset YEARLY/MONTHLY pada format tanpa token tahun/bulan): nomor berikutnya = nomor invoice lama. */
  async function collideNextNumber() {
    const first = payload();
    expect((await post(first)).status).toBe(201);
    const used = await orderRow(orderOf(first));
    await prisma.invoiceNumberSequence.update({ where: { scopeKey: "ALL" }, data: { nextValue: used.numberSeq! } });
    return { first, used };
  }

  it("nomor invoice berikutnya sudah dipakai → 409 INVOICE_NUMBER_COLLISION (bukan CONCURRENT_DUPLICATE): masuk kotak pengecualian OPEN dengan payload lengkap; tak ada yang tersimpan; kunci baru → jawaban sama, attempts naik", async () => {
    const { used } = await collideNextNumber();
    const snap = await counts();
    const p = fresh(1);
    const r = await post(p);
    expect(r.status, JSON.stringify(r.body)).toBe(409);
    expect(errOf(r)).toMatchObject({ code: "CONFLICT", reason: "INVOICE_NUMBER_COLLISION" });
    expect(errOf(r)?.message).toContain(used.number!);
    expect(await counts(), "rollback total").toEqual(snap);
    const ev = await eventsOf(extIdOf(p));
    expect(ev).toHaveLength(1);
    expect(ev[0]).toMatchObject({ reason: "INVOICE_NUMBER_COLLISION", status: "OPEN", attempts: 1, clientId: creds.id, orderId: orderOf(p) });
    expect(participantPaymentSchema.parse(ev[0]!.requestBody)).toEqual(participantPaymentSchema.parse(p));
    expect(((await audit("integration.participant-payment.rejected")).at(-1)!.after as Json).reason).toBe("INVOICE_NUMBER_COLLISION");
    // web mencoba lagi dengan kunci baru: jawaban sama (bukan 5xx), tetap SATU baris, percobaan naik
    const again = await post(p, { idem: `wp:${extIdOf(p)}:r2` });
    expect(again.status).toBe(409);
    expect(errOf(again)?.reason).toBe("INVOICE_NUMBER_COLLISION");
    expect(await eventsOf(extIdOf(p))).toMatchObject([{ status: "OPEN", attempts: 2 }]);
    expect(await counts()).toEqual(snap);
  });

  it("nomor bentrok: pembayaran berikutnya pada invoice yang SUDAH ada tidak terhalang (tidak butuh nomor baru); Finance menaikkan nomor → Proses ulang berhasil dan menutup baris", async () => {
    const { first } = await collideNextNumber();
    // event kedua untuk pesanan yang sama: invoice sudah bernomor, tak ada alokasi → diterima
    const second = next(first, { payment: { amount: 500_000, serviceFee: 0, grossAmount: 500_000 } });
    const ok = await post(second);
    expect(ok.status, JSON.stringify(ok.body)).toBe(201);
    // pesanan baru → bentrok → pengecualian
    const p = fresh(2);
    expect(errOf(await post(p))?.reason).toBe("INVOICE_NUMBER_COLLISION");
    const ev = at(await eventsOf(extIdOf(p)), 0);
    // sebelum diperbaiki, Proses ulang gagal lagi dengan alasan yang sama (tetap OPEN)
    const still = await reprocessIntegrationException(fx.finance, ev.id, {}).then(() => null, (x: unknown) => x as AppError);
    expect(still).toBeInstanceOf(AppError);
    expect(still!.extra?.reason).toBe("INVOICE_NUMBER_COLLISION");
    expect(at(await eventsOf(extIdOf(p)), 0)).toMatchObject({ status: "OPEN", reason: "INVOICE_NUMBER_COLLISION", attempts: 2 });
    // perbaikan di FMS: Administrator menaikkan nomor berikutnya
    await setNextNumber(fx.admin, { nextNumber: 700, reason: "Melewati nomor yang sudah terpakai" });
    const res = await reprocessIntegrationException(fx.finance, ev.id, {});
    expect(res.alreadyRecorded).toBe(false);
    expect((await orderRow(orderOf(p))).number).toBe("00700");
    expect(at(await eventsOf(extIdOf(p)), 0)).toMatchObject({ status: "RESOLVED", resolution: "PROCESSED", resolvedById: fx.finance.userId });
    expect(runReconcile().code).toBe(0);
  }, 60_000);
});

async function getPeriodChecklistAck(m: { year: number; month: number }): Promise<string[]> {
  const { getPeriodChecklist } = await import("@/server/services/periods");
  const cl = await getPeriodChecklist(fx.finance, m);
  return cl.checks.filter((c) => c.severity === "SOFT" && !c.ok).map((c) => c.id);
}
async function closePeriodWith(m: { year: number; month: number }, acknowledge: string[]) {
  const { closePeriod } = await import("@/server/services/periods");
  return closePeriod(fx.finance, { ...m, acknowledge, note: "Ditutup untuk uji adversarial" });
}
