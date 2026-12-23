import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { prisma } from "@/server/db";
import { resetDb, seedFixtures, demiChefInput, type Fixtures } from "../helpers/db";
import type { MachineCreds } from "../helpers/machine";
import { D, GO_LIVE, OPENING, extIdOf, makeCallers, payloadAhead as payload } from "../helpers/participant-payload";
import { createApiClient } from "@/server/services/integration-clients";
import { markClearing } from "../helpers/clearing";
import { cancelInvoice, createDraft, issueInvoice } from "@/server/services/invoices";
import { cancelCreditNote, createCreditNote, issueCreditNote } from "@/server/services/credit-notes";
import { setAccrualStart } from "../helpers/accrual-era";
import { randomUUID } from "node:crypto";
import { reprocessIntegrationException } from "@/server/services/integration-exceptions";
import { getPkpStatus, getSalesReport, isPkpForIntegration, pkpSwitchAt, recordPkpStatusChange } from "@/server/services/pkp-status";
import type { AppError } from "@/server/errors";

/**
 * LMS-F7 (keputusan CEO #129; kontrak LMS→FMS v2 F-7):
 *  (a) saklar status PKP manual — hanya Administrator, tanggal berlaku, alasan ≥ 5, append-only (trigger), diaudit, tidak pernah otomatis;
 *  (b) indikator omzet hanya informasi (hitung tangan di tests/unit/pkp.test.ts);
 *  (c) selama saklar PKP berlaku pada tanggal invoice, pesanan web (dan LMS, tests/integration/lms-sales*.test.ts) → 422 TAX_PROFILE_MISMATCH ke kotak Pengecualian;
 *  laporan Penjualan bulanan (dasar pajak) dihitung tangan dari invoice nyata.
 */
let fx: Fixtures;
let creds: MachineCreds & { id: string };
const { post } = makeCallers(() => creds);
const err = async (p: Promise<unknown>) => (await p.then(() => null, (e: unknown) => e)) as AppError;
const change = (over: Record<string, unknown> = {}) => ({ isPkp: true, effectiveDate: D(1), reason: "Pengukuhan PKP KPP Pratama Sleman", ...over });

beforeEach(async () => {
  await resetDb();
  fx = await seedFixtures({ finance: true, openingDate: OPENING });
  const coa = await prisma.coaAccount.create({ data: { code: "1-1210", name: "Midtrans (dalam penyelesaian)", type: "ASET", manualEntry: false } });
  const acct = (await prisma.cashAccount.create({
    data: { name: "Midtrans (dalam penyelesaian)", kind: "BANK", coaAccountId: coa.id, openingBalance: 0n, openingDate: new Date(`${OPENING}T00:00:00.000Z`) },
  })).id;
  await markClearing(fx.admin, acct);
  const { client, secret } = await createApiClient(fx.admin, {
    name: "Web utama — pembayaran peserta", scopes: ["participant-payments:write", "participant-payments:read"], receivingCashAccountId: acct, goLiveDate: GO_LIVE,
  });
  creds = { keyId: client.keyId, secret, id: client.id };
});
afterEach(() => { vi.restoreAllMocks(); });

