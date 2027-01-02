import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { prisma } from "@/server/db";
import { resetDb, seedFixtures, demiChefInput, type Fixtures } from "../helpers/db";
import { lockBooksThrough } from "../helpers/lock";
import { setAccrualStart } from "../helpers/accrual-era";
import type { MachineCreds } from "../helpers/machine";
import { D, GO_LIVE, OPENING, extIdOf, makeCallers, next, orderOf, payloadAhead as payload, type Json } from "../helpers/participant-payload";
import { createApiClient } from "@/server/services/integration-clients";
import { markClearing } from "../helpers/clearing";
import { createDraft, issueInvoice } from "@/server/services/invoices";
import { getIntegrationException, listIntegrationExceptions, reprocessIntegrationException } from "@/server/services/integration-exceptions";
import { updateTaxProfile } from "@/server/services/finance-tax";
import { recordPkpStatusChange } from "@/server/services/pkp-status";
import { EXCEPTION_REASONS, EXCEPTION_REASON_IDS } from "@/lib/integration/exception-reasons";
import { AppError } from "@/server/errors";

/**
 * R7-C3 (keputusan CEO #110; kontrak v1.2 §6 langkah 10, §7): invoice dari web diterbitkan TANPA PPN karena lembaga non-PKP. Bila `company_settings.isPkp = true`,
 * pesanan BARU tidak diterbitkan: `422 TAX_PROFILE_MISMATCH`, masuk kotak Pengecualian, tanpa invoice/pelanggan/produk/pembayaran/nomor terpakai, dan dapat
 * diproses ulang setelah profil pajak dikoreksi (`fixableInFms = true`). Non-PKP berjalan persis seperti sebelumnya. Seluruhnya lewat route bertanda tangan.
 */
let fx: Fixtures;
let midtransAcct: string;
let creds: MachineCreds & { id: string; systemUserId: string | null };
const { post } = makeCallers(() => creds);

const counts = async () => ({
  customers: await prisma.customer.count({ where: { externalSource: "web-utama" } }),
  products: await prisma.product.count({ where: { code: { startsWith: "WEB-" } } }),
  invoices: await prisma.invoice.count(),
  items: await prisma.invoiceItem.count(),
  payments: await prisma.payment.count(),
  plans: await prisma.revenueRecognitionPlan.count(),
  nextNumber: (await prisma.invoiceNumberSequence.findUniqueOrThrow({ where: { scopeKey: "ALL" } })).nextValue,
});
const eventsOf = (extId: string) => prisma.integrationEvent.findMany({ where: { externalId: extId } });
const rejectedAudits = () => prisma.auditLog.findMany({ where: { action: "integration.participant-payment.rejected" }, orderBy: { createdAt: "asc" } });
const err = async (p: Promise<unknown>) => (await p.then(() => null, (e: unknown) => e)) as AppError;
const setPkp = (isPkp: boolean) => prisma.companySettings.update({ where: { id: 1 }, data: { isPkp } });

beforeEach(async () => {
  await resetDb();
  fx = await seedFixtures({ finance: true, openingDate: OPENING });
  const coa = await prisma.coaAccount.create({ data: { code: "1-1210", name: "Midtrans (dalam penyelesaian)", type: "ASET", manualEntry: false } });
  midtransAcct = (await prisma.cashAccount.create({
    data: { name: "Midtrans (dalam penyelesaian)", kind: "BANK", coaAccountId: coa.id, openingBalance: 0n, openingDate: new Date(`${OPENING}T00:00:00.000Z`) },
  })).id;
  await markClearing(fx.admin, midtransAcct);
  const { client, secret } = await createApiClient(fx.admin, {
    name: "Web utama — pembayaran peserta", scopes: ["participant-payments:write", "participant-payments:read"], receivingCashAccountId: midtransAcct, goLiveDate: GO_LIVE,
  });
  const row = await prisma.apiClient.findUniqueOrThrow({ where: { id: client.id } });
  creds = { keyId: client.keyId, secret, id: client.id, systemUserId: row.systemUserId };
});
afterEach(() => { vi.restoreAllMocks(); });

