import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { execFileSync } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { inflateSync } from "node:zlib";

// Kunci VAPID sungguhan harus ada SEBELUM env() pertama dibaca (antrean notifikasi pengecualian hanya jalan bila push aktif).
vi.hoisted(async () => {
  const webpush = (await import("web-push")).default;
  const k = webpush.generateVAPIDKeys();
  process.env.VAPID_PUBLIC_KEY = k.publicKey;
  process.env.VAPID_PRIVATE_KEY = k.privateKey;
  process.env.VAPID_SUBJECT = "mailto:admin@test.local";
});

/**
 * Sela uji untuk kegagalan DI TENGAH transaksi (setelah draft / setelah terbit): pembungkus transparan di sekitar `createDraftTx` / `issueInvoiceTx`
 * yang, bila diatur, menjalankan aksi (mis. menutup buku) atau mengubah hasil. Tanpa pengaturan, perilakunya identik dengan aslinya.
 */
const hooks = vi.hoisted(() => ({
  afterDraft: null as null | (() => Promise<void>),
  afterIssue: null as null | (() => Promise<void>),
  draftTotalDelta: 0,
  draftFailure: null as null | Error,
}));
vi.mock("@/server/services/invoices", async (importOriginal) => {
  const m = await importOriginal<typeof import("@/server/services/invoices")>();
  return {
    ...m,
    createDraftTx: async (...a: Parameters<typeof m.createDraftTx>) => {
      if (hooks.draftFailure) throw hooks.draftFailure;
      const r = await m.createDraftTx(...a);
      await hooks.afterDraft?.();
      return { ...r, totalAmount: r.totalAmount + hooks.draftTotalDelta };
    },
    issueInvoiceTx: async (...a: Parameters<typeof m.issueInvoiceTx>) => {
      const r = await m.issueInvoiceTx(...a);
      await hooks.afterIssue?.();
      return r;
    },
  };
});

import { Prisma } from "@prisma/client";
import { prisma } from "@/server/db";
import { resetDb, seedFixtures, demiChefInput, type Fixtures } from "../helpers/db";
import { lockBooksThrough } from "../helpers/lock";
import { machineCall, type MachineCreds, type MachineReqOpts } from "../helpers/machine";
import { POST } from "@/app/api/integration/v1/participant-payments/route";
import { GET as GET_STATUS } from "@/app/api/integration/v1/participant-payments/[orderId]/route";
import { GET as GET_PDF } from "@/app/api/integration/v1/participant-payments/[orderId]/pdf/route";
import { createApiClient, updateApiClient } from "@/server/services/integration-clients";
import { deriveSecret, newKeyId } from "@/server/integration/secrets";
import { cancelInvoice, createDraft, createDraftTx, issueInvoice } from "@/server/services/invoices";
import { invoiceInputSchema } from "@/lib/validation/invoice";
import { recordPayment, reversePayment } from "@/server/services/payments";
import { createEntry } from "@/server/services/cash-entries";
import { getGeneralLedger, getTrialBalance } from "@/server/services/finance-ledger";
import { listCashAccounts } from "@/server/services/cash-accounts";
import { participantPaymentSchema, processParticipantPayment } from "@/server/services/participant-payments";
import { recordIntegrationException } from "@/server/services/integration-events";
import type { MachinePrincipal } from "@/server/integration/machine-route";
import { todayIso } from "@/lib/format";
import { AppError } from "@/server/errors";

/**
 * FASE 1 — pembayaran peserta dari web utama → invoice otomatis (kontrak: docs/INTEGRASI-WEB-UTAMA.md; keputusan desain D4–D12, D15).
 * Seluruhnya LEWAT ROUTE dengan permintaan bertanda tangan HMAC (seperti klien sungguhan), lalu diperiksa langsung di DB, buku besar, dan PDF.
 * Tanggal dibuat RELATIF terhadap hari ini (bukan contoh 2027 di dokumen) agar tes tidak membusuk.
 */