describe("LMS-F7 (a): saklar status PKP manual", () => {
  it("Administrator mencatat; tersimpan seq 1 dengan audit; Finance Manager dan Staf ditolak 403 tanpa baris", async () => {
    for (const actor of [fx.finance, fx.staff]) expect(await err(recordPkpStatusChange(actor, change())), actor.role).toMatchObject({ status: 403 });
    expect(await prisma.pkpStatusChange.count()).toBe(0);
    const r = await recordPkpStatusChange(fx.admin, change());
    expect(r.history).toHaveLength(1);
    expect(r.history[0]).toMatchObject({ seq: 1, isPkp: true, effectiveDate: D(1), reason: "Pengukuhan PKP KPP Pratama Sleman", createdByName: "Admin Uji" });
    const audit = await prisma.auditLog.findMany({ where: { action: "tax.pkp_status" } });
    expect(audit).toHaveLength(1);
    expect(audit[0]!.after).toMatchObject({ seq: 1, isPkp: true, effectiveDate: D(1) });
    expect(audit[0]!.reason).toBe("Pengukuhan PKP KPP Pratama Sleman");
  });

  it("alasan < 5 karakter dan tanggal tidak sah ditolak 422 per kolom; status yang sudah berlaku pada tanggal itu ditolak 409 PKP_STATUS_UNCHANGED", async () => {
    expect(await err(recordPkpStatusChange(fx.admin, change({ reason: "abc " })))).toMatchObject({ status: 422, fieldErrors: { reason: expect.any(String) } });
    expect(await err(recordPkpStatusChange(fx.admin, change({ effectiveDate: "2027-02-30" })))).toMatchObject({ status: 422, fieldErrors: { effectiveDate: expect.any(String) } });
    // [LMS-R7, T15-11a] Catatan pertama "bukan PKP" diterima sebagai garis dasar; "bukan PKP" kedua (tanpa perubahan) ditolak.
    expect((await recordPkpStatusChange(fx.admin, change({ isPkp: false, effectiveDate: D(30), reason: "Garis dasar: lembaga non-PKP (#110)" }))).history).toHaveLength(1);
    expect(await err(recordPkpStatusChange(fx.admin, change({ isPkp: false })))).toMatchObject({ status: 409, extra: { reason: "PKP_STATUS_UNCHANGED" } });
    await recordPkpStatusChange(fx.admin, change({ effectiveDate: D(10) }));
    expect(await err(recordPkpStatusChange(fx.admin, change({ effectiveDate: D(5) })))).toMatchObject({ status: 409, extra: { reason: "PKP_STATUS_UNCHANGED" } });
    // Sebelum D(10) statusnya masih bukan PKP → mencatat PKP berlaku D(20) sah (perubahan nyata pada tanggal itu).
    await recordPkpStatusChange(fx.admin, change({ effectiveDate: D(20) }));
    expect(await prisma.pkpStatusChange.count()).toBe(3);
  });

  it("status pada tanggal: tanggal berlaku ≤ D terbesar, seq terbesar bila sama; upcoming dan mismatch terhadap profil pajak", async () => {
    await recordPkpStatusChange(fx.admin, change({ effectiveDate: D(10) }));
    await recordPkpStatusChange(fx.admin, change({ isPkp: false, effectiveDate: D(10), reason: "Koreksi: salah catat" }));
    await recordPkpStatusChange(fx.admin, change({ effectiveDate: D(-5), reason: "Akan dikukuhkan" }));
    expect(await pkpSwitchAt(prisma, D(11))).toBeNull();
    expect(await pkpSwitchAt(prisma, D(10))).toBe(false);
    expect(await pkpSwitchAt(prisma, D(0))).toBe(false);
    expect(await pkpSwitchAt(prisma, D(-5))).toBe(true);
    const s = await getPkpStatus(fx.finance);
    expect(s.current).toMatchObject({ seq: 2, isPkp: false });
    expect(s.upcoming.map((u) => u.seq)).toEqual([3]);
    expect(s.history.map((h) => h.seq)).toEqual([3, 2, 1]);
    expect(s.mismatch).toBe(false);
    await prisma.companySettings.update({ where: { id: 1 }, data: { isPkp: true } });
    expect((await getPkpStatus(fx.staff)).mismatch).toBe(true);
    // [PKP-2, #137] Saklar TIDAK mengubah profil pajak lama, dan profil lama TIDAK lagi dibaca begitu riwayat saklar berisi (sebelum garis dasar = bukan PKP).
    expect(await prisma.$transaction((tx) => isPkpForIntegration(tx, D(20)))).toEqual({ pkp: false, source: "before-baseline" });
    expect(await prisma.$transaction((tx) => isPkpForIntegration(tx, D(-5)))).toEqual({ pkp: true, source: "switch" });
  });

  it("SQL langsung: UPDATE/DELETE ditolak (append-only); seq berlompat, pelaku Finance Manager, dan pengguna sistem ditolak trigger; alasan pendek ditolak CHECK", async () => {
    await recordPkpStatusChange(fx.admin, change());
    await expect(prisma.$executeRaw`UPDATE pkp_status_changes SET "isPkp" = false`).rejects.toThrow(/append-only/);
    await expect(prisma.$executeRaw`DELETE FROM pkp_status_changes`).rejects.toThrow(/append-only/);
    const ins = (seq: number, userId: string, reason = "Alasan cukup panjang") =>
      prisma.$executeRaw`INSERT INTO pkp_status_changes ("seq", "isPkp", "effectiveDate", "reason", "createdById") VALUES (${seq}, false, ${new Date(`${D(0)}T00:00:00Z`)}::date, ${reason}, ${userId}::uuid)`;
    await expect(ins(3, fx.admin.userId)).rejects.toThrow(/seq berikutnya = 2/);
    await expect(ins(2, fx.finance.userId)).rejects.toThrow(/hanya dapat diubah Administrator/);
    const sys = await prisma.apiClient.findUniqueOrThrow({ where: { id: creds.id } });
    await expect(ins(2, sys.systemUserId!)).rejects.toThrow(/hanya dapat diubah Administrator/);
    await expect(ins(2, fx.admin.userId, "abc")).rejects.toThrow(/reason_min5/);
    expect(await prisma.pkpStatusChange.count()).toBe(1);
    expect(await ins(2, fx.admin.userId)).toBe(1);
  });
});