/** Penolakan TAX_PROFILE_MISMATCH yang benar: 422 ber-reason, TIDAK ada yang tersimpan (termasuk produk WEB-<id> dan nomor), satu baris kotak OPEN, satu audit penolakan. */
async function expectPkpRejected(p: Json, want: { attempts?: number } = {}) {
  const before = await counts();
  const auditsBefore = (await rejectedAudits()).length;
  const r = await post(p);
  expect(r.status, JSON.stringify(r.body)).toBe(422);
  expect(r.body.error).toMatchObject({ code: "VALIDATION", reason: "TAX_PROFILE_MISMATCH" });
  expect(r.body.error?.message).toMatch(/PKP/);
  expect(await counts(), "tidak ada pelanggan, produk WEB-<id>, invoice, baris, rencana, nomor, atau pembayaran yang tertinggal").toEqual(before);
  const [ev, ...rest] = await eventsOf(extIdOf(p));
  expect(rest).toHaveLength(0);
  expect(ev).toMatchObject({ status: "OPEN", reason: "TAX_PROFILE_MISMATCH", attempts: want.attempts ?? 1, orderId: orderOf(p), clientId: creds.id, invoiceId: null });
  const audits = await rejectedAudits();
  expect(audits.length).toBe(auditsBefore + 1);
  expect((audits.at(-1)!.after as Json).reason).toBe("TAX_PROFILE_MISMATCH");
  return { r, ev: ev! };
}