const TODAY = todayIso("Asia/Jakarta");
const addDays = (iso: string, n: number) => new Date(Date.parse(`${iso}T00:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);
const D = (n: number) => addDays(TODAY, -n);
const OPENING = D(60);
const GO_LIVE = D(30);

const BASE = "/api/integration/v1/participant-payments";
let fx: Fixtures;
let midtransAcct: string;
let midtransCoa: string;
let creds: MachineCreds & { id: string; systemUserId: string | null };

const err = async (p: Promise<unknown>) => (await p.then(() => null, (e: unknown) => e)) as AppError;

// ───────────────────────────── Pembantu ─────────────────────────────

type Json = Record<string, unknown>;
const isObj = (v: unknown): v is Json => typeof v === "object" && v !== null && !Array.isArray(v);
function merge<T>(base: T, over: unknown): T {
  if (!isObj(base) || !isObj(over)) return (over === undefined ? base : over) as T;
  const out: Json = { ...base };
  for (const [k, v] of Object.entries(over)) out[k] = v === undefined ? undefined : merge(out[k], v);
  return out as T;
}

/** Payload sah: DP Rp1.000.000 dari total Rp3.250.000 (harga 3.500.000 − diskon 250.000), dibayar D(2) 14:03 WIB. */
function payload(over: Json = {}, orderId: string = randomUUID()): Json {
  const base: Json = {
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
  };
  return merge(base, over);
}
const orderOf = (p: Json) => (p.registration as { orderId: string }).orderId;
const extIdOf = (p: Json) => (p.payment as { externalId: string }).externalId;
/** Payload event BERIKUTNYA untuk pesanan yang sama: ID pembayaran & transaksi baru. */
const next = (p: Json, over: Json = {}): Json => {
  const id = randomUUID();
  return merge(merge(p, { payment: { externalId: `midtrans:${id}`, midtrans: { transactionId: `trx-${id.slice(0, 8)}` } } }), over);
};

const post = (p: unknown, o: Partial<MachineReqOpts> = {}, c: MachineCreds = creds) => machineCall(POST, c, { path: BASE, json: p, ...o });
const getStatus = (orderId: string, c: MachineCreds = creds) => machineCall(GET_STATUS, c, { method: "GET", path: `${BASE}/${orderId}` }, { params: Promise.resolve({ orderId }) });
const getPdf = (orderId: string, c: MachineCreds = creds) => machineCall(GET_PDF, c, { method: "GET", path: `${BASE}/${orderId}/pdf` }, { params: Promise.resolve({ orderId }) });

const counts = async () => ({
  customers: await prisma.customer.count({ where: { externalSource: "web-utama" } }),
  products: await prisma.product.count({ where: { code: { startsWith: "WEB-" } } }),
  invoices: await prisma.invoice.count(),
  items: await prisma.invoiceItem.count(),
  payments: await prisma.payment.count(),
  nextNumber: (await prisma.invoiceNumberSequence.findUniqueOrThrow({ where: { scopeKey: "ALL" } })).nextValue,
});
const eventsOf = (extId: string) => prisma.integrationEvent.findMany({ where: { externalId: extId } });
const rejectedAudits = () => prisma.auditLog.findMany({ where: { action: "integration.participant-payment.rejected" }, orderBy: { createdAt: "asc" } });

async function useCredential(over: Record<string, unknown> = {}, name = "Web utama — pembayaran peserta"): Promise<typeof creds> {
  const { client, secret } = await createApiClient(fx.admin, {
    name, scopes: ["participant-payments:write", "participant-payments:read"], receivingCashAccountId: midtransAcct, goLiveDate: GO_LIVE, ...over,
  });
  const row = await prisma.apiClient.findUniqueOrThrow({ where: { id: client.id } });
  return { keyId: client.keyId, secret, id: client.id, systemUserId: row.systemUserId };
}

beforeEach(async () => {
  await resetDb();
  fx = await seedFixtures({ finance: true, openingDate: OPENING });
  const coa = await prisma.coaAccount.create({ data: { code: "1-1210", name: "Midtrans (dalam penyelesaian)", type: "ASET", manualEntry: false } });
  midtransCoa = coa.id;
  midtransAcct = (await prisma.cashAccount.create({
    data: { name: "Midtrans (dalam penyelesaian)", kind: "BANK", coaAccountId: coa.id, openingBalance: 0n, openingDate: new Date(`${OPENING}T00:00:00.000Z`) },
  })).id;
  creds = await useCredential();
  hooks.afterDraft = null; hooks.afterIssue = null; hooks.draftTotalDelta = 0; hooks.draftFailure = null;
});
afterEach(async () => { vi.restoreAllMocks(); });

// ───────────────────────────── Pembantu tambahan ─────────────────────────────

interface InvoiceData { id: string; number: string | null; status: string; documentType: string; paymentStatus: string; issuedAt: string; dueDate: string; total: number; paid: number; balance: number }
interface ResultData { invoice: InvoiceData; payment: { id: string; externalId: string; amount: number; paidAt: string }; customer: { id: string; name: string; email: string | null }; created: { invoice: boolean; payment: boolean; customer: boolean; product: boolean } }
const dataOf = (r: { body: { data?: unknown } }) => r.body.data as ResultData;
const isoDay = (d: Date) => d.toISOString().slice(0, 10);

const orderRow = (orderId: string) =>
  prisma.invoice.findUniqueOrThrow({
    where: { externalSource_externalRef: { externalSource: "web-utama", externalRef: orderId } },
    include: { items: { orderBy: { lineNo: "asc" } }, customer: true, payments: { orderBy: { createdAt: "asc" } } },
  });
const audit = (action: string) => prisma.auditLog.findMany({ where: { action }, orderBy: { createdAt: "asc" } });

const FCM = () => `https://fcm.googleapis.com/fcm/send/${randomUUID()}`;
const PUSH_KEY = { p256dh: "BNcRdreALRFXTkOOUHK1EtK2wtaz5Ry4YfYCA_0QTpQtUbVlUls0VJXg7A8u-Ts1XbjhazAkj7I99e8QcYP7DkM", auth: "tBHItJI5svbpez7KI4CCXg" };
const device = (userId: string) => prisma.pushSubscription.create({ data: { userId, endpoint: FCM(), ...PUSH_KEY, label: "Chrome di Windows" } });

const tmp = mkdtempSync(path.join(tmpdir(), "pp-pdf-"));
const pdfBytes = (b64: string) => Buffer.from(b64, "base64");
const pdfText = (buf: Buffer, name: string): string => {
  const f = path.join(tmp, `${name}.pdf`);
  writeFileSync(f, buf);
  return execFileSync("pdftotext", ["-layout", f, "-"], { encoding: "utf8" });
};
/** Teks yang DIGAMBAR PDF (isi operator TJ/Tj; font standar): tidak bergantung pada heuristik spasi poppler yang berbeda antar versi. */
function drawnText(buf: Buffer): string {
  const bin = buf.toString("latin1");
  const hex = (s: string) => [...s.matchAll(/<([0-9a-fA-F]*)>/g)].map((h) => Buffer.from(h[1]!, "hex").toString("latin1")).join("");
  const out: string[] = [];
  for (const m of bin.matchAll(/stream\r?\n([\s\S]*?)\r?\nendstream/g)) {
    let s: string;
    try { s = inflateSync(Buffer.from(m[1]!, "latin1")).toString("latin1"); } catch { continue; }
    for (const op of s.matchAll(/\[([^\]]*)\]\s*TJ|(<[0-9a-fA-F]*>)\s*Tj/g)) out.push(hex(op[1] ?? op[2] ?? ""));
  }
  return out.join("\n");
}
const squash = (s: string) => s.replace(/\s+/g, "");

/** Tunggu sampai ada kueri yang BENAR-BENAR menunggu kunci (bukan menebak dengan tidur): untuk menyusun balapan secara deterministik. */
async function waitForBlockedQuery(): Promise<void> {
  for (let i = 0; i < 200; i++) {
    const r = await prisma.$queryRaw<{ n: bigint }[]>`SELECT count(*)::bigint AS n FROM pg_stat_activity WHERE datname = current_database() AND wait_event_type = 'Lock' AND state = 'active'`;
    if (Number(r[0]!.n) > 0) return;
    await new Promise((res) => setTimeout(res, 25));
  }
  throw new Error("tidak ada kueri yang menunggu kunci");
}

/** Pemeriksaan bersama untuk penolakan bisnis: status/kode/reason benar, TIDAK ada yang tersimpan, audit penolakan tercatat, dan pengecualian sesuai daftar. */
async function expectRejected(p: Json, want: { status: number; code: string; reason?: string; inbox: boolean }, opts: Partial<MachineReqOpts> = {}) {
  const before = await counts();
  const auditsBefore = (await rejectedAudits()).length;
  const r = await post(p, opts);
  expect(r.status, JSON.stringify(r.body)).toBe(want.status);
  expect(r.body.error?.code).toBe(want.code);
  if (want.reason) expect(r.body.error?.reason).toBe(want.reason);
  expect(await counts(), "rollback total: tak ada yang tersimpan").toEqual(before);
  const events = await eventsOf(extIdOf(p));
  if (want.inbox) {
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({ status: "OPEN", reason: want.reason, attempts: 1, orderId: orderOf(p), clientId: creds.id });
  } else {
    expect(events, "tidak dicatat sebagai pengecualian").toHaveLength(0);
  }
  const audits = await rejectedAudits();
  expect(audits.length).toBe(auditsBefore + 1);
  expect(audits.at(-1)).toMatchObject({ actorId: null, actorEmail: `api:${(await prisma.apiClient.findUniqueOrThrow({ where: { id: creds.id } })).keyId}` });
  expect((audits.at(-1)!.after as Json).reason ?? null).toBe(want.reason ?? null);
  return r;
}

// ───────────────────────────── Sukses ─────────────────────────────

describe("sukses: DP pertama membuat pelanggan, produk, invoice terbit, dan pembayaran (D4–D8, D11)", () => {
  it("201 dengan respons kontrak: invoice ISSUED bernomor, documentType INVOICE, PARTIAL, total/dibayar/sisa benar", async () => {
    const p = payload();
    const r = await post(p, { idem: `wp:${extIdOf(p)}` });
    expect(r.status).toBe(201);
    expect(r.res.headers.get("idempotent-replay")).toBeNull();
    const d = dataOf(r);
    expect(d.invoice).toMatchObject({
      status: "ISSUED", number: "00434", documentType: "INVOICE", paymentStatus: "PARTIAL", issuedAt: D(2), dueDate: D(2),
      total: 3_250_000, paid: 1_000_000, balance: 2_250_000,
    });
    expect(d.payment).toMatchObject({ externalId: extIdOf(p), amount: 1_000_000, paidAt: `${D(2)}T14:03:22+07:00` });
    expect(d.customer).toMatchObject({ name: "Budi Santoso", email: "budi@example.com" });
    expect(d.created).toEqual({ invoice: true, payment: true, customer: true, product: true });
  });

  it("data tersimpan: pelanggan web, produk WEB-17, SATU baris invoice, pembayaran ke akun penerima — pelakunya pengguna sistem kredensial", async () => {
    const p = payload();
    await post(p);
    const inv = await orderRow(orderOf(p));
    expect(inv).toMatchObject({
      status: "ISSUED", number: "00434", externalSource: "web-utama", externalRef: orderOf(p), paymentMethod: "Midtrans – Transfer Bank", paymentTermDays: 0,
      dueDateBasis: "CALENDAR_DAYS", reference: orderOf(p), createdById: creds.systemUserId, issuedById: creds.systemUserId, paymentStatus: "PARTIALLY_PAID",
      downPaymentAmount: 0n, grossAmount: 3_500_000n, discountAmount: 250_000n, taxAmount: 0n, totalAmount: 3_250_000n, paidAmount: 1_000_000n, balanceAmount: 2_250_000n,
      remark: "Training of Trainers BNSP", bankLabel: "MANDIRI-IDR", dpProofFileId: null, dpCashAccountId: null,
    });
    expect(isoDay(inv.invoiceDate)).toBe(D(2));
    expect(isoDay(inv.dueDate)).toBe(D(2));
    expect(inv.companySnapshot).not.toBeNull(); // snapshot perusahaan dibekukan saat terbit

    expect(inv.items).toHaveLength(1);
    const it0 = inv.items[0]!;
    expect(it0).toMatchObject({
      lineNo: 1, productCode: "WEB-17", unit: "Peserta", unitPrice: 3_500_000n, discountAmount: 250_000n, grossAmount: 3_500_000n, netAmount: 3_250_000n,
      taxConfigId: null, programText: "Training of Trainers BNSP",
      description: "Training of Trainers BNSP — Peserta: Budi Santoso — Jadwal: 15 Feb 2027–19 Feb 2027",
    });
    expect(Number(it0.quantity)).toBe(1);

    expect(inv.customer).toMatchObject({
      name: "Budi Santoso", normalizedName: "budi santoso", cityKey: "", email: "budi@example.com", phone: "08123456789", internalNote: "Instansi: PT Maju Jaya",
      externalSource: "web-utama", externalRef: "budi@example.com", isActive: true, createdById: creds.systemUserId,
    });
    const prod = await prisma.product.findUniqueOrThrow({ where: { code: "WEB-17" } });
    expect(prod).toMatchObject({
      name: "Training of Trainers BNSP", descriptionTemplate: "{name}", unit: "Peserta", defaultPrice: 3_500_000n, category: "Web Utama", taxConfigId: null, isActive: true,
    });
    expect(it0.productId).toBe(prod.id);

    expect(inv.payments).toHaveLength(1);
    const pay = inv.payments[0]!;
    expect(pay).toMatchObject({
      entryType: "PAYMENT", amount: 1_000_000n, withholdingAmount: 0n, vatAmount: 0n, method: "Midtrans – Transfer Bank", reference: (p.payment as { midtrans: { transactionId: string } }).midtrans.transactionId,
      isDownPayment: false, proofFileId: null, requestKey: null, requestHash: null, duplicateOverrideReason: null, cashAccountId: midtransAcct,
      recordedById: creds.systemUserId, externalSource: "web-utama", externalRef: extIdOf(p),
    });
    expect(isoDay(pay.paymentDate)).toBe(D(2));
    expect(pay.externalMeta).toEqual({
      paidAt: `${D(2)}T14:03:22+07:00`, serviceFee: 4_440, grossAmount: 1_004_440, kind: "dp", method: "bank_transfer", source: "midtrans", promoCode: "ALUMNI25",
      midtrans: { orderId: orderOf(p), transactionId: (p.payment as { midtrans: { transactionId: string } }).midtrans.transactionId, transactionStatus: "settlement" },
    });
  });

  it("buku besar: akun penerima Dr / 4-1100 Cr sebesar nominal PROGRAM (tanpa biaya layanan); invoice terbit saja tidak menjurnal; saldo akun cocok", async () => {
    const p = payload();
    await post(p);
    const tb = await getTrialBalance(fx.finance, { to: TODAY });
    const row = (code: string) => tb.rows.find((r) => r.code === code);
    expect(row("1-1210")).toMatchObject({ debit: 1_000_000, credit: 0 });
    expect(row("4-1100")).toMatchObject({ debit: 0, credit: 1_000_000 });
    expect(tb.balanced).toBe(true);
    const gl = await getGeneralLedger(fx.finance, { accountId: midtransCoa, from: OPENING, to: TODAY });
    expect(gl.closing).toBe(1_000_000);
    expect(gl.rows.filter((x) => x.source === "INVOICE_PAYMENT")).toHaveLength(1);
    expect((await listCashAccounts(fx.finance)).find((a) => a.id === midtransAcct)!.balance).toBe(1_000_000);
    // pembayaran kedua menambah sisi yang sama
    await post(next(p));
    expect((await getTrialBalance(fx.finance, { to: TODAY })).rows.find((r) => r.code === "4-1100")).toMatchObject({ credit: 2_000_000 });
  });

  it("tanggal invoice & pembayaran = tanggal paidAt di zona WIB (bukan UTC): 23:30 WIB hari D(3) = 16:30 UTC hari yang sama; 00:10 WIB D(2) = 17:10 UTC D(3)", async () => {
    const late = payload({ payment: { paidAt: `${D(3)}T23:30:00+07:00` } });
    expect(dataOf(await post(late)).invoice.issuedAt).toBe(D(3));
    const early = payload({ payment: { paidAt: `${D(3)}T17:10:00Z` } }); // = D(2) 00:10 WIB
    const d = dataOf(await post(early));
    expect(d.invoice.issuedAt).toBe(D(2));
    expect(isoDay((await prisma.payment.findFirstOrThrow({ where: { externalRef: extIdOf(early) } })).paymentDate)).toBe(D(2));
  });
});

describe("sukses: pembayaran penuh → KWITANSI lunas", () => {
  it("kind penuh sebesar total: PAID, documentType KWITANSI, dibayar = total, sisa 0; ledger Dr/Cr sebesar total", async () => {
    const p = payload({ payment: { kind: "penuh", amount: 3_250_000, serviceFee: 7_000, grossAmount: 3_257_000, method: "qris" } });
    const r = await post(p);
    expect(r.status).toBe(201);
    expect(dataOf(r).invoice).toMatchObject({ status: "ISSUED", documentType: "KWITANSI", paymentStatus: "PAID", total: 3_250_000, paid: 3_250_000, balance: 0 });
    const inv = await orderRow(orderOf(p));
    expect(inv).toMatchObject({ paymentStatus: "PAID", paidAmount: 3_250_000n, balanceAmount: 0n, paymentMethod: "Midtrans – QRIS" });
    expect(inv.payments[0]).toMatchObject({ amount: 3_250_000n, method: "Midtrans – QRIS" });
    const tb = await getTrialBalance(fx.finance, { to: TODAY });
    expect(tb.rows.find((x) => x.code === "1-1210")).toMatchObject({ debit: 3_250_000 });
    expect(tb.rows.find((x) => x.code === "4-1100")).toMatchObject({ credit: 3_250_000 });
  });
});

describe("jenis pembayaran (D8) dan pembayaran berikutnya untuk pesanan yang sama", () => {
  it("DP dua kali (kind dp kedua, nominal < sisa) memakai invoice yang SAMA: tanpa invoice/pelanggan/produk baru; dibayar & sisa bertambah", async () => {
    const p = payload();
    const first = dataOf(await post(p));
    const r = await post(next(p, { payment: { amount: 1_200_000, serviceFee: 5_000, grossAmount: 1_205_000, method: "qris" } }));
    expect(r.status).toBe(201);
    const d = dataOf(r);
    expect(d.created).toEqual({ invoice: false, payment: true, customer: false, product: false });
    expect(d.invoice).toMatchObject({ id: first.invoice.id, number: "00434", documentType: "INVOICE", paymentStatus: "PARTIAL", paid: 2_200_000, balance: 1_050_000 });
    expect(await counts()).toMatchObject({ invoices: 1, payments: 2, customers: 1, products: 1, nextNumber: 435 });
    const inv = await orderRow(orderOf(p));
    expect(inv).toMatchObject({ paidAmount: 2_200_000n, balanceAmount: 1_050_000n, paymentMethod: "Midtrans – Transfer Bank" }); // metode invoice = event pertama
    expect(inv.payments.map((x) => x.method)).toEqual(["Midtrans – Transfer Bank", "Midtrans – QRIS"]);
    expect((await getTrialBalance(fx.finance, { to: TODAY })).rows.find((x) => x.code === "1-1210")).toMatchObject({ debit: 2_200_000 });
  });

  it("DP lalu 'penuh' sebesar sisa → KIND_MISMATCH (penuh hanya untuk pembayaran pertama); tidak ada pembayaran baru", async () => {
    const p = payload();
    await post(p);
    const q = next(p, { payment: { kind: "penuh", amount: 2_250_000, serviceFee: 0, grossAmount: 2_250_000 } });
    const r = await expectRejected(q, { status: 422, code: "VALIDATION", reason: "KIND_MISMATCH", inbox: true });
    expect(r.body.error?.fieldErrors).toHaveProperty(["payment.kind"]);
    // sebabnya yang BENAR (sudah ada pembayaran), bukan "harus sama dengan total" yang menyesatkan karena nominalnya memang sebesar sisa
    expect(r.body.error?.message).toContain("hanya untuk pembayaran pertama");
    expect((await orderRow(orderOf(p))).paidAmount).toBe(1_000_000n);
  });

  it("DP lalu pelunasan sisa (kind pelunasan) → KIND_NOT_SUPPORTED (fase 2); pesanan pertama dengan kind pelunasan juga ditolak sebelum ada yang dibuat", async () => {
    const p = payload();
    await post(p);
    await expectRejected(next(p, { payment: { kind: "pelunasan", amount: 2_250_000, serviceFee: 0, grossAmount: 2_250_000 } }), { status: 422, code: "VALIDATION", reason: "KIND_NOT_SUPPORTED", inbox: true });
    await expectRejected(payload({ payment: { kind: "pelunasan" } }), { status: 422, code: "VALIDATION", reason: "KIND_NOT_SUPPORTED", inbox: true });
  });

  it("KIND_MISMATCH: dp senilai total pada pesanan pertama; penuh kurang dari total; dp sebesar sisa", async () => {
    await expectRejected(payload({ payment: { kind: "dp", amount: 3_250_000, serviceFee: 0, grossAmount: 3_250_000 } }), { status: 422, code: "VALIDATION", reason: "KIND_MISMATCH", inbox: true });
    await expectRejected(payload({ payment: { kind: "penuh", amount: 3_000_000, serviceFee: 0, grossAmount: 3_000_000 } }), { status: 422, code: "VALIDATION", reason: "KIND_MISMATCH", inbox: true });
    const p = payload();
    await post(p);
    await expectRejected(next(p, { payment: { kind: "dp", amount: 2_250_000, serviceFee: 0, grossAmount: 2_250_000 } }), { status: 422, code: "VALIDATION", reason: "KIND_MISMATCH", inbox: true });
  });

  it("OVERPAYMENT: melebihi total pada pesanan pertama; melebihi sisa pada event berikutnya; pembayaran pada pesanan yang sudah lunas", async () => {
    await expectRejected(payload({ payment: { kind: "penuh", amount: 3_300_000, serviceFee: 0, grossAmount: 3_300_000 } }), { status: 422, code: "VALIDATION", reason: "OVERPAYMENT", inbox: true });
    const p = payload();
    await post(p);
    const over = await expectRejected(next(p, { payment: { kind: "dp", amount: 2_300_000, serviceFee: 0, grossAmount: 2_300_000 } }), { status: 422, code: "VALIDATION", reason: "OVERPAYMENT", inbox: true });
    expect(over.body.error?.message).toContain("melebihi sisa tagihan");
    // lunas lewat 'penuh' pada pesanan lain, lalu event apa pun untuk pesanan itu → OVERPAYMENT ("sudah lunas")
    const full = payload({ payment: { kind: "penuh", amount: 3_250_000, serviceFee: 0, grossAmount: 3_250_000 } });
    await post(full);
    const r = await expectRejected(next(full, { payment: { kind: "dp", amount: 100_000, serviceFee: 0, grossAmount: 100_000 } }), { status: 422, code: "VALIDATION", reason: "OVERPAYMENT", inbox: true });
    expect(r.body.error?.message).toContain("sudah lunas");
  });

  it("invoice yang pembayarannya sudah DIBALIK Finance boleh dibayar 'penuh' (belum ada pembayaran aktif); status & ledger mengikuti", async () => {
    const p = payload();
    await post(p);
    const inv = await orderRow(orderOf(p));
    await reversePayment(fx.finance, inv.payments[0]!.id, { reason: "Salah catat uji" });
    expect((await orderRow(orderOf(p))).paidAmount).toBe(0n);
    const r = await post(next(p, { payment: { kind: "penuh", amount: 3_250_000, serviceFee: 0, grossAmount: 3_250_000 } }));
    expect(r.status).toBe(201);
    expect(dataOf(r).invoice).toMatchObject({ paymentStatus: "PAID", paid: 3_250_000, balance: 0, documentType: "KWITANSI" });
  });
});

// ───────────────────────────── Idempotensi berlapis ─────────────────────────────

describe("idempotensi: kunci Idempotency-Key + kunci alami externalId (D11)", () => {
  it("kunci SAMA + isi sama → jawaban tersimpan (201, badan identik) + Idempotent-Replay: true; tak ada baris baru", async () => {
    const p = payload();
    const a = await post(p, { idem: "wp:replay-001" });
    const before = await counts();
    const b = await post(p, { idem: "wp:replay-001" });
    expect(a.status).toBe(201);
    expect(b.status).toBe(201); // status tersimpan, bukan 200
    expect(b.res.headers.get("idempotent-replay")).toBe("true");
    expect(b.body).toEqual(a.body);
    expect(await counts()).toEqual(before);
    expect(await audit("integration.participant-payment.recorded")).toHaveLength(1); // handler tidak berjalan lagi
  });

  it("kunci sama + isi BERBEDA → 422 IDEMPOTENCY_KEY_REUSED (lapisan mesin); tak ada yang berubah", async () => {
    const p = payload();
    await post(p, { idem: "wp:reuse-001" });
    const before = await counts();
    const r = await post(next(p), { idem: "wp:reuse-001" });
    expect(r.status).toBe(422);
    expect(r.body.error?.code).toBe("IDEMPOTENCY_KEY_REUSED");
    expect(await counts()).toEqual(before);
  });

  it("kunci BARU + externalId sama + isi sama → 200 (bukan 201), data tersimpan terkini, created semua false; tanpa baris ganda; Idempotent-Replay tidak ada", async () => {
    const p = payload();
    const first = dataOf(await post(p, { idem: "wp:orig-001" }));
    const before = await counts();
    const r = await post(p, { idem: "wp:orig-001:r2" });
    expect(r.status).toBe(200);
    expect(r.res.headers.get("idempotent-replay")).toBeNull();
    const d = dataOf(r);
    expect(d.created).toEqual({ invoice: false, payment: false, customer: false, product: false });
    expect(d.invoice).toMatchObject({ id: first.invoice.id, number: "00434", paid: 1_000_000, balance: 2_250_000 });
    expect(d.payment).toMatchObject({ id: first.payment.id, externalId: extIdOf(p), amount: 1_000_000, paidAt: `${D(2)}T14:03:22+07:00` });
    expect(await counts()).toEqual(before);
    // pembayaran lain masuk; kiriman ulang pembayaran pertama kini mencerminkan keadaan TERKINI (dibayar/sisa), bukan snapshot lama
    await post(next(p));
    const again = dataOf(await post(p, { idem: "wp:orig-001:r3" }));
    expect(again.invoice).toMatchObject({ paid: 2_000_000, balance: 1_250_000 });
    expect(again.payment.id).toBe(first.payment.id);
    const dup = await audit("integration.participant-payment.duplicate");
    expect(dup).toHaveLength(2);
    expect(dup[0]!.after).toMatchObject({ orderId: orderOf(p), externalId: extIdOf(p), invoiceId: first.invoice.id });
  });

  it("paidAt yang sama dalam representasi berbeda (UTC 'Z' vs +07:00) tetap dianggap isi sama → 200", async () => {
    const p = payload();
    await post(p);
    const utc = merge(p, { payment: { paidAt: new Date(`${D(2)}T14:03:22+07:00`).toISOString() } });
    expect((await post(utc)).status).toBe(200);
  });

  it("kiriman ulang pembayaran yang SUDAH tercatat tetap 200 walau keadaan berubah sesudahnya: buku ditutup, akun penerima dinonaktifkan, penomoran dicabut, invoice dilunasi manual — bukan penolakan baru", async () => {
    const p = payload();
    const first = dataOf(await post(p, { idem: "wp:state-001" }));
    const inv = await orderRow(orderOf(p));
    await recordPayment(fx.finance, { cashAccountId: midtransAcct, invoiceId: inv.id, paymentDate: D(1), amount: 2_250_000, method: "Transfer", reference: "MANUAL-LUNAS" }); // lunas manual
    await lockBooksThrough(D(2)); // tanggal pembayaran pertama kini terkunci
    await prisma.cashAccount.update({ where: { id: midtransAcct }, data: { isActive: false } });
    await prisma.companySettings.update({ where: { id: 1 }, data: { invoiceNumberConfirmedAt: null } });
    const before = await counts();
    const r = await post(p, { idem: "wp:state-001:r2" });
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    expect(dataOf(r).payment.id).toBe(first.payment.id);
    expect(dataOf(r).invoice).toMatchObject({ paymentStatus: "PAID", paid: 3_250_000, balance: 0 }); // keadaan terkini
    expect(await counts()).toEqual(before);
    expect(await prisma.integrationEvent.count()).toBe(0); // bukan pengecualian
  });

  it("externalId sama, isi BEDA → 422 EXTERNAL_ID_REUSED (nominal / waktu / pesanan / transaksi); tak ada yang tersimpan; masuk pengecualian", async () => {
    const p = payload();
    await post(p);
    const base = { externalId: extIdOf(p) };
    const cases: [Json, string][] = [
      [merge(p, { payment: { ...base, amount: 1_500_000, grossAmount: 1_504_440 } }), "payment.amount"],
      [merge(p, { payment: { ...base, paidAt: `${D(3)}T14:03:22+07:00` } }), "payment.paidAt"],
      [merge(p, { payment: { ...base, midtrans: { transactionId: "trx-lain" } } }), "payment.midtrans.transactionId"],
      [payload({ payment: base }), "registration.orderId"], // pesanan lain memakai ID pembayaran yang sama
    ];
    for (const [q, diff] of cases) {
      const before = await counts();
      const r = await post(q);
      expect(r.status, diff).toBe(422);
      expect(r.body.error).toMatchObject({ code: "VALIDATION", reason: "EXTERNAL_ID_REUSED" });
      expect(r.body.error?.differences, diff).toContain(diff);
      expect(await counts(), diff).toEqual(before);
    }
    const ev = await eventsOf(extIdOf(p));
    expect(ev).toHaveLength(1); // satu baris per (kredensial, externalId), percobaan bertambah
    expect(ev[0]).toMatchObject({ reason: "EXTERNAL_ID_REUSED", status: "OPEN", attempts: 4 });
  });

  it("dua kiriman IDENTIK bersamaan (kunci berbeda) → tepat satu 201 dan satu 200; satu invoice, satu pembayaran", async () => {
    const p = payload();
    const [a, b] = await Promise.all([post(p, { idem: "wp:par-1" }), post(p, { idem: "wp:par-2" })]);
    expect([a.status, b.status].sort()).toEqual([200, 201]);
    expect(await counts()).toMatchObject({ invoices: 1, payments: 1, customers: 1, products: 1, nextNumber: 435 });
    expect(dataOf(a).invoice.id).toBe(dataOf(b).invoice.id);
  });

  it("dua event BERBEDA untuk pesanan yang sama bersamaan → keduanya 201, tepat satu yang membuat invoice; dibayar = jumlah keduanya", async () => {
    const p = payload();
    const q = next(p, { payment: { amount: 700_000, serviceFee: 0, grossAmount: 700_000 } });
    const [a, b] = await Promise.all([post(p), post(q)]);
    expect([a.status, b.status]).toEqual([201, 201]);
    expect([dataOf(a).created.invoice, dataOf(b).created.invoice].filter(Boolean)).toHaveLength(1);
    expect(await counts()).toMatchObject({ invoices: 1, payments: 2, nextNumber: 435 });
    expect(await orderRow(orderOf(p))).toMatchObject({ paidAmount: 1_700_000n, balanceAmount: 1_550_000n });
  });

  it("dua pesanan BERBEDA bersamaan dengan email dan program yang sama → satu pelanggan, satu produk, dua invoice bernomor berurutan", async () => {
    const [a, b] = await Promise.all([post(payload()), post(payload())]);
    expect([a.status, b.status]).toEqual([201, 201]);
    expect(await counts()).toMatchObject({ customers: 1, products: 1, invoices: 2, payments: 2, nextNumber: 436 });
    expect([dataOf(a).invoice.number, dataOf(b).invoice.number].sort()).toEqual(["00434", "00435"]);
    expect([dataOf(a).created.customer, dataOf(b).created.customer].filter(Boolean)).toHaveLength(1);
  });
});

// ───────────────────────────── Katalog error (spec §2): satu tes per reason ─────────────────────────────

describe("katalog error: tiap reason → status/kode/reason benar, tidak ada yang tersimpan, audit penolakan, pengecualian sesuai daftar (D12)", () => {
  it("ACCOUNT_NOT_CONFIGURED (409): kredensial tanpa akun penerima; tanpa go-live; akun penerima tidak aktif", async () => {
    const noAccount = await useCredential({ receivingCashAccountId: null }, "Tanpa akun");
    const p1 = payload();
    const before = await counts();
    const r1 = await post(p1, {}, noAccount);
    expect(r1).toMatchObject({ status: 409 });
    expect(r1.body.error).toMatchObject({ code: "CONFLICT", reason: "ACCOUNT_NOT_CONFIGURED" });
    expect(await counts()).toEqual(before);
    expect(await prisma.integrationEvent.findMany({ where: { clientId: noAccount.id } })).toHaveLength(1);

    const noGoLive = await useCredential({ goLiveDate: null }, "Tanpa go-live");
    const r2 = await post(payload(), {}, noGoLive);
    expect(r2.body.error).toMatchObject({ code: "CONFLICT", reason: "ACCOUNT_NOT_CONFIGURED" });
    expect(r2.body.error?.message).toContain("go-live");

    await prisma.cashAccount.update({ where: { id: midtransAcct }, data: { isActive: false } });
    await expectRejected(payload(), { status: 409, code: "CONFLICT", reason: "ACCOUNT_NOT_CONFIGURED", inbox: true });
    expect(await counts()).toEqual(before);
  });

  it("BEFORE_GO_LIVE (422): paidAt sebelum go-live 00:00 WIB ditolak TANPA masuk pengecualian; tepat 00:00 WIB (juga dinyatakan dalam UTC) diterima", async () => {
    await expectRejected(payload({ payment: { paidAt: `${D(31)}T23:59:59+07:00` } }), { status: 422, code: "VALIDATION", reason: "BEFORE_GO_LIVE", inbox: false });
    await expectRejected(payload({ payment: { paidAt: `${D(31)}T16:59:59Z` } }), { status: 422, code: "VALIDATION", reason: "BEFORE_GO_LIVE", inbox: false }); // = 23:59:59 WIB
    expect((await post(payload({ payment: { paidAt: `${D(30)}T00:00:00+07:00` } }))).status).toBe(201);
    expect((await post(payload({ payment: { paidAt: `${D(31)}T17:00:00Z` } }))).status).toBe(201); // = D(30) 00:00 WIB
  });

  it("PAID_AT_IN_FUTURE (422): lebih dari 5 menit di depan jam server ditolak (masuk pengecualian); toleransi 4 menit diterima dan tidak pernah bertanggal masa depan", async () => {
    const hour = new Date(Date.now() + 3_600_000).toISOString();
    await expectRejected(payload({ payment: { paidAt: hour } }), { status: 422, code: "VALIDATION", reason: "PAID_AT_IN_FUTURE", inbox: true });
    const ok = payload({ payment: { paidAt: new Date(Date.now() + 4 * 60_000).toISOString() } });
    expect((await post(ok)).status).toBe(201);
    const row = await prisma.payment.findFirstOrThrow({ where: { externalRef: extIdOf(ok) } });
    expect(isoDay(row.paymentDate) <= TODAY).toBe(true);
  });

  it("NUMBERING_NOT_CONFIRMED (409): penomoran belum dikonfirmasi Administrator", async () => {
    await prisma.companySettings.update({ where: { id: 1 }, data: { invoiceNumberConfirmedAt: null } });
    await expectRejected(payload(), { status: 409, code: "CONFLICT", reason: "NUMBERING_NOT_CONFIRMED", inbox: true });
  });

  it("NUMBERING_NOT_CONFIRMED berlaku untuk SEMUA event (pra-cek D9) — juga pembayaran berikutnya pada invoice yang sudah ada — dan didahulukan atas BOOKS_CLOSED", async () => {
    const p = payload();
    expect((await post(p)).status).toBe(201);
    await prisma.companySettings.update({ where: { id: 1 }, data: { invoiceNumberConfirmedAt: null } });
    // event kedua tidak membutuhkan nomor baru, tetapi aturan kontrak (langkah 7) tetap menolak selama penomoran belum dikonfirmasi
    await expectRejected(next(p), { status: 409, code: "CONFLICT", reason: "NUMBERING_NOT_CONFIRMED", inbox: true });
    // dua pelanggaran sekaligus pada pesanan baru (penomoran + buku tertutup): yang dijawab adalah penomoran (urutan pra-cek)
    await lockBooksThrough(D(2));
    await expectRejected(payload(), { status: 409, code: "CONFLICT", reason: "NUMBERING_NOT_CONFIRMED", inbox: true });
  });

  it("BOOKS_CLOSED (409): tanggal pembayaran ≤ tanggal kunci buku; sehari sesudah kunci diterima", async () => {
    await lockBooksThrough(D(2));
    const r = await expectRejected(payload(), { status: 409, code: "CONFLICT", reason: "BOOKS_CLOSED", inbox: true });
    expect(r.body.error?.message).toContain("Buku sudah ditutup");
    await expectRejected(payload({ payment: { paidAt: `${D(3)}T10:00:00+07:00` } }), { status: 409, code: "CONFLICT", reason: "BOOKS_CLOSED", inbox: true });
    expect((await post(payload({ payment: { paidAt: `${D(1)}T10:00:00+07:00` } }))).status).toBe(201);
  });

  it("BOOKS_CLOSED juga untuk pembayaran BERIKUTNYA pada invoice yang sudah ada (hanya tanggal pembayaran yang dihitung, bukan tanggal invoice)", async () => {
    const p = payload({ payment: { paidAt: `${D(5)}T10:00:00+07:00` } });
    await post(p);
    await lockBooksThrough(D(4));
    // pembayaran bertanggal D(2) (> kunci) pada invoice bertanggal D(5) (≤ kunci) tetap sah
    expect((await post(next(p, { payment: { paidAt: `${D(2)}T10:00:00+07:00` } }))).status).toBe(201);
    await expectRejected(next(p, { payment: { paidAt: `${D(4)}T10:00:00+07:00` } }), { status: 409, code: "CONFLICT", reason: "BOOKS_CLOSED", inbox: true });
  });

  it("ACCOUNT_OPENING_DATE (409): tanggal pembayaran sama dengan atau sebelum saldo awal akun penerima", async () => {
    await prisma.cashAccount.update({ where: { id: midtransAcct }, data: { openingDate: new Date(`${D(2)}T00:00:00.000Z`) } });
    const r = await expectRejected(payload(), { status: 409, code: "CONFLICT", reason: "ACCOUNT_OPENING_DATE", inbox: true }); // sama
    expect(r.body.error?.message).toContain("saldo awal");
    await prisma.cashAccount.update({ where: { id: midtransAcct }, data: { openingDate: new Date(`${D(1)}T00:00:00.000Z`) } });
    await expectRejected(payload(), { status: 409, code: "CONFLICT", reason: "ACCOUNT_OPENING_DATE", inbox: true }); // sebelum
    await prisma.cashAccount.update({ where: { id: midtransAcct }, data: { openingDate: new Date(`${D(3)}T00:00:00.000Z`) } });
    expect((await post(payload())).status).toBe(201); // saldo awal sehari sebelum pembayaran → sah
  });

  it("urutan pra-cek D9: BUKU TERTUTUP diperiksa sebelum saldo awal akun — tanggal yang melanggar keduanya → BOOKS_CLOSED, dengan pesan pra-cek eksplisit (bukan terjemahan galat trigger)", async () => {
    // Tanpa pra-cek eksplisit, pelanggaran buku tetap tertangkap trigger DB (terjemahan → BOOKS_CLOSED juga) — tetapi baru SESUDAH pra-cek saldo awal,
    // sehingga tanggal yang melanggar keduanya salah dijawab ACCOUNT_OPENING_DATE. Pesan pra-cek memuat tanggal kunci dalam format ISO.
    await prisma.cashAccount.update({ where: { id: midtransAcct }, data: { openingDate: new Date(`${D(2)}T00:00:00.000Z`) } });
    await lockBooksThrough(D(2));
    const r = await expectRejected(payload(), { status: 409, code: "CONFLICT", reason: "BOOKS_CLOSED", inbox: true });
    expect(r.body.error?.message).toContain(`Buku sudah ditutup sampai ${D(2)}`);
    // Buku dibuka lagi → penolakan berikutnya barulah soal saldo awal (urutan terjaga di kedua arah).
    await lockBooksThrough(null);
    await expectRejected(payload(), { status: 409, code: "CONFLICT", reason: "ACCOUNT_OPENING_DATE", inbox: true });
  });

  it("PRICE_MISMATCH (422): totalBill ≠ harga − diskon (masuk pengecualian); baris tak terhitung dari web diperlakukan sama", async () => {
    const r = await expectRejected(payload({ registration: { pricing: { totalBill: 3_000_000 } } }), { status: 422, code: "VALIDATION", reason: "PRICE_MISMATCH", inbox: true });
    expect(r.body.error?.fieldErrors).toHaveProperty(["registration.pricing.totalBill"]);
    await expectRejected(payload({ registration: { pricing: { discountAmount: 3_600_000, totalBill: 5 } } }), { status: 422, code: "VALIDATION", reason: "PRICE_MISMATCH", inbox: true });
  });

  it("PRICE_MISMATCH: hasil hitung FMS ≠ totalBill ATAU hitungan baris ditolak → rollback total termasuk pelanggan/produk yang sudah dibuat", async () => {
    hooks.draftTotalDelta = 1;
    const r1 = await expectRejected(payload(), { status: 422, code: "VALIDATION", reason: "PRICE_MISMATCH", inbox: true });
    expect(r1.body.error?.message).toContain("hasil hitung FMS");
    hooks.draftTotalDelta = 0;
    hooks.draftFailure = new AppError("VALIDATION", "Baris 1: diskon melebihi harga", { "lines.0": "Baris 1: diskon melebihi harga" });
    await expectRejected(payload(), { status: 422, code: "VALIDATION", reason: "PRICE_MISMATCH", inbox: true });
  });

  it("REGISTRATION_MISMATCH (422): event berikutnya dengan totalBill / harga / diskon / program / email berbeda dari invoice tersimpan; invoice tidak berubah", async () => {
    const p = payload();
    await post(p);
    const mism: [string, Json][] = [
      ["pricing.totalBill", { registration: { pricing: { totalBill: 3_000_000, discountAmount: 500_000 } } }],
      ["pricing.programPrice", { registration: { pricing: { programPrice: 3_600_000, totalBill: 3_350_000 } } }],
      ["pricing.discountAmount", { registration: { pricing: { discountAmount: 300_000, totalBill: 3_200_000 } } }],
      ["program.id", { registration: { program: { id: 18 } } }],
      ["participant.email", { registration: { participant: { email: "orang.lain@example.com" } } }],
    ];
    for (const [diff, over] of mism) {
      const r = await expectRejected(next(p, over), { status: 422, code: "VALIDATION", reason: "REGISTRATION_MISMATCH", inbox: true });
      expect(r.body.error?.differences, diff).toContain(diff);
    }
    expect(await orderRow(orderOf(p))).toMatchObject({ totalAmount: 3_250_000n, paidAmount: 1_000_000n });
    // perbedaan nama peserta TIDAK mismatch (nama tidak ditimpa; invoice tetap)
    expect((await post(next(p, { registration: { participant: { name: "Budi S." } } }))).status).toBe(201);
  });

  it("INVOICE_CANCELLED (409): pembayaran baru untuk pesanan yang invoicenya sudah dibatalkan Finance → ditolak keras dan masuk pengecualian (EXTERNAL_ID_REUSED, KIND_*, OVERPAYMENT dicakup di bagian lain)", async () => {
    const p = payload();
    const inv = dataOf(await post(p)).invoice;
    const stored = await orderRow(orderOf(p));
    await reversePayment(fx.finance, stored.payments[0]!.id, { reason: "Dibatalkan untuk uji" });
    await cancelInvoice(fx.finance, inv.id, { reason: "Pesanan dibatalkan uji" });
    const r = await expectRejected(next(p), { status: 409, code: "CONFLICT", reason: "INVOICE_CANCELLED", inbox: true });
    expect(r.body.error?.message).toContain("dibatalkan");
  });

  it("CONCURRENT_DUPLICATE (409): invoice pesanan yang sama baru di-commit pihak lain di sela proses → ditolak sementara, rollback total, TIDAK masuk pengecualian", async () => {
    const p = payload();
    let release!: () => void;
    const gate = new Promise<void>((r) => { release = r; });
    let held!: () => void;
    const holding = new Promise<void>((r) => { held = r; });
    // "pihak lain": draft dengan kunci alami yang sama, belum di-commit (tidak mengambil kunci penasihat pesanan)
    const holder = prisma.$transaction(async (tx) => {
      await createDraftTx(tx, fx.finance, invoiceInputSchema.parse(demiChefInput(fx)), { externalSource: "web-utama", externalRef: orderOf(p) });
      held();
      await gate;
    }, { timeout: 30_000 });
    await holding;
    const pending = post(p);
    await waitForBlockedQuery();
    release();
    await holder;
    const r = await pending;
    expect(r.status).toBe(409);
    expect(r.body.error).toMatchObject({ code: "CONFLICT", reason: "CONCURRENT_DUPLICATE" });
    expect(await counts()).toMatchObject({ invoices: 1, payments: 0, customers: 0, products: 0 }); // hanya draft milik pihak lain
    expect(await eventsOf(extIdOf(p))).toHaveLength(0);
    expect(((await rejectedAudits()).at(-1)!.after as Json).reason).toBe("CONCURRENT_DUPLICATE");
  });

  it("balapan kunci alami pembayaran: yang kalah membaca ulang di luar transaksi — isi sama → 200 (yang menang sudah mencatat); isi beda → EXTERNAL_ID_REUSED", async () => {
    const p = payload();
    await post(p); // invoice pesanan ada (event pertama)
    const stored = await orderRow(orderOf(p));
    const trx = (id: string) => `trx-${id}`;
    const race = async (q: Json, rowAmount: bigint, rowTxn: string) => {
      let release!: () => void;
      const gate = new Promise<void>((r) => { release = r; });
      let held!: () => void;
      const holding = new Promise<void>((r) => { held = r; });
      const holder = prisma.$transaction(async (tx) => {
        await tx.payment.create({
          data: {
            invoiceId: stored.id, entryType: "PAYMENT", paymentDate: new Date(`${D(2)}T00:00:00.000Z`), amount: rowAmount, method: "Midtrans – Transfer Bank", reference: rowTxn,
            cashAccountId: midtransAcct, recordedById: creds.systemUserId!, externalSource: "web-utama", externalRef: extIdOf(q),
            externalMeta: { paidAt: (q.payment as { paidAt: string }).paidAt },
          },
        });
        held();
        await gate;
      }, { timeout: 30_000 });
      await holding;
      const pending = post(q);
      await waitForBlockedQuery();
      release();
      await holder;
      return pending;
    };
    // isi sama (pesanan, nominal, waktu, transaksi) → 200
    const same = next(p, { payment: { amount: 500_000, serviceFee: 0, grossAmount: 500_000 } });
    const won = await race(same, 500_000n, (same.payment as { midtrans: { transactionId: string } }).midtrans.transactionId);
    expect(won.status, JSON.stringify(won.body)).toBe(200);
    expect(dataOf(won).created.payment).toBe(false);
    expect(await prisma.payment.count({ where: { externalRef: extIdOf(same) } })).toBe(1);
    expect(((await audit("integration.participant-payment.duplicate")).at(-1)!.after as Json).note).toBe("balapan kunci alami");
    // isi beda (nominal pemenang lain) → EXTERNAL_ID_REUSED
    const diff = next(p, { payment: { amount: 400_000, serviceFee: 0, grossAmount: 400_000 } });
    const lost = await race(diff, 450_000n, trx("x"));
    expect(lost.status).toBe(422);
    expect(lost.body.error).toMatchObject({ code: "VALIDATION", reason: "EXTERNAL_ID_REUSED" });
    expect(await prisma.payment.count({ where: { externalRef: extIdOf(diff) } })).toBe(1); // hanya baris pemenang
  });
});

// ───────────────────────────── Rollback total ─────────────────────────────

describe("rollback total pada kegagalan di tengah transaksi (D6, D9)", () => {
  it("buku ditutup di sela pembuatan draft dan penerbitan → BOOKS_CLOSED; tak ada pelanggan, produk, invoice, pembayaran, ataupun nomor terpakai", async () => {
    hooks.afterDraft = () => lockBooksThrough(D(2));
    const before = await counts();
    const r = await post(payload());
    expect(r.status).toBe(409);
    expect(r.body.error).toMatchObject({ code: "CONFLICT", reason: "BOOKS_CLOSED" });
    expect(await counts()).toEqual(before);
    expect(before).toMatchObject({ customers: 0, products: 0, invoices: 0, payments: 0, nextNumber: 434 });
    expect(await audit("customer.create")).toHaveLength(0); // audit ikut batal
    expect(await audit("invoice.issue")).toHaveLength(0);
  });

  it("buku ditutup SETELAH terbit tepat sebelum pembayaran (trigger DB menolak) → BOOKS_CLOSED, invoice yang baru terbit ikut batal dan nomor tidak hangus", async () => {
    hooks.afterIssue = () => lockBooksThrough(D(2));
    const r = await post(payload());
    expect(r.status).toBe(409);
    expect(r.body.error).toMatchObject({ code: "CONFLICT", reason: "BOOKS_CLOSED" });
    expect(await counts()).toMatchObject({ customers: 0, products: 0, invoices: 0, payments: 0, nextNumber: 434 });
    // setelah buku dibuka, kiriman ulang memakai nomor 00434 (tidak ada nomor yang bolong)
    hooks.afterIssue = null;
    await lockBooksThrough(null);
    expect(dataOf(await post(payload())).invoice.number).toBe("00434");
  });

  it("kegagalan acak setelah terbit (galat tak terduga) → 500, SEMUA batal, dan kunci idempotensi dibebaskan sehingga kiriman ulang dengan kunci yang SAMA berhasil", async () => {
    hooks.afterIssue = async () => { throw new Error("mati mendadak"); };
    const p = payload();
    const spy = vi.spyOn(console, "error").mockImplementation(() => undefined);
    const r = await post(p, { idem: "wp:crash-1" });
    spy.mockRestore();
    expect(r.status).toBe(500);
    expect(await counts()).toMatchObject({ customers: 0, products: 0, invoices: 0, payments: 0, nextNumber: 434 });
    expect(await prisma.integrationEvent.count()).toBe(0); // bukan penolakan bisnis
    hooks.afterIssue = null;
    const again = await post(p, { idem: "wp:crash-1" });
    expect(again.status).toBe(201);
    expect(again.res.headers.get("idempotent-replay")).toBeNull();
  });

  it("nomor invoice bentrok yang baru muncul DI SELA proses (lolos pra-cek: penghitung mundur setelah draft dibuat) → pelanggaran UNIQUE invoices.number diterjemahkan ke 409 INVOICE_NUMBER_COLLISION (bukan CONCURRENT_DUPLICATE), masuk kotak pengecualian, rollback total", async () => {
    const first = payload();
    const firstRes = await post(first);
    expect(firstRes.status).toBe(201);
    const used = await orderRow(orderOf(first));
    const p = payload({ registration: { participant: { email: "kedua@example.com" }, program: { id: 99 } } });
    hooks.afterDraft = async () => { await prisma.invoiceNumberSequence.update({ where: { scopeKey: "ALL" }, data: { nextValue: used.numberSeq! } }); };
    const before = { invoices: await prisma.invoice.count(), payments: await prisma.payment.count(), customers: await prisma.customer.count({ where: { externalSource: "web-utama" } }) };
    const spy = vi.spyOn(console, "error").mockImplementation(() => undefined);
    const r = await post(p);
    spy.mockRestore();
    expect(r.status, JSON.stringify(r.body)).toBe(409);
    expect(r.body.error).toMatchObject({ code: "CONFLICT", reason: "INVOICE_NUMBER_COLLISION" });
    expect({ invoices: await prisma.invoice.count(), payments: await prisma.payment.count(), customers: await prisma.customer.count({ where: { externalSource: "web-utama" } }) }).toEqual(before);
    expect(await eventsOf(extIdOf(p))).toMatchObject([{ reason: "INVOICE_NUMBER_COLLISION", status: "OPEN", attempts: 1 }]);
    expect(((await rejectedAudits()).at(-1)!.after as Json).reason).toBe("INVOICE_NUMBER_COLLISION");
  });

  it("pelanggaran kunci unik P2002: kunci alami (externalSource+externalRef) dan kode produk → balapan sementara CONCURRENT_DUPLICATE (tidak masuk kotak); kunci unik LAIN di luar dugaan → galat tak terduga 500 (tidak disamarkan sebagai balapan, tidak masuk kotak)", async () => {
    const unique = (meta: Record<string, unknown>) => new Prisma.PrismaClientKnownRequestError("Unique constraint failed", { code: "P2002", clientVersion: "6.19.3", meta });
    const spy = vi.spyOn(console, "error").mockImplementation(() => undefined);
    const cases: [Record<string, unknown>, number, string | undefined][] = [
      [{ modelName: "Customer", target: ["externalSource", "externalRef"] }, 409, "CONCURRENT_DUPLICATE"],
      [{ modelName: "Payment", target: ["externalSource", "externalRef"] }, 409, "CONCURRENT_DUPLICATE"],
      [{ modelName: "Product", target: ["code"] }, 409, "CONCURRENT_DUPLICATE"],
      [{ modelName: "Customer", target: ["email"] }, 500, undefined],
      [{ modelName: "Product", target: ["name"] }, 500, undefined],
      [{ modelName: "InvoiceItem", target: ["invoiceId", "lineNo"] }, 500, undefined],
      [{}, 500, undefined],
    ];
    try {
      for (const [meta, status, reason] of cases) {
        hooks.draftFailure = unique(meta);
        const p = payload();
        const r = await post(p);
        expect(r.status, JSON.stringify(meta)).toBe(status);
        expect(r.body.error?.reason, JSON.stringify(meta)).toBe(reason);
        expect(await eventsOf(extIdOf(p)), JSON.stringify(meta)).toHaveLength(0);
      }
    } finally {
      spy.mockRestore();
    }
    expect(await counts()).toMatchObject({ customers: 0, products: 0, invoices: 0, payments: 0, nextNumber: 434 });
  });

  it("kunci LAMA setelah penyebab diperbaiki tetap memutar galat lama (perilaku mesin); kunci BARU (…:r2) berhasil dan menutup pengecualian OPEN", async () => {
    const p = payload();
    await lockBooksThrough(D(2));
    expect((await post(p, { idem: "wp:fix-1" })).status).toBe(409);
    await lockBooksThrough(null);
    const replay = await post(p, { idem: "wp:fix-1" });
    expect(replay.status).toBe(409);
    expect(replay.res.headers.get("idempotent-replay")).toBe("true");
    expect((await eventsOf(extIdOf(p)))[0]).toMatchObject({ status: "OPEN" });
    const ok = await post(p, { idem: "wp:fix-1:r2" });
    expect(ok.status).toBe(201);
    expect((await eventsOf(extIdOf(p)))[0]).toMatchObject({ status: "RESOLVED", resolution: "PROCESSED", resolvedById: null, invoiceId: dataOf(ok).invoice.id, attempts: 1 });
  });
});

// ───────────────────────────── Kotak pengecualian (sisi tulis) ─────────────────────────────

describe("pencatatan pengecualian integrasi (D12)", () => {
  it("penolakan yang dicatat: baris OPEN berisi alasan, pesan, PAYLOAD LENGKAP (untuk 'Proses ulang'), X-Request-Id, dan percobaan 1; percobaan ulang menambah attempts (bukan baris baru)", async () => {
    await lockBooksThrough(D(2));
    const p = payload();
    const a = await post(p, { idem: "wp:inbox-1" });
    expect(a.status).toBe(409);
    const [ev] = await eventsOf(extIdOf(p));
    expect(ev).toMatchObject({
      clientId: creds.id, externalId: extIdOf(p), orderId: orderOf(p), status: "OPEN", reason: "BOOKS_CLOSED", attempts: 1, lastRequestId: a.res.headers.get("x-request-id"),
      resolvedAt: null, resolvedById: null, resolution: null, invoiceId: null,
    });
    expect(ev!.message).toContain("Buku sudah ditutup");
    expect(ev!.requestBody).toEqual(p); // payload lengkap, siap diproses ulang

    const b = await post(p, { idem: "wp:inbox-1:r2" });
    expect(b.status).toBe(409);
    const all = await eventsOf(extIdOf(p));
    expect(all).toHaveLength(1);
    expect(all[0]).toMatchObject({ id: ev!.id, attempts: 2, lastRequestId: b.res.headers.get("x-request-id") });
    expect(all[0]!.lastSeenAt.getTime()).toBeGreaterThanOrEqual(ev!.lastSeenAt.getTime());
    expect(all[0]!.firstSeenAt.getTime()).toBe(ev!.firstSeenAt.getTime());
  });

  it("alasan berbeda pada percobaan berikutnya memperbarui alasan & pesan; penolakan atas invoice yang sudah ada menautkan invoiceId (mis. OVERPAYMENT event kedua)", async () => {
    const p = payload();
    const inv = dataOf(await post(p)).invoice;
    const q = next(p, { payment: { amount: 2_300_000, serviceFee: 0, grossAmount: 2_300_000 } });
    expect((await post(q)).status).toBe(422);
    expect((await eventsOf(extIdOf(q)))[0]).toMatchObject({ reason: "OVERPAYMENT", invoiceId: inv.id, orderId: orderOf(p) });
    await lockBooksThrough(D(2));
    const q2 = merge(q, { payment: { amount: 100_000, grossAmount: 100_000 } });
    expect((await post(q2)).status).toBe(409);
    expect((await eventsOf(extIdOf(q)))[0]).toMatchObject({ reason: "BOOKS_CLOSED", attempts: 2 });
  });

  it("TIDAK dicatat: BEFORE_GO_LIVE, CONCURRENT_DUPLICATE (di atas), kegagalan bentuk skema, autentikasi/scope, dan kunci idempotensi bermasalah — hanya audit mesin untuk yang sampai ke layanan", async () => {
    const early = payload({ payment: { paidAt: `${D(40)}T10:00:00+07:00` } });
    expect((await post(early)).body.error?.reason).toBe("BEFORE_GO_LIVE");
    const shape = payload({ registration: { participant: { email: "bukan-email" } } });
    expect((await post(shape)).status).toBe(422);
    expect((await post(payload(), {}, { ...creds, secret: "salah" })).status).toBe(401);
    expect((await post(payload(), { idem: null })).status).toBe(400);
    expect(await prisma.integrationEvent.count()).toBe(0);
    const rejected = await rejectedAudits();
    expect(rejected.map((a) => (a.after as Json).reason ?? "SCHEMA").sort()).toEqual(["BEFORE_GO_LIVE", "SCHEMA"]);
  });

  it("penutupan otomatis: kiriman ulang yang berhasil (juga lewat 200 kunci alami) menutup baris OPEN → RESOLVED/PROCESSED; baris DISMISSED tidak disentuh; penolakan baru membuka kembali", async () => {
    const p = payload();
    await lockBooksThrough(D(2));
    await post(p);
    await lockBooksThrough(null);
    const ok = await post(p, { idem: "wp:close-r2" });
    expect(ok.status).toBe(201);
    const [closed] = await eventsOf(extIdOf(p));
    expect(closed).toMatchObject({ status: "RESOLVED", resolution: "PROCESSED", invoiceId: dataOf(ok).invoice.id });
    expect(closed!.resolvedAt).not.toBeNull();

    // penolakan BARU atas ID yang sama (isi berbeda → EXTERNAL_ID_REUSED) membuka kembali baris itu
    const clash = merge(p, { payment: { amount: 900_000, grossAmount: 904_440 } });
    expect((await post(clash)).body.error?.reason).toBe("EXTERNAL_ID_REUSED");
    expect((await eventsOf(extIdOf(p)))[0]).toMatchObject({ status: "OPEN", reason: "EXTERNAL_ID_REUSED", attempts: 2, resolvedAt: null, resolution: null });
    // kiriman asli lagi (200) menutupnya
    expect((await post(p, { idem: "wp:close-r3" })).status).toBe(200);
    expect((await eventsOf(extIdOf(p)))[0]).toMatchObject({ status: "RESOLVED", resolution: "PROCESSED" });

    // DISMISSED (keputusan Finance) dihormati: sukses di kemudian hari tidak mengubahnya
    const q = payload();
    await lockBooksThrough(D(2));
    await post(q);
    await lockBooksThrough(null);
    await prisma.integrationEvent.updateMany({ where: { externalId: extIdOf(q) }, data: { status: "DISMISSED", resolvedAt: new Date(), resolvedById: fx.finance.userId, resolution: "DISMISSED", resolutionNote: "Dicatat manual oleh Finance" } });
    expect((await post(q, { idem: "wp:dismiss-r2" })).status).toBe(201);
    expect((await eventsOf(extIdOf(q)))[0]).toMatchObject({ status: "DISMISSED", resolution: "DISMISSED" });
  });

  it("notifikasi push diantrekan hanya untuk Finance & Administrator (bukan Staf, bukan pengguna sistem); isi tanpa nama/nominal; kunci dedupe per percobaan; tidak untuk yang tidak dicatat", async () => {
    for (const u of [fx.admin, fx.finance, fx.staff, fx.staff2]) await device(u.userId);
    await device(creds.systemUserId!);
    await lockBooksThrough(D(2));
    const p = payload();
    await post(p, { idem: "wp:notify-1" });
    const ev = (await eventsOf(extIdOf(p)))[0]!;
    const rows = await prisma.notificationOutbox.findMany({ where: { category: "integration.exception" } });
    expect(rows.map((r) => r.userId).sort()).toEqual([fx.admin.userId, fx.finance.userId].sort());
    for (const r of rows) {
      expect(r).toMatchObject({ title: "Pengecualian integrasi baru", url: "/integration-exceptions?status=OPEN", tag: "integration-exceptions", dedupeKey: `integration.exception:${ev.id}:1` });
      expect(r.body).toBe(`Buku periode sudah ditutup — pesanan ${orderOf(p).slice(0, 8)}`);
      expect(r.body).not.toMatch(/Budi|3\.250|1\.000\.000|example\.com/);
    }
    // percobaan ke-2 → kunci dedupe baru (…:2) → pemberitahuan baru
    await post(p, { idem: "wp:notify-2" });
    const rows2 = await prisma.notificationOutbox.findMany({ where: { category: "integration.exception" } });
    expect(rows2).toHaveLength(4);
    expect(new Set(rows2.map((r) => r.dedupeKey))).toEqual(new Set([`integration.exception:${ev.id}:1`, `integration.exception:${ev.id}:2`]));
    // BEFORE_GO_LIVE tidak dicatat → tidak ada pemberitahuan baru
    await post(payload({ payment: { paidAt: `${D(40)}T10:00:00+07:00` } }));
    expect(await prisma.notificationOutbox.count({ where: { category: "integration.exception" } })).toBe(4);
  });

  it("kegagalan MENCATAT pengecualian tidak pernah menutupi galat asli: jawaban ke web tetap persis galat bisnisnya", async () => {
    const spy = vi.spyOn(console, "error").mockImplementation(() => undefined);
    await lockBooksThrough(D(2));
    // tabel kotak masuk "hilang" sesaat → penulisan pengecualian gagal sungguhan (galat DB)
    await prisma.$executeRawUnsafe(`ALTER TABLE integration_events RENAME TO integration_events_x`);
    try {
      const r = await post(payload());
      expect(r.status).toBe(409);
      expect(r.body.error).toMatchObject({ code: "CONFLICT", reason: "BOOKS_CLOSED" });
      expect(spy).toHaveBeenCalledWith("[integration] gagal mencatat pengecualian:", expect.anything());
    } finally {
      await prisma.$executeRawUnsafe(`ALTER TABLE integration_events_x RENAME TO integration_events`);
    }
    expect(await prisma.integrationEvent.count()).toBe(0);
  });

  it("dua penolakan PERTAMA bersamaan untuk externalId yang sama: yang kalah balapan (P2002 pada upsert) mengulang sebagai PEMBARUAN — satu baris OPEN, attempts 2; galat DB lain tidak diulang dan tidak melempar", async () => {
    const p = payload();
    const input = { clientId: creds.id, requestId: null, externalId: extIdOf(p), orderId: orderOf(p), requestBody: p, notify: false };
    const rejection = () => new AppError("CONFLICT", "Buku sudah ditutup", undefined, { reason: "BOOKS_CLOSED" });
    // Pemenang balapan menulis barisnya tepat saat upsert milik yang kalah gagal P2002 (INSERT bentrok pada unik (kredensial, externalId)).
    let raced = false;
    const racing = new Proxy(prisma, {
      get: (t, k) => k === "integrationEvent"
        ? {
          upsert: async (a: Prisma.IntegrationEventUpsertArgs) => {
            if (raced) return prisma.integrationEvent.upsert(a);
            raced = true;
            await prisma.integrationEvent.upsert(a);
            throw new Prisma.PrismaClientKnownRequestError("Unique constraint failed", { code: "P2002", clientVersion: "6.19.3", meta: {} });
          },
        }
        : Reflect.get(t, k),
    });
    const r = await recordIntegrationException(racing as unknown as typeof prisma, { ...input, error: rejection() });
    expect(r).toMatchObject({ attempts: 2, reason: "BOOKS_CLOSED" });
    expect(await eventsOf(extIdOf(p))).toMatchObject([{ status: "OPEN", reason: "BOOKS_CLOSED", attempts: 2 }]);

    // galat DB lain (bukan P2002): tidak diulang, tidak melempar (galat asli ke web tak boleh tertutup), dan tak ada baris
    const spy = vi.spyOn(console, "error").mockImplementation(() => undefined);
    let calls = 0;
    const failing = new Proxy(prisma, {
      get: (t, k) => k === "integrationEvent" ? { upsert: async () => { calls++; throw new Error("koneksi putus"); } } : Reflect.get(t, k),
    });
    expect(await recordIntegrationException(failing as unknown as typeof prisma, { ...input, externalId: "midtrans:lain", error: rejection() })).toBeNull();
    expect(calls).toBe(1);
    expect(spy).toHaveBeenCalledWith("[integration] gagal mencatat pengecualian:", expect.anything());
    expect(await eventsOf("midtrans:lain")).toHaveLength(0);
  });
});

// ───────────────────────────── Baca: status & PDF ─────────────────────────────

describe("GET status pesanan", () => {
  it("belum ada invoice → 404 NOT_FOUND reason INVOICE_NOT_FOUND; setelah DP → 200 dengan invoice + daftar pembayaran + lastChangedAt; UUID huruf besar dinormalkan", async () => {
    const p = payload();
    const none = await getStatus(orderOf(p));
    expect(none.status).toBe(404);
    expect(none.body.error).toMatchObject({ code: "NOT_FOUND", reason: "INVOICE_NOT_FOUND" });

    const created = dataOf(await post(p));
    const r = await getStatus(orderOf(p).toUpperCase());
    expect(r.status).toBe(200);
    const d = r.body.data as { invoice: InvoiceData; payments: Json[]; lastChangedAt: string };
    expect(d.invoice).toEqual(created.invoice);
    expect(d.payments).toEqual([{ id: created.payment.id, externalId: extIdOf(p), amount: 1_000_000, paymentDate: D(2), paidAt: `${D(2)}T14:03:22+07:00`, reversed: false }]);
    expect(Number.isNaN(Date.parse(d.lastChangedAt))).toBe(false);
    expect(r.res.headers.get("cache-control")).toBe("no-store");
  });

  it("mencerminkan keadaan TERKINI: pembayaran kedua, lalu pembalikan oleh Finance (reversed: true, dibayar turun)", async () => {
    const p = payload();
    await post(p);
    await post(next(p));
    let d = (await getStatus(orderOf(p))).body.data as { invoice: InvoiceData; payments: { reversed: boolean }[] };
    expect(d.invoice).toMatchObject({ paid: 2_000_000, balance: 1_250_000, paymentStatus: "PARTIAL" });
    expect(d.payments).toHaveLength(2);
    const rows = (await orderRow(orderOf(p))).payments;
    await reversePayment(fx.finance, rows[0]!.id, { reason: "Dibalik untuk uji status" });
    d = (await getStatus(orderOf(p))).body.data as { invoice: InvoiceData; payments: { reversed: boolean }[] };
    expect(d.invoice).toMatchObject({ paid: 1_000_000, balance: 2_250_000 });
    expect(d.payments.map((x) => x.reversed)).toEqual([true, false]);
  });

  it("orderId bukan UUID → 422 dengan fieldErrors.orderId; scope read wajib (kredensial hanya-tulis → 403)", async () => {
    const r = await getStatus("bukan-uuid");
    expect(r.status).toBe(422);
    expect(r.body.error?.fieldErrors).toHaveProperty("orderId");
    const writeOnly = await useCredential({ scopes: ["participant-payments:write"] }, "Hanya tulis");
    const forbidden = await getStatus(randomUUID(), writeOnly);
    expect(forbidden.status).toBe(403);
    expect(forbidden.body.error?.code).toBe("FORBIDDEN");
  });
});

describe("GET pdf: INVOICE untuk DP, KWITANSI + LUNAS untuk pembayaran penuh (D10)", () => {
  interface PdfData { filename: string; contentType: string; documentType: string; invoiceNumber: string; paymentStatus: string; sha256: string; paidAsOf: number; contentBase64: string }

  it("belum ada invoice → 404 INVOICE_NOT_FOUND", async () => {
    const r = await getPdf(randomUUID());
    expect(r.status).toBe(404);
    expect(r.body.error).toMatchObject({ code: "NOT_FOUND", reason: "INVOICE_NOT_FOUND" });
  });

  it("DP: JSON base64 PDF sah — judul INVOICE, 'Sisa Tagihan', tanpa KWITANSI/LUNAS; sha256 cocok dengan byte; nama berkas konvensi FMS; paidAsOf = ledger", async () => {
    const p = payload();
    await post(p);
    const r = await getPdf(orderOf(p));
    expect(r.status).toBe(200);
    const d = r.body.data as PdfData;
    expect(d).toMatchObject({ filename: "Invoice_00434_Budi_Santoso.pdf", contentType: "application/pdf", documentType: "INVOICE", invoiceNumber: "00434", paymentStatus: "PARTIAL", paidAsOf: 1_000_000 });
    const buf = pdfBytes(d.contentBase64);
    expect(buf.subarray(0, 5).toString()).toBe("%PDF-");
    expect(d.sha256).toBe(createHash("sha256").update(buf).digest("hex"));
    const text = pdfText(buf, "dp");
    expect(text).toContain("INVOICE");
    expect(text).toContain("Sisa Tagihan");
    expect(text).not.toContain("KWITANSI");
    expect(text).not.toContain("LUNAS");
    const t = squash(drawnText(buf));
    expect(t).toContain(squash("Pembayaran diterima Rp. 1.000.000,-"));
    expect(t).toContain(squash("Sisa Tagihan Rp. 2.250.000,-"));
    expect(squash(text)).toContain(squash("Training of Trainers BNSP — Peserta: Budi Santoso"));
    expect(t).toContain(squash("Customer : Budi Santoso"));
  });

  it("penuh: judul KWITANSI + watermark LUNAS, 'Sisa Tagihan Rp. 0,-'; filename Kwitansi_…; documentType KWITANSI; paidAsOf = total", async () => {
    const p = payload({ payment: { kind: "penuh", amount: 3_250_000, serviceFee: 0, grossAmount: 3_250_000 } });
    await post(p);
    const d = (await getPdf(orderOf(p))).body.data as PdfData;
    expect(d).toMatchObject({ filename: "Kwitansi_00434_Budi_Santoso.pdf", documentType: "KWITANSI", paymentStatus: "PAID", paidAsOf: 3_250_000 });
    const buf = pdfBytes(d.contentBase64);
    expect(d.sha256).toBe(createHash("sha256").update(buf).digest("hex"));
    const text = pdfText(buf, "penuh");
    expect(text).toContain("KWITANSI");
    expect(text).toContain("LUNAS");
    const t = squash(drawnText(buf));
    expect(t).toContain(squash("Sisa Tagihan Rp. 0,-"));
    expect(t).toContain("LUNAS");
  });

  it("PDF mencerminkan keadaan TERKINI setiap diminta: DP → DP kedua (paidAsOf & sisa berubah) → pembalikan (kembali INVOICE, watermark hilang)", async () => {
    const p = payload();
    await post(p);
    const a = (await getPdf(orderOf(p))).body.data as PdfData;
    await post(next(p, { payment: { amount: 2_000_000, serviceFee: 0, grossAmount: 2_000_000 } }));
    const b = (await getPdf(orderOf(p))).body.data as PdfData;
    expect(b.paidAsOf).toBe(3_000_000);
    expect(b.sha256).not.toBe(a.sha256);
    expect(squash(drawnText(pdfBytes(b.contentBase64)))).toContain(squash("Sisa Tagihan Rp. 250.000,-"));
    // lunas lewat DP ketiga yang < sisa tidak mungkin; lunasi lewat pencatatan manual Finance (jalur manusia) → KWITANSI
    const inv = await orderRow(orderOf(p));
    await recordPayment(fx.finance, { cashAccountId: midtransAcct, invoiceId: inv.id, paymentDate: D(1), amount: 250_000, method: "Transfer", reference: "MANUAL-1" });
    const c = (await getPdf(orderOf(p))).body.data as PdfData;
    expect(c).toMatchObject({ documentType: "KWITANSI", paymentStatus: "PAID", paidAsOf: 3_250_000, filename: "Kwitansi_00434_Budi_Santoso.pdf" });
    // pembalikan pembayaran manual → invoice lagi, tanpa LUNAS
    await reversePayment(fx.finance, (await orderRow(orderOf(p))).payments.find((x) => x.reference === "MANUAL-1")!.id, { reason: "Dibalik untuk uji PDF" });
    const e = (await getPdf(orderOf(p))).body.data as PdfData;
    expect(e).toMatchObject({ documentType: "INVOICE", paymentStatus: "PARTIAL", paidAsOf: 3_000_000 });
    expect(pdfText(pdfBytes(e.contentBase64), "dibalik")).not.toContain("LUNAS");
  });

  it("scope read wajib; kredensial hanya-baca tidak dapat POST (403); tanpa tanda tangan sah → 401", async () => {
    const p = payload();
    await post(p);
    const readOnly = await useCredential({ scopes: ["participant-payments:read"] }, "Hanya baca");
    expect((await getPdf(orderOf(p), readOnly)).status).toBe(200);
    expect((await getStatus(orderOf(p), readOnly)).status).toBe(200);
    const w = await post(payload(), {}, readOnly);
    expect(w.status).toBe(403);
    expect(w.body.error?.code).toBe("FORBIDDEN");
    expect(await counts()).toMatchObject({ invoices: 1, payments: 1 });
    const writeOnly = await useCredential({ scopes: ["participant-payments:write"] }, "Hanya tulis");
    expect((await getPdf(orderOf(p), writeOnly)).status).toBe(403);
    expect((await getPdf(orderOf(p), { ...creds, secret: "salah" })).status).toBe(401);
  });
});

// ───────────────────────────── Pelanggan & produk (D4, D5) ─────────────────────────────

describe("pelanggan asal web: kunci email huruf kecil (D4)", () => {
  it("pelanggan sama (email sama) untuk pesanan BERBEDA → satu pelanggan; invoice kedua menautkannya; created.customer false", async () => {
    const a = payload();
    const b = payload();
    const ra = dataOf(await post(a));
    const rb = dataOf(await post(b));
    expect(rb.created).toMatchObject({ invoice: true, customer: false, product: false });
    expect(rb.customer.id).toBe(ra.customer.id);
    expect(await counts()).toMatchObject({ customers: 1, products: 1, invoices: 2, payments: 2 });
    expect((await orderRow(orderOf(b))).customerId).toBe(ra.customer.id);
  });

  it("nama berbeda untuk email yang sama → nama LAMA dipertahankan (invoice kedua memakai nama lama); selisih nama dicatat di audit mesin", async () => {
    const a = payload();
    const ra = dataOf(await post(a));
    const b = payload({ registration: { participant: { name: "Budi S. Santoso" } } });
    const rb = dataOf(await post(b));
    expect(rb.customer).toMatchObject({ id: ra.customer.id, name: "Budi Santoso" });
    expect((await orderRow(orderOf(b))).customerNameSnapshot).toBe("Budi Santoso");
    expect((await prisma.customer.findUniqueOrThrow({ where: { id: ra.customer.id } })).name).toBe("Budi Santoso");
    const rec = await audit("integration.participant-payment.recorded");
    expect((rec[1]!.after as Json).customerNameDiffers).toEqual({ stored: "Budi Santoso", received: "Budi S. Santoso" });
    expect((rec[0]!.after as Json).customerNameDiffers).toBeUndefined();
    // deskripsi baris memakai nama pada pendaftaran itu (bukan nama pelanggan lama)
    expect((await orderRow(orderOf(b))).items[0]!.description).toContain("Peserta: Budi S. Santoso");
  });

  it("email besar/kecil dianggap sama (dinormalisasi huruf kecil) dan tersimpan huruf kecil", async () => {
    const a = payload({ registration: { participant: { email: "  Budi@Example.COM " } } });
    const ra = dataOf(await post(a));
    expect(ra.customer.email).toBe("budi@example.com");
    const rb = dataOf(await post(payload({ registration: { participant: { email: "BUDI@example.com" } } })));
    expect(rb.customer.id).toBe(ra.customer.id);
    expect(await prisma.customer.count({ where: { externalSource: "web-utama" } })).toBe(1);
  });

  it("dua peserta bernama sama dengan email BERBEDA → dua pelanggan; pelanggan manual bernama sama tidak terganggu dan tidak dipakai", async () => {
    const manual = await prisma.customer.create({ data: { name: "Budi Santoso", normalizedName: "budi santoso", cityKey: "", createdById: fx.admin.userId } });
    const a = dataOf(await post(payload()));
    const b = dataOf(await post(payload({ registration: { participant: { email: "budi.lain@example.com" } } })));
    expect(new Set([a.customer.id, b.customer.id, manual.id]).size).toBe(3);
    expect(await prisma.customer.count({ where: { normalizedName: "budi santoso" } })).toBe(3);
  });

  it("pelanggan yang diarsipkan diaktifkan kembali otomatis (+audit); tidak menggagalkan pesanan berbayar", async () => {
    const a = payload();
    const ra = dataOf(await post(a));
    await prisma.customer.update({ where: { id: ra.customer.id }, data: { isActive: false, archivedAt: new Date() } });
    const rb = await post(payload());
    expect(rb.status).toBe(201);
    expect(await prisma.customer.findUniqueOrThrow({ where: { id: ra.customer.id } })).toMatchObject({ isActive: true, archivedAt: null });
    const au = await audit("customer.unarchive");
    expect(au).toHaveLength(1);
    expect(au[0]).toMatchObject({ actorId: creds.systemUserId, entityId: ra.customer.id });
    expect(((await audit("integration.participant-payment.recorded"))[1]!.after as Json).customerReactivated).toBe(true);
  });

  it("telepon aneh dibuang tanpa menggagalkan pesanan; telepon yang lolos aturan FMS dipakai apa adanya", async () => {
    const cases: [unknown, string | null][] = [["abc", null], ["12", null], ["0".repeat(40), null], ["", null], [null, null], ["+62 812-3456-7890", "+62 812-3456-7890"], ["(021) 555.1234", "(021) 555.1234"]];
    for (const [phone, want] of cases) {
      const email = `telp-${randomUUID().slice(0, 8)}@example.com`;
      const p = payload({ registration: { participant: { email, phone } } });
      const r = await post(p);
      expect(r.status, String(phone)).toBe(201);
      expect((await prisma.customer.findUniqueOrThrow({ where: { id: dataOf(r).customer.id } })).phone, String(phone)).toBe(want);
    }
  });

  it("instansi masuk catatan internal pelanggan; tanpa instansi catatan kosong", async () => {
    const withInst = dataOf(await post(payload()));
    expect((await prisma.customer.findUniqueOrThrow({ where: { id: withInst.customer.id } })).internalNote).toBe("Instansi: PT Maju Jaya");
    const without = dataOf(await post(payload({ registration: { participant: { email: "tanpa.instansi@example.com", institution: undefined } } })));
    expect((await prisma.customer.findUniqueOrThrow({ where: { id: without.customer.id } })).internalNote).toBeNull();
  });

  it("nama non-Latin (CJK/Arab) diterima: pelanggan, invoice, dan PDF tetap terbentuk (nama berkas tanpa huruf Latin → 'Invoice_<no>_.pdf')", async () => {
    for (const name of ["山田 太郎", "محمد أحمد"]) {
      const email = `${randomUUID().slice(0, 8)}@example.com`;
      const p = payload({ registration: { participant: { name, email } } });
      const r = await post(p);
      expect(r.status, name).toBe(201);
      expect(dataOf(r).customer.name).toBe(name);
      expect((await prisma.customer.findUniqueOrThrow({ where: { id: dataOf(r).customer.id } })).normalizedName).toBe("");
      const pdf = await getPdf(orderOf(p));
      expect(pdf.status, name).toBe(200);
      expect(pdfBytes((pdf.body.data as { contentBase64: string }).contentBase64).subarray(0, 5).toString()).toBe("%PDF-");
    }
    expect(await prisma.customer.count({ where: { externalSource: "web-utama" } })).toBe(2); // dua peserta non-Latin = dua pelanggan (identitas = email)
  });
});

describe("produk WEB-<id> (D5) dan deskripsi baris (D6)", () => {
  it("event berikutnya untuk program yang sama memakai produk yang sama; nama & harga default mengikuti web, invoice lama TIDAK berubah (snapshot)", async () => {
    const a = payload();
    await post(a);
    const first = await prisma.product.findUniqueOrThrow({ where: { code: "WEB-17" } });
    const b = payload({ registration: { program: { title: "ToT BNSP (Baru)" }, pricing: { programPrice: 4_000_000, totalBill: 3_750_000 } } });
    const rb = dataOf(await post(b));
    expect(rb.created.product).toBe(false);
    const upd = await prisma.product.findUniqueOrThrow({ where: { code: "WEB-17" } });
    expect(upd).toMatchObject({ id: first.id, name: "ToT BNSP (Baru)", defaultPrice: 4_000_000n, unit: "Peserta", category: "Web Utama" });
    expect(await prisma.product.count({ where: { code: { startsWith: "WEB-" } } })).toBe(1);
    expect((await orderRow(orderOf(a))).items[0]).toMatchObject({ unitPrice: 3_500_000n, programText: "Training of Trainers BNSP" }); // invoice lama utuh
    expect((await orderRow(orderOf(b))).items[0]).toMatchObject({ unitPrice: 4_000_000n, programText: "ToT BNSP (Baru)" });
    expect(await audit("product.update")).toHaveLength(1);
  });

  it("produk yang diarsipkan diaktifkan kembali otomatis (+audit) — tidak menggagalkan pesanan berbayar", async () => {
    await post(payload());
    await prisma.product.update({ where: { code: "WEB-17" }, data: { isActive: false, archivedAt: new Date() } });
    const r = await post(payload());
    expect(r.status).toBe(201);
    expect(await prisma.product.findUniqueOrThrow({ where: { code: "WEB-17" } })).toMatchObject({ isActive: true, archivedAt: null });
    expect((await audit("product.update"))[0]!.after).toMatchObject({ isActive: true });
  });

  it("program berbeda → produk berbeda (WEB-17 vs WEB-99); produk tidak punya pajak", async () => {
    await post(payload());
    const r = dataOf(await post(payload({ registration: { program: { id: 99, title: "Program Lain" } } })));
    expect(r.created.product).toBe(true);
    expect((await prisma.product.findMany({ where: { code: { startsWith: "WEB-" } }, orderBy: { code: "asc" } })).map((x) => [x.code, x.taxConfigId])).toEqual([["WEB-17", null], ["WEB-99", null]]);
  });

  it("program tanpa jadwal → deskripsi tanpa bagian 'Jadwal'; hanya mulai → satu tanggal; mulai = selesai → satu tanggal", async () => {
    const none = payload({ registration: { program: { scheduleId: undefined, scheduleStart: undefined, scheduleEnd: undefined } } });
    expect((await post(none)).status).toBe(201);
    expect((await orderRow(orderOf(none))).items[0]!.description).toBe("Training of Trainers BNSP — Peserta: Budi Santoso");
    const startOnly = payload({ registration: { program: { scheduleEnd: undefined } } });
    await post(startOnly);
    expect((await orderRow(orderOf(startOnly))).items[0]!.description).toBe("Training of Trainers BNSP — Peserta: Budi Santoso — Jadwal: 15 Feb 2027");
    const sameDay = payload({ registration: { program: { scheduleEnd: "2027-02-15" } } });
    await post(sameDay);
    expect((await orderRow(orderOf(sameDay))).items[0]!.description).toContain("Jadwal: 15 Feb 2027");
    expect((await orderRow(orderOf(sameDay))).items[0]!.description).not.toContain("–");
  });

  it("judul program sangat panjang (1000 karakter): nama produk dipotong 160, deskripsi baris utuh (≤ 3000), PDF tetap terbentuk", async () => {
    const title = "Pelatihan ".repeat(100).trim(); // 999 karakter
    const p = payload({ registration: { program: { title } } });
    expect((await post(p)).status).toBe(201);
    const prod = await prisma.product.findUniqueOrThrow({ where: { code: "WEB-17" } });
    expect(prod.name.length).toBeLessThanOrEqual(160); // dipotong di 160 lalu ujung spasi dibuang
    expect(prod.name.length).toBeGreaterThan(150);
    expect(title.startsWith(prod.name)).toBe(true);
    const line = (await orderRow(orderOf(p))).items[0]!;
    expect(line.description.startsWith(title)).toBe(true);
    expect(line.description.length).toBeLessThanOrEqual(3000);
    expect(line.programText).toBe(prod.name);
    const pdf = await getPdf(orderOf(p));
    expect(pdf.status).toBe(200);
  });

  it("judul 1001 karakter → 422 (batas bentuk), bukan 500", async () => {
    const r = await post(payload({ registration: { program: { title: "x".repeat(1001) } } }));
    expect(r.status).toBe(422);
    expect(r.body.error?.fieldErrors).toHaveProperty(["registration.program.title"]);
  });
});

// ───────────────────────────── Bentuk payload, autentikasi, audit ─────────────────────────────

describe("bentuk payload: 422 dengan fieldErrors bertitik, tanpa reason, tanpa pengecualian, tanpa menyimpan apa pun (D9 langkah skema)", () => {
  const bad: [string, Json, string][] = [
    ["email tidak valid", { registration: { participant: { email: "bukan-email" } } }, "registration.participant.email"],
    ["nama terlalu pendek", { registration: { participant: { name: "A" } } }, "registration.participant.name"],
    ["nama memuat karakter NUL", { registration: { participant: { name: "Bu\u0000di" } } }, "registration.participant.name"],
    ["nominal pecahan", { payment: { amount: 1000.5, grossAmount: 1_004_440.5 } }, "payment.amount"],
    ["nominal nol", { payment: { amount: 0, grossAmount: 4_440 } }, "payment.amount"],
    ["nominal negatif", { payment: { amount: -5 } }, "payment.amount"],
    ["nominal berupa string", { payment: { amount: "1000000" } }, "payment.amount"],
    ["grossAmount ≠ amount + serviceFee", { payment: { grossAmount: 1_000_000 } }, "payment.grossAmount"],
    ["paidAt tanpa offset", { payment: { paidAt: `${D(2)}T14:03:22` } }, "payment.paidAt"],
    ["paidAt bukan tanggal", { payment: { paidAt: "kemarin" } }, "payment.paidAt"],
    ["jenis tak dikenal", { payment: { kind: "cicilan" } }, "payment.kind"],
    ["sumber bukan midtrans", { payment: { source: "manual" } }, "payment.source"],
    ["status transaksi tak dikenal", { payment: { midtrans: { transactionStatus: "pending" } } }, "payment.midtrans.transactionStatus"],
    ["ID transaksi kosong", { payment: { midtrans: { transactionId: "" } } }, "payment.midtrans.transactionId"],
    ["ID pembayaran berspasi", { payment: { externalId: "midtrans: abc" } }, "payment.externalId"],
    ["metode memuat spasi", { payment: { method: "bank transfer" } }, "payment.method"],
    ["orderId bukan UUID", { registration: { orderId: "123" } }, "registration.orderId"],
    ["ID program negatif", { registration: { program: { id: -1 } } }, "registration.program.id"],
    ["judul kosong", { registration: { program: { title: "   " } } }, "registration.program.title"],
    ["tanggal jadwal rusak", { registration: { program: { scheduleStart: "2027-02-30" } } }, "registration.program.scheduleStart"],
    ["totalBill nol", { registration: { pricing: { totalBill: 0 } } }, "registration.pricing.totalBill"],
    ["harga pecahan", { registration: { pricing: { programPrice: 3_500_000.5 } } }, "registration.pricing.programPrice"],
  ];
  it.each(bad)("%s", async (_name, over, path) => {
    const before = await counts();
    const p = payload(over);
    const r = await post(p);
    expect(r.status, JSON.stringify(r.body)).toBe(422);
    expect(r.body.error?.code).toBe("VALIDATION");
    expect(r.body.error?.reason).toBeUndefined();
    expect(r.body.error?.fieldErrors).toHaveProperty([path]);
    expect(await counts()).toEqual(before);
    expect(await prisma.integrationEvent.count()).toBe(0);
    const a = (await rejectedAudits()).at(-1)!;
    expect((a.after as Json).fieldErrors).toHaveProperty([path]);
  });

  it("badan kosong / bukan objek / bukan JSON → 422 atau 400; tanpa Content-Type JSON → 400", async () => {
    expect((await post({})).status).toBe(422);
    expect((await post([])).status).toBe(422);
    expect((await post(null)).status).toBe(422);
    const notJson = await post(undefined, { rawBody: "{bukan json" });
    expect(notJson.status).toBe(400);
    const noType = await post(payload(), { noContentType: true });
    expect(noType.status).toBe(400);
    expect(await counts()).toMatchObject({ invoices: 0, payments: 0 });
  });

  it("kolom tak dikenal di badan diabaikan (tidak menggagalkan, tidak tersimpan di payload pengecualian)", async () => {
    const p = merge(payload(), { registration: { catatan: "abaikan" }, ekstra: { a: 1 } });
    expect((await post(p)).status).toBe(201);
    await lockBooksThrough(D(1));
    const q = merge(payload(), { registration: { catatan: "abaikan" }, ekstra: { a: 1 } });
    await post(q);
    const ev = (await eventsOf(extIdOf(q)))[0]!;
    expect(JSON.stringify(ev.requestBody)).not.toContain("abaikan");
  });
});

describe("autentikasi dan kunci idempotensi (lapisan mesin) untuk endpoint ini", () => {
  it("tanpa Idempotency-Key → 400; kunci terlalu pendek → 400; tanda tangan salah → 401; scope hanya-baca → 403 — tidak ada yang tersimpan", async () => {
    expect((await post(payload(), { idem: null })).body.error?.code).toBe("IDEMPOTENCY_KEY_REQUIRED");
    expect((await post(payload(), { idem: "pendek" })).body.error?.code).toBe("IDEMPOTENCY_KEY_INVALID");
    expect((await post(payload(), {}, { ...creds, secret: "salah" })).status).toBe(401);
    const readOnly = await useCredential({ scopes: ["participant-payments:read"] }, "Hanya baca");
    expect((await post(payload(), {}, readOnly)).status).toBe(403);
    expect(await counts()).toMatchObject({ invoices: 0, payments: 0, customers: 0, products: 0 });
  });

  it("kredensial yang DICABUT tidak dapat memproses; GET pun ditolak", async () => {
    const { revokeApiClient } = await import("@/server/services/integration-clients");
    const p = payload();
    await revokeApiClient(fx.admin, creds.id, { reason: "Dicabut untuk uji" });
    expect((await post(p)).status).toBe(401);
    expect((await getStatus(orderOf(p))).status).toBe(401);
    expect(await counts()).toMatchObject({ invoices: 0, payments: 0 });
  });
});

describe("pengguna sistem (D1) pada jalur pembayaran", () => {
  it("kredensial LAMA tanpa pengguna sistem dibuatkan secara malas pada pembayaran pertama; invoice & pembayaran dibuat oleh pengguna itu", async () => {
    const legacy = await prisma.apiClient.create({
      data: {
        keyId: newKeyId(), name: "Klien lama", scopes: ["participant-payments:write", "participant-payments:read"], createdById: fx.admin.userId,
        receivingCashAccountId: midtransAcct, goLiveDate: new Date(`${GO_LIVE}T00:00:00.000Z`),
      },
    });
    expect(legacy.systemUserId).toBeNull();
    const c: MachineCreds = { keyId: legacy.keyId, secret: deriveSecret(legacy.id, legacy.secretVersion) };
    const p = payload();
    expect((await post(p, {}, c)).status).toBe(201);
    const after = await prisma.apiClient.findUniqueOrThrow({ where: { id: legacy.id } });
    expect(after.systemUserId).not.toBeNull();
    expect(await prisma.user.findUniqueOrThrow({ where: { id: after.systemUserId! } })).toMatchObject({ email: `api:${legacy.keyId}`, isSystem: true, role: "FINANCE", name: "Integrasi: Klien lama" });
    expect(await orderRow(orderOf(p))).toMatchObject({ createdById: after.systemUserId, issuedById: after.systemUserId });
  });

  it("nama kredensial diganti → pengguna sistem mengikuti; pembayaran berikutnya tercatat atas nama baru (tidak memakai baris basi)", async () => {
    await updateApiClient(fx.admin, creds.id, { name: "Web utama — nama baru" });
    const p = payload();
    await post(p);
    const inv = await prisma.invoice.findFirstOrThrow({ where: { externalRef: orderOf(p) }, include: { createdBy: { select: { name: true } } } });
    expect(inv.createdBy.name).toBe("Integrasi: Web utama — nama baru");
    expect((await audit("payment.record"))[0]!.actorId).toBe(creds.systemUserId);
  });

  it("dua kredensial berbeda memproses bersamaan: masing-masing atas nama pengguna sistemnya sendiri", async () => {
    const other = await useCredential({}, "Web utama kedua");
    const [a, b] = await Promise.all([post(payload(), {}, creds), post(payload({ registration: { participant: { email: "kedua@example.com" } } }), {}, other)]);
    expect([a.status, b.status]).toEqual([201, 201]);
    const rows = await prisma.payment.findMany({ orderBy: { createdAt: "asc" } });
    expect(new Set(rows.map((r) => r.recordedById)).size).toBe(2); // dua pengguna sistem berbeda
  });
});

describe("audit (D15) dan pengaman ganda lintas modul (D7)", () => {
  it("setiap pemrosesan menulis audit mesin (pelaku api:<keyId>, tanpa pengguna) berisi requestId, orderId, externalId, invoiceId; plus audit layanan atas nama pengguna sistem", async () => {
    const p = payload();
    const r = await post(p);
    const keyId = (await prisma.apiClient.findUniqueOrThrow({ where: { id: creds.id } })).keyId;
    const [rec] = await audit("integration.participant-payment.recorded");
    expect(rec).toMatchObject({ actorId: null, actorEmail: `api:${keyId}`, actorRole: null, entityType: "Invoice", entityId: dataOf(r).invoice.id });
    expect(rec!.summary).toContain("[Web utama — pembayaran peserta]");
    expect(rec!.after).toMatchObject({
      requestId: r.res.headers.get("x-request-id"), orderId: orderOf(p), externalId: extIdOf(p), invoiceId: dataOf(r).invoice.id, paymentId: dataOf(r).payment.id,
      kind: "dp", amount: 1_000_000, created: { invoice: true, payment: true, customer: true, product: true }, paid: 1_000_000, balance: 2_250_000, paymentStatus: "PARTIALLY_PAID", via: "machine",
    });
    // audit layanan bawaan: pelaku = pengguna sistem (bukan manusia, bukan null)
    for (const action of ["customer.create", "product.create", "invoice.create_draft", "invoice.issue", "payment.record"]) {
      const rows = await audit(action);
      expect(rows, action).toHaveLength(1);
      expect(rows[0], action).toMatchObject({ actorId: creds.systemUserId, actorEmail: `api:${keyId}`, actorRole: "FINANCE" });
    }
    expect((await audit("invoice.create_draft"))[0]!.after).toMatchObject({ orderId: orderOf(p), externalId: extIdOf(p), externalSource: "web-utama", via: "machine" });
    expect((await audit("payment.record"))[0]!.after).toMatchObject({ externalId: extIdOf(p), amount: 1_000_000, cashAccountId: midtransAcct });
  });

  it("GET tidak menulis audit", async () => {
    const p = payload();
    await post(p);
    const n = await prisma.auditLog.count();
    await getStatus(orderOf(p));
    await getPdf(orderOf(p));
    expect(await prisma.auditLog.count()).toBe(n);
  });

  it("entri kas masuk yang mirip (akun sama, nominal sama, ±7 hari) TIDAK menolak pembayaran terverifikasi: tetap dicatat dengan penanda otomatis + audit", async () => {
    const cash = await createEntry(fx.finance, {
      requestKey: randomUUID(), entryDate: D(3), cashAccountId: midtransAcct, counterAccountId: fx.coa["4-2200"], direction: "IN", amount: 1_000_000, description: "Setoran lain yang mirip",
    }, { requireKey: true });
    const p = payload();
    const r = await post(p);
    expect(r.status).toBe(201);
    const pay = await prisma.payment.findFirstOrThrow({ where: { externalRef: extIdOf(p) } });
    expect(pay.duplicateOverrideReason).toBe(`AUTO: pembayaran web-utama terverifikasi ${(p.payment as { midtrans: { transactionId: string } }).midtrans.transactionId}; mirip entri kas ${cash.id}`);
    expect(((await audit("payment.record"))[0]!.after as Json).duplicateOverride).toMatchObject({ ofCashEntryId: cash.id });
    expect(((await audit("integration.participant-payment.recorded"))[0]!.after as Json).duplicateOverrideReason).toContain("AUTO:");
  });

  it("dua peserta berbeda membayar nominal yang sama pada akun yang sama pada hari yang sama → keduanya tercatat tanpa penanda (bukan duplikat)", async () => {
    const a = await post(payload({ registration: { participant: { email: "a@example.com" } } }));
    const b = await post(payload({ registration: { participant: { email: "b@example.com" } } }));
    expect([a.status, b.status]).toEqual([201, 201]);
    expect(await prisma.payment.count({ where: { duplicateOverrideReason: { not: null } } })).toBe(0);
  });

  it("pembayaran ke-N untuk pesanan yang sama bernominal SAMA dengan DP sebelumnya tidak ditahan (pemeriksaan serupa manual dilewati; kunci alami lebih kuat)", async () => {
    const p = payload();
    await post(p);
    const r = await post(next(p)); // 1.000.000 lagi, metode sama, tanggal sama
    expect(r.status).toBe(201);
    expect(await prisma.payment.count({ where: { invoiceId: dataOf(r).invoice.id } })).toBe(2);
  });
});

describe("tidak merusak jalur manusia", () => {
  it("invoice hasil integrasi tampil normal untuk pengguna manusia: PDF via jalur manusia identik isinya; pembayaran manual Finance pada invoice yang sama tetap bisa", async () => {
    const p = payload();
    await post(p);
    const inv = await orderRow(orderOf(p));
    const { renderInvoicePdf } = await import("@/server/pdf/render");
    const human = await renderInvoicePdf(fx.finance, inv.id);
    expect(human.doc).toMatchObject({ status: "ISSUED", paid: false, number: "00434", filename: "Invoice_00434_Budi_Santoso.pdf", total: 3_250_000, settled: 1_000_000, balance: 2_250_000 });
    const sys = (await getPdf(orderOf(p))).body.data as { filename: string; contentBase64: string };
    expect(sys.filename).toBe(human.doc.filename);
    expect(drawnText(pdfBytes(sys.contentBase64))).toBe(drawnText(human.buffer)); // teks tergambar sama persis (byte PDF berbeda karena stempel waktu)
    expect(pdfText(human.buffer, "human")).toContain("Sisa Tagihan");
    const manual = await recordPayment(fx.finance, { cashAccountId: midtransAcct, invoiceId: inv.id, paymentDate: D(1), amount: 100_000, method: "Transfer", reference: "MANUAL-2" });
    expect(manual.amount).toBe(100_000);
    expect(dataOf(await post(next(p))).invoice).toMatchObject({ paid: 2_100_000, balance: 1_150_000 });
  });

  it("InvoiceDocument membawa total/settled/balance numerik pada semua status (draft: pratinjau total − DP; terbit: ledger; batal: 0) tanpa mengubah teks PDF jalur manusia", async () => {
    const { renderInvoicePdf } = await import("@/server/pdf/render");
    const draft = await createDraft(fx.finance, demiChefInput(fx, { invoiceDate: D(10), downPayment: 4_000_000 }));
    expect((await renderInvoicePdf(fx.finance, draft.id)).doc).toMatchObject({ status: "DRAFT", total: 14_000_000, settled: 0, balance: 10_000_000 });
    const issued = await issueInvoice(fx.finance, draft.id); // DP 4.000.000 dibukukan saat terbit
    expect((await renderInvoicePdf(fx.finance, issued.id)).doc).toMatchObject({ status: "ISSUED", paid: false, total: 14_000_000, settled: 4_000_000, balance: 10_000_000 });
    const plain = await issueInvoice(fx.finance, (await createDraft(fx.finance, demiChefInput(fx, { invoiceDate: D(10) }))).id);
    expect((await renderInvoicePdf(fx.finance, plain.id)).doc).toMatchObject({ status: "ISSUED", total: 14_000_000, settled: 0, balance: 14_000_000 }); // tanpa pembayaran
    await cancelInvoice(fx.finance, plain.id, { reason: "Dibatalkan untuk uji numerik" });
    expect((await renderInvoicePdf(fx.finance, plain.id)).doc).toMatchObject({ status: "CANCELLED", total: 14_000_000, settled: 0, balance: 0 });
  });

  it("invoice biasa (bukan web) tidak terpengaruh: nomor berlanjut berurutan; penerbitan manual tetap bekerja", async () => {
    const d = await createDraft(fx.finance, demiChefInput(fx));
    expect((await issueInvoice(fx.finance, d.id)).number).toBe("00434");
    expect(dataOf(await post(payload())).invoice.number).toBe("00435");
  });
});

// ───────────────────────────── Kunci penasihat (serialisasi) ─────────────────────────────

describe("kunci penasihat: pemrosesan MENUNGGU kunci yang sedang dipegang pihak lain (D4, D5, D7, D9)", () => {
  /** Tahan kunci penasihat transaksi `key`, jalankan permintaan, pastikan permintaan benar-benar MENUNGGU, lepaskan, dan pastikan akhirnya berhasil. */
  async function blockedUntilReleased(key: string, p: Json): Promise<void> {
    let release!: () => void;
    const gate = new Promise<void>((r) => { release = r; });
    let held!: () => void;
    const holding = new Promise<void>((r) => { held = r; });
    const holder = prisma.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${key}, 0))`;
      held();
      await gate;
    }, { timeout: 30_000 });
    await holding;
    const pending = post(p);
    await waitForBlockedQuery();
    expect(await prisma.invoice.count(), "belum ada yang tersimpan selama kunci ditahan").toBe(0);
    release();
    await holder;
    expect((await pending).status).toBe(201);
    expect(await prisma.invoice.count()).toBe(1);
  }

  it("kunci per-pesanan wp-order:<orderId> (DP + pelunasan satu pesanan, pengiriman ganda)", async () => {
    const p = payload();
    await blockedUntilReleased(`wp-order:${orderOf(p)}`, p);
  });
  it("kunci per-pelanggan web-customer:<email> (satu pelanggan per email)", async () => {
    await blockedUntilReleased("web-customer:budi@example.com", payload());
  });
  it("kunci per-produk web-product:<id program> (satu produk per program)", async () => {
    await blockedUntilReleased("web-product:17", payload());
  });
  it("kunci lintas-modul receipt-dup:<akun penerima>:<nominal> (D7): kunci yang SAMA dengan DP invoice, pembayaran invoice, dan penerimaan lain — pemeriksaan 'penerimaan serupa' tidak dapat dilewati balapan", async () => {
    await blockedUntilReleased(`receipt-dup:${midtransAcct}:1000000`, payload());
  });

  it("akun penerima dinonaktifkan Finance DI SELA (transaksinya belum commit): pemrosesan menunggu kunci akun lalu ditolak ACCOUNT_NOT_CONFIGURED (409 + masuk pengecualian), bukan galat 422 tanpa reason dari lapisan keuangan (D9)", async () => {
    let release!: () => void;
    const gate = new Promise<void>((r) => { release = r; });
    let held!: () => void;
    const holding = new Promise<void>((r) => { held = r; });
    const holder = prisma.$transaction(async (tx) => {
      await tx.cashAccount.update({ where: { id: midtransAcct }, data: { isActive: false } }); // belum commit: baris akun terkunci
      held();
      await gate;
    }, { timeout: 30_000 });
    await holding;
    const p = payload();
    const pending = post(p);
    await waitForBlockedQuery();
    expect(await prisma.invoice.count(), "belum ada yang tersimpan selama akun dikunci pihak lain").toBe(0);
    release();
    await holder;
    const r = await pending;
    // Pra-cek mengunci akun (FOR SHARE) SEBELUM membaca status aktif, sehingga yang terbaca adalah keadaan SESUDAH nonaktivasi; tanpa kunci itu, pra-cek
    // membaca "aktif" dan baru tertahan di pencatatan kas — yang lalu menolak tanpa reason (bukan penolakan bisnis yang tampil di kotak pengecualian).
    expect(r.status, JSON.stringify(r.body)).toBe(409);
    expect(r.body.error).toMatchObject({ code: "CONFLICT", reason: "ACCOUNT_NOT_CONFIGURED" });
    expect(await eventsOf(extIdOf(p))).toMatchObject([{ status: "OPEN", reason: "ACCOUNT_NOT_CONFIGURED" }]);
    expect(await counts()).toMatchObject({ invoices: 0, payments: 0 });
  });

  it("pesanan yang SUDAH punya invoice: pemrosesan menunggu kunci baris invoice (lockInvoice) agar serial dengan pembayaran manual Finance (D7)", async () => {
    const p = payload();
    const first = await post(p);
    expect(first.status).toBe(201);
    const invoiceId = dataOf(first).invoice.id;
    // FOR KEY SHARE hanya bertabrakan dengan FOR UPDATE milik lockInvoice — pembaruan baris biasa (applyLedger) dan pemeriksaan FK tidak ikut tertahan,
    // sehingga permintaan yang menunggu di sini membuktikan kunci itu diambil secara eksplisit (bukan kebetulan tertahan oleh UPDATE belakangan).
    let release!: () => void;
    const gate = new Promise<void>((r) => { release = r; });
    let held!: () => void;
    const holding = new Promise<void>((r) => { held = r; });
    const holder = prisma.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT id FROM invoices WHERE id = ${invoiceId}::uuid FOR KEY SHARE`;
      held();
      await gate;
    }, { timeout: 30_000 });
    await holding;
    const pending = post(next(p));
    await waitForBlockedQuery();
    expect(await prisma.payment.count(), "belum ada pembayaran baru selama kunci baris ditahan").toBe(1);
    release();
    await holder;
    expect((await pending).status).toBe(201);
    expect(await prisma.payment.count()).toBe(2);
  });

  it("dua pesanan bersamaan untuk program yang sama tetapi email BERBEDA → satu produk, dua pelanggan, keduanya 201", async () => {
    const [a, b] = await Promise.all([
      post(payload({ registration: { participant: { email: "a@example.com" } } })),
      post(payload({ registration: { participant: { email: "b@example.com" } } })),
    ]);
    expect([a.status, b.status]).toEqual([201, 201]);
    expect(await counts()).toMatchObject({ customers: 2, products: 1, invoices: 2, payments: 2 });
  });
});