describe("LMS-F7 (c): saklar PKP menahan pesanan web bertanggal sejak tanggal berlaku", () => {
  it("bayar D(2) sebelum berlaku → 201; bayar D(1) = tanggal berlaku → 422 TAX_PROFILE_MISMATCH (pesan saklar) ke kotak Pengecualian; koreksi saklar → Proses ulang berhasil", async () => {
    await recordPkpStatusChange(fx.admin, change({ effectiveDate: D(1) }));
    const before = payload();
    expect((await post(before)).status).toBe(201);

    const p = payload({ payment: { paidAt: `${D(1)}T09:00:00+07:00` } });
    const invoicesBefore = await prisma.invoice.count();
    const r = await post(p);
    expect(r.status).toBe(422);
    expect(r.body).toMatchObject({ error: { reason: "TAX_PROFILE_MISMATCH", message: expect.stringMatching(/Saklar status PKP/) } });
    expect(await prisma.invoice.count()).toBe(invoicesBefore);
    const ev = await prisma.integrationEvent.findFirstOrThrow({ where: { externalId: extIdOf(p) } });
    expect(ev).toMatchObject({ status: "OPEN", reason: "TAX_PROFILE_MISMATCH" });

    // Proses ulang selagi saklar masih PKP → ditolak lagi; koreksi (bukan PKP berlaku D(1)) → berhasil.
    expect(await err(reprocessIntegrationException(fx.finance, ev.id, {}))).toMatchObject({ extra: { reason: "TAX_PROFILE_MISMATCH" } });
    await recordPkpStatusChange(fx.admin, change({ isPkp: false, effectiveDate: D(1), reason: "Koreksi: pengukuhan belum terbit" }));
    const ok = await reprocessIntegrationException(fx.finance, ev.id, {});
    expect(ok.exception.status).toBe("RESOLVED");
  });

  it("saklar PKP berlaku di masa depan tidak menahan pesanan hari ini", async () => {
    await recordPkpStatusChange(fx.admin, change({ effectiveDate: D(-3) }));
    expect((await post(payload({ payment: { paidAt: `${D(1)}T09:00:00+07:00` } }))).status).toBe(201);
  });
});

describe("LMS-R6 (#137 sementara): spanduk ketidaksesuaian memeriksa perubahan saklar bertanggal ke depan", () => {
  it("PKP berlaku D(-10) (profil bukan PKP) → upcomingMismatch tanggal itu; profil diselaraskan → hilang; perubahan ke depan yang SAMA dengan profil tidak memicu", async () => {
    expect((await getPkpStatus(fx.finance)).upcomingMismatch).toBeNull();
    await recordPkpStatusChange(fx.admin, change({ effectiveDate: D(-10), reason: "Pengukuhan PKP akan berlaku" }));
    const s = await getPkpStatus(fx.finance);
    expect(s.mismatch).toBe(false);
    expect(s.upcomingMismatch).toEqual({ effectiveDate: D(-10), isPkp: true, seq: 1 });
    await prisma.companySettings.update({ where: { id: 1 }, data: { isPkp: true } });
    const t = await getPkpStatus(fx.finance);
    expect(t.upcomingMismatch).toBeNull();
    expect(t.mismatch).toBe(false); // hari ini saklar belum berlaku (null) → tidak dibandingkan
  });

  it("dua perubahan ke depan: yang pertama sama dengan profil, yang kedua berbeda → yang kedua dilaporkan", async () => {
    await recordPkpStatusChange(fx.admin, change({ effectiveDate: D(-5), reason: "Rencana PKP" }));
    await recordPkpStatusChange(fx.admin, change({ isPkp: false, effectiveDate: D(-5), reason: "Rencana dibatalkan" }));
    await recordPkpStatusChange(fx.admin, change({ effectiveDate: D(-20), reason: "Pengukuhan baru" }));
    expect((await getPkpStatus(fx.finance)).upcomingMismatch).toEqual({ effectiveDate: D(-20), isPkp: true, seq: 3 });
  });
});