describe("R7-C3: pengaman PKP — pesanan web ditolak bila company_settings.isPkp = true (#110)", () => {
  it("PKP → 422 TAX_PROFILE_MISMATCH, masuk kotak Pengecualian; tanpa invoice, pelanggan, produk WEB-<id>, pembayaran, nomor terpakai, dan tanpa audit layanan", async () => {
    await setPkp(true);
    const p = payload();
    const { ev } = await expectPkpRejected(p);
    expect(ev.message).toMatch(/Pajak → Ubah profil pajak/);
    expect(await counts()).toMatchObject({ customers: 0, products: 0, invoices: 0, items: 0, payments: 0, nextNumber: 434 });
    for (const action of ["customer.create", "product.create", "invoice.create_draft", "invoice.issue", "payment.record"]) {
      expect(await prisma.auditLog.count({ where: { action } }), action).toBe(0);
    }
    expect(await prisma.product.findUnique({ where: { code: "WEB-17" } })).toBeNull();
    expect((await prisma.companySettings.findUniqueOrThrow({ where: { id: 1 } })).isPkp).toBe(true); // pengaturan tidak disentuh
    const stored = ev.requestBody as { registration: { orderId: string } };
    expect(stored.registration.orderId).toBe(orderOf(p)); // badan lengkap tersimpan untuk Proses ulang
  });

  it("non-PKP → perilaku PERSIS seperti sebelumnya: 201, invoice terbit tanpa PPN, pembayaran tercatat, tidak masuk kotak", async () => {
    expect((await prisma.companySettings.findUniqueOrThrow({ where: { id: 1 } })).isPkp).toBe(false);
    const p = payload();
    const r = await post(p);
    expect(r.status, JSON.stringify(r.body)).toBe(201);
    expect(await counts()).toMatchObject({ customers: 1, products: 1, invoices: 1, items: 1, payments: 1 });
    expect(await eventsOf(extIdOf(p))).toHaveLength(0);
    const inv = await prisma.invoice.findFirstOrThrow({ include: { items: true } });
    expect(inv).toMatchObject({ status: "ISSUED", totalAmount: 3_250_000n, paidAmount: 1_000_000n });
    expect(inv.items[0]!.taxConfigId).toBeNull();
    expect(inv.items[0]!.taxSnapshot).toBeNull();
    expect(inv).toMatchObject({ taxAmount: 0n, taxBaseAmount: 0n });
    const rows = await prisma.$queryRaw<{ vat: bigint; lines: bigint }[]>`SELECT "taxAmount"::bigint AS vat, (SELECT count(*) FROM invoice_items WHERE "taxConfigId" IS NOT NULL) AS lines FROM invoices`;
    expect(rows).toEqual([{ vat: 0n, lines: 0n }]);
  });

  it("alasan PKP dipilih HANYA oleh isPkp: dua kiriman identik, sebelum dan sesudah isPkp dikoreksi, berbeda hasil (SQL langsung pada company_settings)", async () => {
    await prisma.$executeRaw`UPDATE company_settings SET "isPkp" = true WHERE id = 1`;
    const p = payload();
    await expectPkpRejected(p);
    await prisma.$executeRaw`UPDATE company_settings SET "isPkp" = false WHERE id = 1`;
    const r = await post(p, { idem: `wp:${extIdOf(p)}:r2` });
    expect(r.status, JSON.stringify(r.body)).toBe(201);
  });

  it("dapat diproses ulang: status PKP dikoreksi lewat SAKLAR status PKP (Administrator; #137/#149) lalu Proses ulang (Finance) → invoice terbit, pembayaran tercatat, baris RESOLVED", async () => {
    await setPkp(true);
    const p = payload();
    const { ev } = await expectPkpRejected(p);
    // DTO kotak: dapat diperbaiki di FMS
    const dto = await getIntegrationException(fx.finance, ev.id);
    expect(dto).toMatchObject({ reason: "TAX_PROFILE_MISMATCH", fixableInFms: true, canReprocess: true });
    expect(dto.fix).toMatch(/Pajak → Ubah profil pajak/);
    // selama masih PKP, Proses ulang ditolak lagi (percobaan + 1, tetap OPEN, tidak ada yang tersimpan)
    const before = await counts();
    const again = await err(reprocessIntegrationException(fx.finance, ev.id, {}));
    expect(again).toMatchObject({ status: 422, extra: { reason: "TAX_PROFILE_MISMATCH" } });
    expect(await counts()).toEqual(before);
    expect(await prisma.integrationEvent.findUniqueOrThrow({ where: { id: ev.id } })).toMatchObject({ status: "OPEN", attempts: 2 });
    // [PKP-4, #149] profil pajak tidak lagi menerima isPkp; koreksi lewat jalur sungguhan = saklar status PKP (Administrator), garis dasar "Bukan PKP"
    expect(await err(updateTaxProfile(fx.admin, { isPkp: false, regime: "NONE", rateBps: null }))).toMatchObject({ status: 422, extra: { reason: "PKP_VIA_SWITCH_ONLY" } });
    expect((await recordPkpStatusChange(fx.admin, { isPkp: false, effectiveDate: "2000-01-01", reason: "Koreksi: lembaga non-PKP (#110)" })).inForce).toBe(false);
    const out = await reprocessIntegrationException(fx.finance, ev.id, {});
    expect(out).toMatchObject({ alreadyRecorded: false });
    expect(out.invoiceNumber).toBe("00434");
    expect(await prisma.integrationEvent.findUniqueOrThrow({ where: { id: ev.id } })).toMatchObject({ status: "RESOLVED", resolution: "PROCESSED", resolvedById: fx.finance.userId });
    expect(await counts()).toMatchObject({ customers: 1, products: 1, invoices: 1, payments: 1 });
  });

  it("kiriman ulang web (kunci baru) setelah profil pajak dikoreksi → 201 dan baris Pengecualian menutup sendiri", async () => {
    await setPkp(true);
    const p = payload();
    const { ev } = await expectPkpRejected(p);
    await setPkp(false);
    expect((await post(p, { idem: `wp:${extIdOf(p)}:r2` })).status).toBe(201);
    expect(await prisma.integrationEvent.findUniqueOrThrow({ where: { id: ev.id } })).toMatchObject({ status: "RESOLVED", resolution: "PROCESSED", resolvedById: null });
  });

  it("kiriman ulang yang sama selama masih PKP → tetap 422, satu baris kotak, percobaan bertambah; kunci SAMA memutar jawaban lama", async () => {
    await setPkp(true);
    const p = payload();
    await expectPkpRejected(p);
    const again = await post(p, { idem: "kunci-pkp-2" });
    expect(again.status).toBe(422);
    expect(await eventsOf(extIdOf(p))).toHaveLength(1);
    expect((await eventsOf(extIdOf(p)))[0]!.attempts).toBe(2);
    const replay = await post(p, { idem: "kunci-pkp-2" });
    expect(replay.res.headers.get("idempotent-replay")).toBe("true");
    expect((await eventsOf(extIdOf(p)))[0]!.attempts).toBe(2);
  });

  it("daftar & filter alasan di kotak Pengecualian menemukan barisnya (label dari katalog, dapat diperbaiki di FMS)", async () => {
    await setPkp(true);
    const p = payload();
    const { ev } = await expectPkpRejected(p);
    const list = await listIntegrationExceptions(fx.finance, { status: "OPEN", reason: "TAX_PROFILE_MISMATCH" });
    expect(list.total).toBe(1);
    expect(list.items[0]).toMatchObject({ id: ev.id, reasonLabel: EXCEPTION_REASONS.TAX_PROFILE_MISMATCH.label, fixableInFms: true });
    expect(EXCEPTION_REASON_IDS).toContain("TAX_PROFILE_MISMATCH");
  });
});