// ───────────────────────────── Pemakaian ulang layanan ("Proses ulang") ─────────────────────────────

describe("layanan dapat dipakai ulang di luar route (Proses ulang Finance, tahap berikutnya)", () => {
  const principalOf = async (): Promise<MachinePrincipal> => {
    const c = await prisma.apiClient.findUniqueOrThrow({ where: { id: creds.id } });
    return { clientId: c.id, keyId: c.keyId, name: c.name, scopes: ["participant-payments:write"], ip: null, userAgent: "proses-ulang", requestId: randomUUID() };
  };

  it("payload tersimpan di kotak pengecualian lolos skema lagi; diproses dengan via 'reprocess' → sukses, baris OPEN ditutup atas nama Finance, audit via=reprocess", async () => {
    const p = payload();
    await lockBooksThrough(D(2));
    expect((await post(p)).status).toBe(409);
    await lockBooksThrough(null);
    const ev = (await eventsOf(extIdOf(p)))[0]!;
    const input = participantPaymentSchema.parse(ev.requestBody); // payload lengkap yang sama → sah
    const out = await processParticipantPayment(prisma, input, { principal: await principalOf(), via: "reprocess", resolvedById: fx.finance.userId });
    expect(out.status).toBe(201);
    expect(out.data.invoice).toMatchObject({ number: "00434", paid: 1_000_000 });
    expect((await eventsOf(extIdOf(p)))[0]).toMatchObject({ status: "RESOLVED", resolution: "PROCESSED", resolvedById: fx.finance.userId, invoiceId: out.data.invoice.id });
    expect(((await audit("integration.participant-payment.recorded"))[0]!.after as Json).via).toBe("reprocess");
    // memproses lagi payload yang sama → 200 (kunci alami), bukan pembayaran ganda
    expect((await processParticipantPayment(prisma, input, { principal: await principalOf(), via: "reprocess" })).status).toBe(200);
    expect(await counts()).toMatchObject({ invoices: 1, payments: 1 });
  });

  it("jam acuan: paidAt ≤ 5 menit di depan yang melewati tengah malam dijepit ke HARI INI (tak pernah bertanggal masa depan); > 5 menit ditolak", async () => {
    const principal = await principalOf();
    const now = new Date(`${TODAY}T23:58:00+07:00`);
    const ok = payload({ payment: { paidAt: `${addDays(TODAY, 1)}T00:01:00+07:00` } }); // +3 menit, tanggal WIB besok
    const out = await processParticipantPayment(prisma, participantPaymentSchema.parse(ok), { principal, now });
    expect(out.status).toBe(201);
    expect(out.data.invoice.issuedAt).toBe(TODAY);
    expect(isoDay((await prisma.payment.findFirstOrThrow({ where: { externalRef: extIdOf(ok) } })).paymentDate)).toBe(TODAY);
    expect(out.data.payment.paidAt).toBe(`${addDays(TODAY, 1)}T00:01:00+07:00`); // waktu asli tetap tercatat apa adanya
    const tooFar = payload({ payment: { paidAt: `${addDays(TODAY, 1)}T00:05:00+07:00` } }); // +7 menit
    const e = await err(processParticipantPayment(prisma, participantPaymentSchema.parse(tooFar), { principal, now }));
    expect(e).toMatchObject({ code: "VALIDATION", extra: { reason: "PAID_AT_IN_FUTURE" } });
  });
});

