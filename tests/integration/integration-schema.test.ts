import { readFileSync } from "node:fs";
import { beforeEach, describe, expect, it } from "vitest";
import { prisma } from "@/server/db";
import { resetDb, seedFixtures, demiChefInput, type Fixtures } from "../helpers/db";
import { createDraft, issueInvoice } from "@/server/services/invoices";
import { createApiClient } from "@/server/services/integration-clients";

/**
 * Skema integrasi web utama → FMS (migrasi 20261220000000): kolom asal eksternal pada invoice & pembayaran, kotak masuk pengecualian (integration_events),
 * dan kolom pengaturan kredensial (akun penerima + go-live). Pagar-pagar ini dijaga DATABASE, bukan hanya layanan.
 */
let fx: Fixtures;
const day = (s: string) => new Date(`${s}T00:00:00.000Z`);

beforeEach(async () => {
  await resetDb();
  fx = await seedFixtures({ finance: true });
});

const draft = (over: Record<string, unknown> = {}) => createDraft(fx.finance, demiChefInput(fx, over));
const payRow = (invoiceId: string, over: Record<string, unknown> = {}) =>
  prisma.payment.create({
    data: { invoiceId, paymentDate: day("2026-02-01"), amount: 1_000_000n, method: "Midtrans – Transfer Bank", reference: "trx-1", cashAccountId: fx.bankAcctId, recordedById: fx.finance.userId, ...over },
  });
const newClient = async (name = "Web utama") => (await createApiClient(fx.admin, { name, scopes: ["participant-payments:write"] })).client;
const eventData = (clientId: string, over: Record<string, unknown> = {}) => ({
  clientId, externalId: "midtrans:order-1", orderId: "order-1", reason: "BOOKS_CLOSED", message: "Buku sudah ditutup", requestBody: { registration: { orderId: "order-1" } }, ...over,
});

describe("invoices: asal eksternal", () => {
  it("(sumber, ref) unik: invoice kedua dengan pasangan sama ditolak; invoice biasa (NULL) tidak pernah bentrok", async () => {
    const a = await draft();
    const b = await draft();
    await prisma.invoice.update({ where: { id: a.id }, data: { externalSource: "web-utama", externalRef: "order-1" } });
    await expect(prisma.invoice.update({ where: { id: b.id }, data: { externalSource: "web-utama", externalRef: "order-1" } })).rejects.toMatchObject({ code: "P2002" });
    await prisma.invoice.update({ where: { id: b.id }, data: { externalSource: "web-utama", externalRef: "order-2" } });
    await draft(); await draft(); // banyak invoice NULL/NULL
    expect(await prisma.invoice.count({ where: { externalSource: null } })).toBe(2);
  });

  it("CHECK pasangan: hanya satu kolom atau nilai kosong → ditolak", async () => {
    const a = await draft();
    for (const data of [{ externalSource: "web-utama" }, { externalRef: "order-1" }, { externalSource: " ", externalRef: " " }]) {
      await expect(prisma.invoice.update({ where: { id: a.id }, data })).rejects.toThrow(/invoices_external_pair/);
    }
  });

  it("trigger: setelah terisi tidak boleh diubah atau dikosongkan (draft maupun terbit); mengisi baris NULL sekali boleh", async () => {
    const a = await draft();
    await prisma.invoice.update({ where: { id: a.id }, data: { externalSource: "web-utama", externalRef: "order-1" } }); // NULL → terisi: boleh
    await expect(prisma.invoice.update({ where: { id: a.id }, data: { externalRef: "order-9" } })).rejects.toThrow(/tidak boleh diubah setelah terisi/);
    await expect(prisma.invoice.update({ where: { id: a.id }, data: { externalSource: null, externalRef: null } })).rejects.toThrow(/tidak boleh diubah setelah terisi/);
    await prisma.invoice.update({ where: { id: a.id }, data: { internalNote: "kolom lain tetap bebas pada draft" } });
    const issued = await issueInvoice(fx.finance, a.id);
    expect(await prisma.invoice.findUniqueOrThrow({ where: { id: issued.id } })).toMatchObject({ status: "ISSUED", externalSource: "web-utama", externalRef: "order-1" });
    await expect(prisma.invoice.update({ where: { id: a.id }, data: { externalRef: "order-9" } })).rejects.toThrow(/tidak boleh diubah setelah terisi/);
    await expect(prisma.invoice.update({ where: { id: a.id }, data: { externalSource: null, externalRef: null } })).rejects.toThrow(/tidak boleh diubah setelah terisi/);
  });
});