describe("R7-C3: yang TIDAK berubah — jalur lain tetap seperti sekarang", () => {
  it("pembayaran yang SUDAH tercatat dikirim ulang (kunci baru) sesudah lembaga menjadi PKP → tetap 200 (dedupe di depan); invoice dan pembayaran tidak berubah", async () => {
    const p = payload();
    expect((await post(p)).status).toBe(201);
    await setPkp(true);
    const dup = await post(p, { idem: `wp:${extIdOf(p)}:r2` });
    expect(dup.status, JSON.stringify(dup.body)).toBe(200);
    expect(await counts()).toMatchObject({ invoices: 1, payments: 1 });
    expect(await eventsOf(extIdOf(p))).toHaveLength(0);
  });

  it("pembayaran BERIKUTNYA pada pesanan yang invoicenya terbit saat non-PKP tetap dicatat walau lembaga kemudian PKP (tidak ada invoice baru; uang yang diterima harus tercatat)", async () => {
    const first = payload();
    expect((await post(first)).status).toBe(201);
    await setPkp(true);
    const second = next(first, { payment: { amount: 500_000, serviceFee: 0, grossAmount: 500_000 } });
    const r = await post(second);
    expect(r.status, JSON.stringify(r.body)).toBe(201);
    expect(await counts()).toMatchObject({ invoices: 1, payments: 2 });
    expect(await prisma.invoice.findFirstOrThrow()).toMatchObject({ paidAmount: 1_500_000n });
  });

  it("invoice MANUAL (draft → terbit) tidak dipengaruhi isPkp = true; pesanan web berikutnya tetap ditolak dan tidak memakai nomor", async () => {
    await setPkp(true);
    const draft = await createDraft(fx.finance, demiChefInput(fx, { invoiceDate: D(10) }));
    const issued = await issueInvoice(fx.finance, draft.id);
    expect(issued.number).toBe("00434"); // nomor pertama dipakai invoice manual
    await expectPkpRejected(payload());
    expect((await prisma.invoiceNumberSequence.findUniqueOrThrow({ where: { scopeKey: "ALL" } })).nextValue).toBe(435);
    await setPkp(false);
    const r = await post(payload());
    expect(r.status).toBe(201);
    expect(r.body.data).toMatchObject({ invoice: { number: "00435" } }); // tidak ada nomor yang hangus oleh penolakan PKP
  });

  it("era akrual: PKP + jadwal tidak ada → TAX_PROFILE_MISMATCH (bukan PROGRAM_PERIOD_REQUIRED) dan produk WEB-<id> TIDAK tertinggal; non-PKP + jadwal tidak ada tetap PROGRAM_PERIOD_REQUIRED dengan produk tertinggal", async () => {
    await setAccrualStart(D(45));
    await setPkp(true);
    const noSchedule = (): Json => payload({ registration: { program: { scheduleStart: undefined, scheduleEnd: undefined } } });
    const p = noSchedule();
    const { ev } = await expectPkpRejected(p);
    expect(ev.reason).toBe("TAX_PROFILE_MISMATCH");
    expect(await prisma.product.count({ where: { code: "WEB-17" } })).toBe(0);
    await setPkp(false);
    const q = noSchedule();
    const r = await post(q);
    expect(r.status).toBe(422);
    expect(r.body.error?.reason).toBe("PROGRAM_PERIOD_REQUIRED");
    expect(await prisma.product.count({ where: { code: "WEB-17" } })).toBe(1); // perilaku v1.1 tidak berubah
  });

  it("era akrual dengan jadwal sah dan non-PKP: 201 seperti v1.1 (rencana pengakuan seq 1 dibuat); PKP dikoreksi → Proses ulang menghasilkan hasil yang sama", async () => {
    await setAccrualStart(D(45));
    await setPkp(true);
    const p = payload();
    const { ev } = await expectPkpRejected(p);
    await setPkp(false);
    await reprocessIntegrationException(fx.finance, ev.id, {});
    expect(await prisma.revenueRecognitionPlan.count()).toBe(1);
    expect(await counts()).toMatchObject({ invoices: 1, payments: 1, plans: 1 });
  });
});