// ───────────────────────────── Label & bentuk teks ─────────────────────────────

describe("label metode & teks satu baris", () => {
  it("metode Midtrans dipetakan ke label FMS (2–40 karakter); jenis yang belum dikenal tetap diterima apa adanya", async () => {
    const cases: [string, string][] = [["bank_transfer", "Midtrans – Transfer Bank"], ["qris", "Midtrans – QRIS"], ["gopay", "Midtrans – GoPay"], ["credit_card", "Midtrans – Kartu Kredit"], ["jenis_baru_midtrans", "Midtrans – jenis_baru_midtrans"]];
    for (const [method, label] of cases) {
      const p = payload({ payment: { method } });
      const r = await post(p);
      expect(r.status, method).toBe(201);
      expect((await orderRow(orderOf(p))).payments[0]!.method, method).toBe(label);
      expect((await orderRow(orderOf(p))).paymentMethod, method).toBe(label);
    }
    const long = payload({ payment: { method: "x".repeat(40) } });
    expect((await post(long)).status).toBe(201);
    const stored = (await orderRow(orderOf(long))).payments[0]!.method;
    expect(stored.length).toBeGreaterThanOrEqual(2);
    expect(stored.length).toBeLessThanOrEqual(40);
  });

  it("nama peserta & judul program dilipat jadi satu baris (baris baru/tab/spasi ganda tidak merusak deskripsi dan nama berkas)", async () => {
    const p = payload({ registration: { participant: { name: "  Budi \n\t Santoso  " }, program: { title: "Training\nof   Trainers\tBNSP" } } });
    expect((await post(p)).status).toBe(201);
    const inv = await orderRow(orderOf(p));
    expect(inv.items[0]!.description).toBe("Training of Trainers BNSP — Peserta: Budi Santoso — Jadwal: 15 Feb 2027–19 Feb 2027");
    expect(inv.customer.name).toBe("Budi Santoso");
    expect((await prisma.product.findUniqueOrThrow({ where: { code: "WEB-17" } })).name).toBe("Training of Trainers BNSP");
  });
});