describe("payments: asal eksternal", () => {
  it("(sumber, ref) unik; pembayaran biasa (NULL) tak bentrok; externalMeta menyimpan JSON apa adanya", async () => {
    const inv = await issueInvoice(fx.finance, (await draft()).id);
    const meta = { paidAt: "2026-02-01T14:03:22+07:00", serviceFee: 4440, grossAmount: 1_004_440, kind: "dp", method: "bank_transfer", source: "midtrans", midtrans: { orderId: "o1", transactionId: "t1", transactionStatus: "settlement" } };
    const p = await payRow(inv.id, { externalSource: "web-utama", externalRef: "midtrans:o1", externalMeta: meta });
    expect((await prisma.payment.findUniqueOrThrow({ where: { id: p.id } })).externalMeta).toEqual(meta);
    await expect(payRow(inv.id, { externalSource: "web-utama", externalRef: "midtrans:o1", reference: "trx-2" })).rejects.toMatchObject({ code: "P2002" });
    await payRow(inv.id, { externalSource: "web-utama", externalRef: "midtrans:o2", reference: "trx-3" });
    await payRow(inv.id, { reference: "manual-1" }); await payRow(inv.id, { reference: "manual-2" });
    expect(await prisma.payment.count({ where: { externalSource: null } })).toBe(2);
  });

  it("CHECK pasangan pada pembayaran; baris tetap append-only (asal eksternal tidak dapat diubah)", async () => {
    const inv = await issueInvoice(fx.finance, (await draft()).id);
    await expect(payRow(inv.id, { externalSource: "web-utama" })).rejects.toThrow(/payments_external_pair/);
    await expect(payRow(inv.id, { externalRef: "midtrans:o1" })).rejects.toThrow(/payments_external_pair/);
    await expect(payRow(inv.id, { externalSource: "", externalRef: "" })).rejects.toThrow(/payments_external_pair/);
    const p = await payRow(inv.id, { externalSource: "web-utama", externalRef: "midtrans:o1" });
    await expect(prisma.payment.update({ where: { id: p.id }, data: { externalRef: "midtrans:o2" } })).rejects.toThrow(/append-only/);
    await expect(prisma.payment.update({ where: { id: p.id }, data: { externalMeta: { x: 1 } } })).rejects.toThrow(/append-only/);
  });
});

describe("integration_events (kotak masuk pengecualian)", () => {
  it("baris baru: OPEN, attempts 1, waktu terisi; unik per (kredensial, externalId); kredensial lain boleh memakai externalId yang sama", async () => {
    const c1 = await newClient("Klien Satu");
    const c2 = await newClient("Klien Dua");
    const e = await prisma.integrationEvent.create({ data: eventData(c1.id) });
    expect(e).toMatchObject({ status: "OPEN", attempts: 1, resolvedAt: null, resolution: null, invoiceId: null });
    expect(e.firstSeenAt).toBeInstanceOf(Date);
    expect(e.requestBody).toEqual({ registration: { orderId: "order-1" } });
    await expect(prisma.integrationEvent.create({ data: eventData(c1.id) })).rejects.toMatchObject({ code: "P2002" });
    await expect(prisma.integrationEvent.create({ data: eventData(c2.id) })).resolves.toBeTruthy();
    await expect(prisma.integrationEvent.create({ data: eventData(c1.id, { externalId: "midtrans:order-2" }) })).resolves.toBeTruthy();
  });

  it("CHECK: attempts >= 1; OPEN tanpa resolvedAt; RESOLVED/DISMISSED wajib resolvedAt; DISMISSED wajib pelaku & alasan >= 5 karakter", async () => {
    const c = await newClient();
    const ok = (over: Record<string, unknown>) => prisma.integrationEvent.create({ data: eventData(c.id, { externalId: `x-${Math.random()}`, ...over }) });
    await expect(ok({ attempts: 0 })).rejects.toThrow(/integration_events_attempts/);
    await expect(ok({ status: "OPEN", resolvedAt: new Date() })).rejects.toThrow(/integration_events_status_shape/);
    await expect(ok({ status: "RESOLVED" })).rejects.toThrow(/integration_events_status_shape/);
    await expect(ok({ status: "DISMISSED", resolvedAt: new Date(), resolvedById: fx.finance.userId, resolutionNote: "abc" })).rejects.toThrow(/integration_events_dismiss_reason/);
    await expect(ok({ status: "DISMISSED", resolvedAt: new Date(), resolutionNote: "alasan cukup panjang" })).rejects.toThrow(/integration_events_dismiss_reason/);
    await expect(ok({ status: "RESOLVED", resolvedAt: new Date(), resolution: "PROCESSED" })).resolves.toBeTruthy();
    await expect(ok({ status: "DISMISSED", resolvedAt: new Date(), resolvedById: fx.finance.userId, resolution: "DISMISSED", resolutionNote: "Pesanan ganda, dibereskan manual" })).resolves.toBeTruthy();
  });

  it("kunci asing RESTRICT: kredensial, invoice, dan pengguna penutup tidak dapat dihapus selama dirujuk", async () => {
    const c = await newClient();
    const inv = await issueInvoice(fx.finance, (await draft()).id);
    await prisma.integrationEvent.create({ data: eventData(c.id, { invoiceId: inv.id, status: "RESOLVED", resolvedAt: new Date(), resolvedById: fx.finance.userId, resolution: "PROCESSED" }) });
    await expect(prisma.integrationEvent.create({ data: eventData(c.id, { externalId: "y", invoiceId: "00000000-0000-4000-8000-00000000dead" }) })).rejects.toThrow();
    await expect(prisma.user.delete({ where: { id: fx.finance.userId } })).rejects.toThrow();
    await expect(prisma.$executeRaw`DELETE FROM invoices WHERE id = ${inv.id}::uuid`).rejects.toThrow();
  });

  it("indeks daftar kerja (status, createdAt) dan pencarian orderId ada", async () => {
    const idx = await prisma.$queryRaw<{ indexname: string; indexdef: string }[]>`SELECT indexname, indexdef FROM pg_indexes WHERE tablename = 'integration_events'`;
    const defs = idx.map((i) => i.indexdef);
    expect(defs.some((d) => /\(status, "createdAt"\)/.test(d))).toBe(true);
    expect(defs.some((d) => /\("orderId"\)/.test(d))).toBe(true);
    expect(defs.some((d) => /UNIQUE.*\("clientId", "externalId"\)/.test(d))).toBe(true);
  });
});