describe("R7-C3: urutan pemeriksaan (kontrak §6)", () => {
  it("pemeriksaan tanpa database dan konfigurasi mendahului PKP; PKP mendahului jenis/nominal, periode, dan nomor invoice", async () => {
    await setPkp(true);
    // tanpa DB: fraud, harga, jenis belum didukung → alasannya sendiri (langkah 2)
    const fraud = payload({ payment: { method: "credit_card", midtrans: { transactionStatus: "capture", fraudStatus: "challenge" } } });
    expect((await post(fraud)).body.error?.reason).toBe("FRAUD_NOT_ACCEPTED");
    expect((await post(payload({ registration: { pricing: { totalBill: 3_000_000 } } }))).body.error?.reason).toBe("PRICE_MISMATCH");
    expect((await post(payload({ payment: { kind: "pelunasan" } }))).body.error?.reason).toBe("KIND_NOT_SUPPORTED");
    // konfigurasi/pembukuan (langkah 4–9) mendahului PKP
    await lockBooksThrough(D(2));
    expect((await post(payload())).body.error?.reason).toBe("BOOKS_CLOSED");
    await lockBooksThrough(null);
    // setelah itu PKP lebih dulu daripada jenis/nominal (event pertama)
    expect((await post(payload({ payment: { kind: "penuh" } }))).body.error?.reason).toBe("TAX_PROFILE_MISMATCH"); // penuh ≠ total → KIND_MISMATCH bila bukan PKP
    await setPkp(false);
    expect((await post(payload({ payment: { kind: "penuh" } }))).body.error?.reason).toBe("KIND_MISMATCH");
  });
});

describe("R7-C3: katalog", () => {
  it("TAX_PROFILE_MISMATCH terdaftar (18 alasan) dan dapat diperbaiki di FMS", () => {
    expect(EXCEPTION_REASON_IDS).toHaveLength(18);
    expect(EXCEPTION_REASONS.TAX_PROFILE_MISMATCH.fixableInFms).toBe(true);
    expect(EXCEPTION_REASONS.TAX_PROFILE_MISMATCH.fix).toMatch(/Proses ulang/);
  });
});