describe("LMS-R7 (T15-11): saklar PKP & laporan — butir kecil", () => {
  it("perubahan PKP dicatat MUNDUR: jumlah invoice integrasi tanpa PPN yang sudah terbit sejak tanggal berlaku ditampilkan (tidak diubah)", async () => {
    expect((await post(payload())).status).toBe(201); // invoice web D(2), tanpa PPN
    await recordPkpStatusChange(fx.admin, change({ effectiveDate: D(3), reason: "Pengukuhan PKP diterima terlambat" }));
    const s = await getPkpStatus(fx.finance);
    expect(s.integrationInvoicesWithoutVatSincePkp).toBe(1);
    expect(await prisma.invoice.count({ where: { externalSource: "web-utama", status: "ISSUED" } })).toBe(1); // tidak diubah
    await recordPkpStatusChange(fx.admin, change({ isPkp: false, effectiveDate: D(3), reason: "Koreksi" }));
    expect((await getPkpStatus(fx.finance)).integrationInvoicesWithoutVatSincePkp).toBeNull();
  });

  it("?year= kosong = tahun berjalan (bukan 422)", async () => {
    expect((await getSalesReport(fx.finance, { year: "" })).year).toBe(Number(D(0).slice(0, 4)));
  });
});

describe("LMS-R4: balapan saklar PKP vs pesanan masuk (audit PR #15 T15-4)", () => {
  it("perubahan PKP berlaku D(1) sedang dicatat (transaksi belum commit) saat pesanan web bertanggal D(1) masuk → pesanan MENUNGGU lalu ditolak TAX_PROFILE_MISMATCH, bukan invoice tanpa PPN", async () => {
    const holding = prisma.$transaction(async (tx) => {
      await tx.pkpStatusChange.create({ data: { seq: 1, isPkp: true, effectiveDate: new Date(`${D(1)}T00:00:00Z`), reason: "Pengukuhan PKP (uji balapan)", createdById: fx.admin.userId } });
      await new Promise((r) => setTimeout(r, 1_500));
    }, { timeout: 15_000 });
    await new Promise((r) => setTimeout(r, 300));
    const p = payload({ payment: { paidAt: `${D(1)}T09:00:00+07:00` } });
    const r = await post(p);
    await holding;
    expect(r.status, JSON.stringify(r.body)).toBe(422);
    expect(r.body.error?.reason).toBe("TAX_PROFILE_MISMATCH");
    expect(await prisma.invoice.count({ where: { externalSource: "web-utama" } })).toBe(0);
  });
});