describe("api_clients: pengaturan penerimaan pembayaran", () => {
  it("receivingCashAccountId (FK RESTRICT) dan goLiveDate (DATE) tersimpan; akun yang dirujuk kredensial tidak dapat dihapus", async () => {
    const c = await newClient();
    expect(await prisma.apiClient.findUniqueOrThrow({ where: { id: c.id } })).toMatchObject({ receivingCashAccountId: null, goLiveDate: null });
    const acct = await prisma.cashAccount.create({ data: { name: "Midtrans (dalam penyelesaian)", kind: "BANK", coaAccountId: fx.coa["1-1200"]!, openingDate: day("2026-01-01") } });
    await prisma.apiClient.update({ where: { id: c.id }, data: { receivingCashAccountId: acct.id, goLiveDate: day("2026-12-01") } });
    const row = await prisma.apiClient.findUniqueOrThrow({ where: { id: c.id } });
    expect(row.receivingCashAccountId).toBe(acct.id);
    expect(row.goLiveDate?.toISOString().slice(0, 10)).toBe("2026-12-01");
    await expect(prisma.cashAccount.delete({ where: { id: acct.id } })).rejects.toThrow();
    await expect(prisma.apiClient.update({ where: { id: c.id }, data: { receivingCashAccountId: "00000000-0000-4000-8000-00000000dead" } })).rejects.toThrow();
  });
});

describe("pembersihan tes & katalog", () => {
  it("integration_events disebut eksplisit pada daftar TRUNCATE tes unit/integrasi dan E2E; resetDb mengosongkannya", async () => {
    expect(readFileSync("tests/helpers/db.ts", "utf8")).toContain('"integration_events"');
    expect(readFileSync("tests/e2e/global-setup.ts", "utf8")).toMatch(/TRUNCATE TABLE[^`]*\bintegration_events\b/);
    await prisma.integrationEvent.create({ data: eventData((await newClient()).id) });
    await resetDb();
    expect(await prisma.integrationEvent.count()).toBe(0);
  });

  it("indeks pelanggan manual bersifat unik PARSIAL (WHERE externalSource IS NULL) dan indeks lama sudah tidak ada", async () => {
    const idx = await prisma.$queryRaw<{ indexname: string; indexdef: string }[]>`SELECT indexname, indexdef FROM pg_indexes WHERE tablename = 'customers'`;
    const manual = idx.find((i) => i.indexname === "customers_identity_manual_key");
    expect(manual?.indexdef).toMatch(/UNIQUE INDEX.*\("normalizedName", "cityKey"\) WHERE \("externalSource" IS NULL\)/);
    expect(idx.some((i) => i.indexname === "customers_normalizedName_cityKey_key")).toBe(false);
  });
});