describe("LMS-F7: laporan Penjualan bulanan (hitung tangan)", () => {
  it("[LMS-R5, T15-5] per tanggal kejadian: Jan 2026 bruto 20.000.000 (14 jt + DPP 1 jt + 5 jt yang KEMUDIAN dibatalkan); pembatalan dikurangkan pada bulan tanggal batalnya, bukan mundur ke Januari", async () => {
    const base = demiChefInput(fx);
    const a = await createDraft(fx.finance, base);
    await issueInvoice(fx.finance, a.id);
    const b = await createDraft(fx.finance, { ...base, lines: [{ ...base.lines[0], quantity: 1, unitPrice: 1_000_000, taxConfigId: fx.ppnId }] });
    await issueInvoice(fx.finance, b.id);
    const c = await createDraft(fx.finance, { ...base, lines: [{ ...base.lines[0], quantity: 1, unitPrice: 5_000_000 }] });
    await issueInvoice(fx.finance, c.id);
    expect((await getSalesReport(fx.staff, { year: 2026 })).rows[0]).toMatchObject({ gross: 20_000_000, cancellations: 0, net: 20_000_000, invoices: 3 });
    await cancelInvoice(fx.finance, c.id, { reason: "Peserta batal ikut" });
    expect(Number((await prisma.invoice.findUniqueOrThrow({ where: { id: b.id } })).totalAmount)).toBe(1_110_000);

    const r = await getSalesReport(fx.staff, { year: 2026 });
    // Januari TIDAK berubah sesudah pembatalan (hitung tangan 7 × 2.000.000 + 1.000.000 + 5.000.000).
    expect(r.rows[0]).toMatchObject({ month: "2026-01", bySource: { manual: 20_000_000, web: 0, lms: 0 }, invoices: 3, gross: 20_000_000, cancellations: 0, net: 20_000_000 });
    const cancelMonth = D(0).slice(0, 7);
    const y = Number(cancelMonth.slice(0, 4));
    const rc = y === 2026 ? r : await getSalesReport(fx.staff, { year: y });
    expect(rc.rows.find((m) => m.month === cancelMonth)!.cancellations).toBe(5_000_000);
    expect(r.total.net).toBe(r.rows.reduce((s, m) => s + m.net, 0));
    expect(r.indicator).toMatchObject({ amount: r.total.net, level: "normal" });
  });

  it("[LMS-R5] nota kredit dikurangkan pada tanggal nota kredit; pembatalannya menambah kembali pada tanggal batal", async () => {
    await setAccrualStart(D(45));
    expect((await post(payload())).status).toBe(201);
    const inv = await prisma.invoice.findFirstOrThrow({ where: { externalSource: "web-utama" } });
    const cn = await createCreditNote(fx.finance, { invoiceId: inv.id, creditNoteDate: D(1), amount: 250_000, reason: "Penyesuaian harga uji laporan", requestKey: randomUUID() });
    await issueCreditNote(fx.finance, cn.id);
    const y1 = Number(D(1).slice(0, 4));
    const before = await getSalesReport(fx.finance, { year: y1 });
    expect(before.rows.find((m) => m.month === D(1).slice(0, 7))!.creditNotes).toBe(250_000);
    await cancelCreditNote(fx.finance, cn.id, { reason: "Nota kredit keliru" });
    const after = await getSalesReport(fx.finance, { year: y1 });
    const cnMonth = D(1).slice(0, 7), cancelMonth = D(0).slice(0, 7);
    if (cnMonth === cancelMonth) expect(after.rows.find((m) => m.month === cnMonth)!.creditNotes).toBe(0);
    else {
      expect(after.rows.find((m) => m.month === cnMonth)!.creditNotes).toBe(250_000); // bulan nota kredit tidak berubah mundur
      const ac = Number(cancelMonth.slice(0, 4)) === y1 ? after : await getSalesReport(fx.finance, { year: Number(cancelMonth.slice(0, 4)) });
      expect(ac.rows.find((m) => m.month === cancelMonth)!.creditNotes).toBe(-250_000);
    }
  });

  it("penjualan web masuk kolom Web utama pada bulan tanggal dibayar (total invoice 3.250.000, bukan DP yang dibayar)", async () => {
    expect((await post(payload())).status).toBe(201);
    const y = Number(D(2).slice(0, 4));
    const r = await getSalesReport(fx.finance, { year: y });
    const m = r.rows.find((x) => x.month === D(2).slice(0, 7))!;
    expect(m.bySource).toEqual({ manual: 0, web: 3_250_000, lms: 0 });
    expect(m.invoices).toBe(1);
  });

  it("tahun di masa depan: semua nol tanpa galat; tahun tidak sah ditolak 422", async () => {
    const r = await getSalesReport(fx.finance, { year: 2199 });
    expect(r.total.net).toBe(0);
    expect(r.rows).toHaveLength(12);
    expect(await err(getSalesReport(fx.finance, { year: 1999 }))).toMatchObject({ status: 422 });
  });
});
