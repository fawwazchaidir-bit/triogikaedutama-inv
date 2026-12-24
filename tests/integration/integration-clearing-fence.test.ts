import { randomUUID } from "node:crypto";
import type { Prisma } from "@prisma/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { prisma } from "@/server/db";
import { resetDb, seedFixtures, demiChefInput, legacyPayment, type Fixtures } from "../helpers/db";
import { createFreshAccount } from "../helpers/clearing";
import { D, GO_LIVE, OPENING, makeCallers, orderOf, payloadAhead, type Json } from "../helpers/participant-payload";
import type { MachineCreds } from "../helpers/machine";
import { designateClearingAccount, revokeClearingAccount } from "@/server/services/integration-clearing-accounts";
import { createApiClient } from "@/server/services/integration-clients";
import { createDraft, issueInvoice, submitInvoice } from "@/server/services/invoices";
import { recordPayment, refundPayment, reversePayment } from "@/server/services/payments";
import { createEntry, createTransfer, reverseEntry, reverseTransfer } from "@/server/services/cash-entries";
import { updateCashAccount } from "@/server/services/cash-accounts";
import { recordTaxPayment } from "@/server/services/finance-tax";
import { createVendor, createVendorBill, payVendorBill } from "@/server/services/vendor-bills";
import { correctEntryForLine, createEntryForLine, createStatement, getStatementWorkspace } from "@/server/services/bank-reconciliation";
import { allocatePayment, previewPaymentAllocation } from "@/server/services/payment-checks";
import type { Actor } from "@/server/actor";
import { AppError } from "@/server/errors";
import { ROLE_PERMISSIONS, type Permission } from "@/lib/permissions";

/**
 * R7-G3 (keputusan CEO #145, usulan W-9 OPSI B): PAGAR AKUN PENAMPUNG. Uang pelanggan web masuk ke akun penampung lewat mesin integrasi dan keluar lewat TRANSFER ke rekening
 * bank; entri kas manual dan pembayaran manual lain di akun itu MENCAMPUR saldo Midtrans (#108). Pada akun penampung:
 *   (a) entri kas manual HANYA berkategori 4-2100 (uang MASUK) atau 6-1800 (uang KELUAR) — selisih pencairan (#109);
 *   (b) pembayaran invoice manual HANYA pada invoice asal website (`invoices.externalSource` terisi) — pelunasan yang belum otomatis (#143); DP saat terbit mengikuti aturan yang sama;
 *   (c) saldo awal dan tanggal saldo awal tidak dapat diubah (nilai yang SAMA tidak dihitung perubahan; nama/catatan/default/aktif tetap bebas).
 * Transfer (keluar, masuk, pembalikan), pembayaran dari mesin integrasi, dan pembalikan pembayaran/entri TIDAK dipagari.
 * R7-H1 (keputusan CEO #155, melengkapi #145): refund (`refundPayment`) yang dibayar KELUAR dari akun penampung HANYA untuk invoice asal website; refund invoice lokal ditolak (alasan baku yang sama,
 * jalur "REFUND", galat kolom `cashAccountId`, pesan mengarah ke akun asal pembayaran). Refund khusus PPh (uang 0) tidak mengeluarkan uang dan tidak dipagari. Yang diperiksa adalah akun yang MEMBAYAR, bukan akun asal.
 *
 * Galat: 422 VALIDATION dengan galat KOLOM dan `extra.reason` stabil (CLEARING_ACCOUNT_ENTRY_CATEGORY / CLEARING_ACCOUNT_PAYMENT_NOT_WEB / CLEARING_ACCOUNT_OPENING_LOCKED); pesan
 * dan teks kolom MANDIRI (formulir menyembunyikan Notice atas bila ada galat kolom). Tanpa baris baru, tanpa audit, tanpa efek samping. Penanda dibaca SESUDAH kunci bersama akun
 * (`FOR SHARE`; `FOR UPDATE` pada ubah akun) dalam transaksi yang sama (READ COMMITTED) — balapan dengan penetapan dipaksa SECARA DETERMINISTIK (tahan kunci tabel audit_logs, tunggu
 * `pg_stat_activity`), kedua urutan kedatangan; galat 40001/40P01 muncul sebagai "RAW: …" dan menggagalkan assertion.
 *
 * Izin: peta SUNGGUHAN (`ROLE_PERMISSIONS`) — peran yang tidak berhak tetap 403 (izin diperiksa lebih dulu), bukan 422; tidak ada harapan peran yang ditulis tangan.
 */
let fx: Fixtures;
let clearing: string;
let creds: MachineCreds | null = null;
const NAME = "Midtrans (dalam penyelesaian)";
const R_ENTRY = "CLEARING_ACCOUNT_ENTRY_CATEGORY";
const R_PAY = "CLEARING_ACCOUNT_PAYMENT_NOT_WEB";
const R_OPEN = "CLEARING_ACCOUNT_OPENING_LOCKED";
const HAS_ACTIVITY = "CLEARING_ACCOUNT_HAS_ACTIVITY";
const { post } = makeCallers(() => creds!);
const err = async (p: Promise<unknown>) => (await p.then(() => null, (e: unknown) => e)) as AppError | null;
/** Ringkas hasil sebuah operasi: "ok", alasan baku/kode galat aplikasi, atau "RAW: …" untuk galat basis data mentah (deadlock 40P01, serialisasi 40001, dst). */
const outcome = (p: Promise<unknown>): Promise<string> => p.then(
  () => "ok",
  (e: unknown) => (e instanceof AppError ? ((e.extra as { reason?: string } | undefined)?.reason ?? e.code) : `RAW: ${(e as Error).message}`),
);
const c = (code: string) => fx.coa[code]!;
const designate = (id: string) => designateClearingAccount(fx.admin, { cashAccountId: id });
const fresh = (name: string) => createFreshAccount(name, { openingDate: OPENING });
/** Jalankan operasi yang HARUS berhasil; bila ditolak, gagalkan lewat assertion (bukan galat mentah) agar pagar yang terlalu lebar terbaca jelas. */
async function mustSucceed<T>(p: Promise<T>, what: string): Promise<T> {
  let value: T | undefined;
  const e = await p.then((v) => { value = v; return null; }, (x: unknown) => x);
  expect(e, `${what} seharusnya BERHASIL (pagar tidak boleh melebar)`).toBeNull();
  return value as T;
}
/** Sidik efek samping: semua tabel yang dapat ditulis aksi uji. Penolakan HARUS meninggalkan sidik yang sama persis. */
const effects = async () => JSON.stringify([
  await prisma.cashEntry.count(), await prisma.payment.count(), await prisma.cashTransfer.count(), await prisma.auditLog.count(), await prisma.invoice.count(),
  (await prisma.cashAccount.findMany({ orderBy: { name: "asc" }, select: { name: true, isActive: true, isDefault: true, openingBalance: true, openingDate: true, notes: true } })).map((a) => [a.name, a.isActive, a.isDefault, String(a.openingBalance), a.openingDate.toISOString(), a.notes]),
]);

/** Pagar harus menolak: 422 VALIDATION, alasan baku, galat kolom TEPAT pada kolom yang diharapkan (mandiri: menyebut #145), dan tanpa efek samping. */
async function expectFence(run: () => Promise<unknown>, reason: string, fields: string[]): Promise<AppError> {
  const before = await effects();
  const e = await err(run());
  expect(e, "pagar akun penampung harus MENOLAK").not.toBeNull();
  expect(e).toMatchObject({ code: "VALIDATION", status: 422, extra: { reason } });
  expect(Object.keys(e!.fieldErrors ?? {}).sort(), "galat kolom").toEqual([...fields].sort());
  for (const f of fields) {
    expect(e!.fieldErrors![f], `teks kolom ${f} harus mandiri`).toContain("#145");
    expect(e!.fieldErrors![f]!.length, `teks kolom ${f}`).toBeGreaterThan(40);
  }
  expect(e!.message).toContain(`"${NAME}"`);
  expect(e!.message).toContain("keputusan CEO #145");
  expect((e!.extra as { account?: unknown }).account, "akun penampung disebut dalam extra").toEqual({ id: expect.any(String), name: NAME });
  expect(await effects(), "penolakan tidak boleh meninggalkan baris/audit/perubahan apa pun").toBe(before);
  return e!;
}

beforeEach(async () => {
  creds = null;
  await resetDb();
  fx = await seedFixtures({ finance: true, openingDate: OPENING });
  clearing = await fresh(NAME);
  await designate(clearing);
});
afterEach(async () => {
  for (const h of holders.splice(0)) await h.release().catch(() => undefined);
  await Promise.allSettled(pending.splice(0));
  vi.restoreAllMocks();
});

// ───────────────────────────── pembuat data ─────────────────────────────
/** Entri kas pada `account` (bawaan: akun penampung); bawaan = uang MASUK 4-2100 Rp50.000. */
const entry = (actor: Actor, over: Record<string, unknown> = {}, account = clearing) =>
  createEntry(actor, { entryDate: D(5), cashAccountId: account, counterAccountId: c("4-2100"), direction: "IN", amount: 50_000, description: "Uji pagar akun penampung", ...over });
/** Invoice LOKAL (dibuat di sistem ini, tanpa externalSource) yang sudah terbit. */
async function localInvoice(over: Record<string, unknown> = {}): Promise<string> {
  const d = await createDraft(fx.finance, demiChefInput(fx, { invoiceDate: D(10), paymentTermDays: 30, ...over }));
  return (await issueInvoice(fx.finance, d.id)).id;
}
const payOn = (invoiceId: string, account: string, amount = 1_000_000, over: Record<string, unknown> = {}, actor = fx.finance) =>
  recordPayment(actor, { invoiceId, cashAccountId: account, method: "Transfer", amount, paymentDate: D(5), reference: `TRF-${randomUUID().slice(0, 6)}`, confirmOpeningDate: true, requestKey: randomUUID(), ...over });
/** Kredensial mesin yang menerima ke akun penampung (dibuat sekali per tes). */
async function prepareCreds(): Promise<void> {
  const { client, secret } = await createApiClient(fx.admin, {
    name: "Web utama — pembayaran peserta", scopes: ["participant-payments:write", "participant-payments:read"], receivingCashAccountId: clearing, goLiveDate: GO_LIVE,
  });
  creds = { keyId: client.keyId, secret };
}
/** Pesanan web lewat MESIN: DP Rp1.000.000 dari total Rp3.250.000 → invoice asal website (externalSource terisi) + pembayaran pada akun penampung. */
async function webOrder(over: Json = {}): Promise<{ invoiceId: string; paymentId: string }> {
  if (!creds) await prepareCreds();
  const p = payloadAhead(over);
  const r = await post(p);
  expect(r.status, JSON.stringify(r.body)).toBe(201);
  const inv = await prisma.invoice.findUniqueOrThrow({ where: { externalSource_externalRef: { externalSource: "web-utama", externalRef: orderOf(p) } } });
  const pay = await prisma.payment.findFirstOrThrow({ where: { invoiceId: inv.id, entryType: "PAYMENT" } });
  return { invoiceId: inv.id, paymentId: pay.id };
}
const dpDraft = (account: string, actor: Actor = fx.finance) =>
  createDraft(actor, demiChefInput(fx, { invoiceDate: D(10), paymentTermDays: 30, downPayment: 1_000_000, dpCashAccountId: account, dpReceivedDate: D(10) }));
const acctRow = (id: string) => prisma.cashAccount.findUniqueOrThrow({ where: { id } });
const rolesOf = (): Actor[] => [fx.admin, fx.finance, fx.staff];
const has = (a: Actor, p: Permission) => ROLE_PERMISSIONS[a.role].has(p);

// ───────────────────────────── alat balapan (pola integration-clearing-reverse-coa.test.ts) ─────────────────────────────
const holders: { release: () => Promise<void> }[] = [];
const pending: Promise<unknown>[] = [];
/** Daftarkan operasi yang sengaja menunggu agar `afterEach` dapat menunggu selesainya (juga bila assertion gagal di tengah jalan). */
const track = <T>(p: Promise<T>): Promise<T> => { pending.push(p.catch(() => undefined)); return p; };
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
/** Buka transaksi eksternal yang menjalankan `setup` lalu MENAHAN kuncinya sampai `release()` (commit). */
async function hold(setup: (tx: Prisma.TransactionClient) => Promise<unknown>): Promise<{ release: () => Promise<void> }> {
  let open!: () => void;
  const gate = new Promise<void>((r) => { open = r; });
  let ready!: () => void;
  const isReady = new Promise<void>((r) => { ready = r; });
  const done = prisma.$transaction(async (tx) => { await setup(tx); ready(); await gate; }, { timeout: 60_000, maxWait: 30_000 });
  void done.catch(() => undefined);
  await Promise.race([isReady, done]);
  const h = { release: async () => { open(); await done; } };
  holders.push(h);
  return h;
}
/** Titik jeda: INSERT audit (langkah terakhir sebelum commit semua penulis di sini) tertahan kunci tabel audit_logs. */
const holdAudit = () => hold((tx) => tx.$executeRaw`LOCK TABLE audit_logs IN ACCESS EXCLUSIVE MODE`);
/** Tunggu sampai ≥ n kueri BENAR-BENAR menunggu kunci (bukan menebak dengan tidur). `false` bila tidak pernah tercapai. */
async function waitBlocked(n: number): Promise<boolean> {
  for (let i = 0; i < 200; i++) {
    const r = await prisma.$queryRaw<{ n: bigint }[]>`SELECT count(*)::bigint AS n FROM pg_stat_activity WHERE datname = current_database() AND wait_event_type = 'Lock' AND state = 'active'`;
    if (Number(r[0]!.n) >= n) return true;
    await sleep(25);
  }
  return false;
}

// ═══════════════════════════ (a) ENTRI KAS MANUAL ═══════════════════════════
describe("(a) entri kas manual pada akun penampung: HANYA 4-2100 (masuk) atau 6-1800 (keluar)", () => {
  it("uang MASUK berkategori 4-2100 (selisih pencairan lebih) LOLOS: baris berlaku pada akun penampung, tercatat di audit", async () => {
    const e = await mustSucceed(entry(fx.finance), "entri MASUK 4-2100");
    expect(e).toMatchObject({ cashAccountId: clearing, direction: "IN", counterCode: "4-2100", status: "APPROVED", amount: 50_000 });
    expect(await prisma.auditLog.count({ where: { action: "cash.entry_create", entityId: e.id } })).toBe(1);
  });

  it("uang KELUAR berkategori 6-1800 (selisih pencairan kurang) LOLOS", async () => {
    const e = await mustSucceed(entry(fx.finance, { counterAccountId: c("6-1800"), direction: "OUT" }), "entri KELUAR 6-1800");
    expect(e).toMatchObject({ cashAccountId: clearing, direction: "OUT", counterCode: "6-1800", status: "APPROVED" });
  });

  it("arah SEBALIKNYA ditolak: MASUK 6-1800 dan KELUAR 4-2100 (tanpa baris baru; aturan arah lama dari jenis akun bagan sudah menolaknya lebih awal — pagar menjadi lapis kedua)", async () => {
    for (const over of [{ counterAccountId: c("6-1800"), direction: "IN" }, { counterAccountId: c("4-2100"), direction: "OUT" }]) {
      const before = await effects();
      const e = await err(entry(fx.finance, over));
      expect(e, JSON.stringify(over)).toMatchObject({ code: "VALIDATION", status: 422 });
      expect(await effects()).toBe(before);
    }
  });

  it.each([
    ["6-1200", "OUT", "beban operasional (Sewa Kantor)"],
    ["5-1100", "OUT", "beban langsung program"],
    ["4-2200", "IN", "pendapatan lain (Bunga & Jasa Giro)"],
    ["3-1100", "IN", "modal disetor (non-operasional)"],
    ["3-1200", "OUT", "prive (non-operasional)"],
    ["2-1210", "OUT", "setoran PPN"],
  ] as const)("kategori biasa %s (%s: %s) ditolak 422: galat kolom kategori + akun, alasan baku, tanpa efek samping", async (code, direction, _label) => {
    const e = await expectFence(() => entry(fx.finance, { counterAccountId: c(code), direction }), R_ENTRY, ["cashAccountId", "counterAccountId"]);
    expect(e.extra).toMatchObject({ direction, category: { code }, allowed: [{ direction: "IN", code: "4-2100" }, { direction: "OUT", code: "6-1800" }] });
  });

  it("pesan MANDIRI: menyebut akun penampung, kategori + arah yang ditolak, aturannya (#108/#109/#145), dan jalan keluar yang benar", async () => {
    const e = await expectFence(() => entry(fx.finance, { counterAccountId: c("6-1200"), direction: "OUT" }), R_ENTRY, ["cashAccountId", "counterAccountId"]);
    for (const part of ["akun penampung payment gateway", "#108", "#109", "#145", "4-2100", "6-1800", "6-1200", "uang keluar", "Transfer", "akun kas/bank lain"]) expect(e.message, part).toContain(part);
    expect(e.fieldErrors!.counterAccountId).toContain("4-2100");
    expect(e.fieldErrors!.counterAccountId).toContain("6-1800");
    expect(e.fieldErrors!.cashAccountId).toContain("Transfer");
  });

  it("KONTROL: akun kas BIASA (bukan penampung) berperilaku persis seperti sebelumnya — semua kategori lolos", async () => {
    for (const [code, direction] of [["6-1200", "OUT"], ["5-1100", "OUT"], ["4-2200", "IN"], ["3-1100", "IN"], ["3-1200", "OUT"], ["4-2100", "IN"], ["6-1800", "OUT"]] as const) {
      await mustSucceed(entry(fx.finance, { counterAccountId: c(code), direction }, fx.bankAcctId), `entri ${direction} ${code} pada Bank Mandiri`);
    }
    const other = await fresh("Rekening bersaldo nol"); // akun BARU yang kosong tetapi BELUM ditetapkan: bebas
    await mustSucceed(entry(fx.finance, { counterAccountId: c("6-1200"), direction: "OUT" }, other), "entri pada akun baru yang belum ditetapkan");
  });

  it("peran (dari ROLE_PERMISSIONS): pemegang izin yang kategorinya ditolak → 422; yang tidak berhak tetap 403 (izin lebih dulu, bukan 422); yang berhak + kategori sah → lolos", async () => {
    const cases: { code: string; direction: "IN" | "OUT"; needs: (a: Actor) => boolean }[] = [
      { code: "6-1200", direction: "OUT", needs: (a) => has(a, "expense:record") },
      { code: "4-2200", direction: "IN", needs: (a) => has(a, "cash:record") || has(a, "cash:receipt") },
      { code: "3-1200", direction: "OUT", needs: (a) => has(a, "cash:record") },
    ];
    let saw403 = false;
    for (const actor of rolesOf()) {
      for (const k of cases) {
        const before = await effects();
        const e = await err(entry(actor, { counterAccountId: c(k.code), direction: k.direction }));
        if (k.needs(actor)) expect(e, `${actor.role} ${k.code}`).toMatchObject({ code: "VALIDATION", status: 422, extra: { reason: R_ENTRY } });
        else { expect(e, `${actor.role} ${k.code}`).toMatchObject({ code: "FORBIDDEN", status: 403 }); saw403 = true; }
        expect(await effects()).toBe(before);
      }
    }
    expect(saw403, "peta izin sungguhan harus menghasilkan setidaknya satu 403 (mis. Staf pada kategori non-operasional)").toBe(true);
    // pemegang izin + kategori sah: lolos (Staf: menunggu persetujuan; penyetuju: langsung berlaku)
    for (const actor of rolesOf()) {
      const inOk = await mustSucceed(entry(actor, { description: `masuk ${actor.role}` }), `${actor.role} MASUK 4-2100`);
      expect(inOk.status, actor.role).toBe(has(actor, "expense:approve") ? "APPROVED" : "PENDING");
      if (has(actor, "expense:record")) await mustSucceed(entry(actor, { counterAccountId: c("6-1800"), direction: "OUT", description: `keluar ${actor.role}` }), `${actor.role} KELUAR 6-1800`);
    }
  });

  it("penampung NONAKTIF tetap dipagari: kategori biasa → galat pagar (bukan 'tidak aktif'); kategori sah → galat lama 'tidak aktif' (tidak lolos)", async () => {
    await updateCashAccount(fx.admin, clearing, { isActive: false });
    await expectFence(() => entry(fx.finance, { counterAccountId: c("6-1200"), direction: "OUT" }), R_ENTRY, ["cashAccountId", "counterAccountId"]);
    const e = await err(entry(fx.finance));
    expect(e).toMatchObject({ code: "VALIDATION", status: 422, fieldErrors: { cashAccountId: "Pilih akun aktif" } });
  });

  it("setelah penanda DICABUT (revoke) akun kembali bebas: semua kategori lolos; sebelum dicabut tetap ditolak", async () => {
    await expectFence(() => entry(fx.finance, { counterAccountId: c("6-1200"), direction: "OUT" }), R_ENTRY, ["cashAccountId", "counterAccountId"]);
    await revokeClearingAccount(fx.admin, clearing, { reason: "Uji pencabutan penanda R7-G3" });
    await mustSucceed(entry(fx.finance, { counterAccountId: c("6-1200"), direction: "OUT" }), "entri pada akun yang penandanya sudah dicabut");
  });
});

describe("(a) jalur lain yang membuat entri lewat createEntryTx ikut dipagari (keputusan #145 tidak membuat pengecualian lain)", () => {
  it("setoran pajak dari akun penampung → ditolak (kategori utang pajak ≠ 4-2100/6-1800); dari Bank Mandiri tetap lolos", async () => {
    const body = (account: string) => ({ kind: "PPN", taxPeriod: "2026-01", entryDate: D(5), cashAccountId: account, amount: 100_000, reference: `NTPN-${randomUUID().slice(0, 6)}` });
    await expectFence(() => recordTaxPayment(fx.finance, body(clearing)), R_ENTRY, ["cashAccountId", "counterAccountId"]);
    await mustSucceed(recordTaxPayment(fx.finance, body(fx.bankAcctId)), "setoran pajak dari Bank Mandiri");
  });

  it("entri dari baris mutasi bank (rekening koran pada akun penampung): kategori 6-1200 ditolak; 6-1800 (biaya admin bank) lolos dan tercocok", async () => {
    const lineOf = async (amount: number) => {
      const st = await createStatement(fx.finance, { cashAccountId: clearing, periodStart: D(20), periodEnd: D(15), openingBalance: 0, closingBalance: amount, lines: [{ txDate: D(18), description: "BIAYA ADMIN UJI", amount }] });
      return (await getStatementWorkspace(fx.finance, st.id)).lines[0]!.id;
    };
    const line = await lineOf(-15_000);
    await expectFence(() => createEntryForLine(fx.finance, line, { counterAccountId: c("6-1200") }), R_ENTRY, ["cashAccountId", "counterAccountId"]);
    expect(await prisma.cashEntry.count({ where: { bankLineId: line } })).toBe(0);
    const ok = await mustSucceed(createEntryForLine(fx.finance, line, { counterAccountId: c("6-1800") }), "entri dari mutasi 6-1800");
    expect(ok.status).toBe("MATCHED");
  });

  it("pembayaran tagihan pemasok dari akun penampung: kategori beban tagihan ≠ 6-1800 ditolak (tagihan tidak tertaut, tanpa entri); tagihan berkategori 6-1800 lolos dan tertaut", async () => {
    await prisma.companySettings.update({ where: { id: 1 }, data: { accrualStartDate: new Date(`${D(40)}T00:00:00.000Z`) } }); // tagihan pemasok hanya pada era akrual
    const vendor = await createVendor(fx.finance, { name: "CV Sumber Rejeki" });
    const bill = (code: string, n: string, amount: number, billDate: string) => createVendorBill(fx.finance, {
      requestKey: randomUUID(), vendorId: vendor.id, billNumber: `INV-${n}`, billDate, dueDate: D(5), description: `Tagihan uji ${n}`, vatAmount: 0, lines: [{ accountId: c(code), amount }],
    }, { requireKey: true });
    const pay = (billId: string, code: string, amount: number) => payVendorBill(fx.finance, billId, {
      requestKey: randomUUID(), entryDate: D(3), cashAccountId: clearing, counterAccountId: c(code), amount, description: "Bayar tagihan uji", reference: `TRF-${randomUUID().slice(0, 6)}`,
    }, { requireKey: true });
    const rent = await bill("6-1200", "SEWA", 500_000, D(30));
    await expectFence(() => pay(rent.id, "6-1200", 500_000), R_ENTRY, ["cashAccountId", "counterAccountId"]);
    expect(await prisma.vendorBillPayment.count({ where: { billId: rent.id } })).toBe(0);
    const bank = await bill("6-1800", "BANK", 700_000, D(20));
    const ok = await mustSucceed(pay(bank.id, "6-1800", 700_000), "pembayaran tagihan berkategori 6-1800 dari akun penampung");
    expect(ok.entry).toMatchObject({ cashAccountId: clearing, direction: "OUT", counterCode: "6-1800", status: "APPROVED" });
    expect(await prisma.vendorBillPayment.count({ where: { billId: bank.id } })).toBe(1);
  });

  it("Koreksi kategori (pembalik + pengganti) pada entri akun penampung: pengganti ikut dipagari — kategori sah satu-satunya untuk arah itu sudah dipakai, jadi Koreksi ditolak SELURUHNYA (tanpa pembalik tersisa); jalan keluar: balikkan entri lalu catat ulang", async () => {
    const st = await createStatement(fx.finance, { cashAccountId: clearing, periodStart: D(20), periodEnd: D(0), openingBalance: 0, closingBalance: -15_000, lines: [{ txDate: D(18), description: "BIAYA ADMIN UJI", amount: -15_000 }] });
    const line = (await getStatementWorkspace(fx.finance, st.id)).lines[0]!.id;
    const made = await mustSucceed(createEntryForLine(fx.finance, line, { counterAccountId: c("6-1800") }), "entri dari mutasi 6-1800");
    expect(made.status).toBe("MATCHED");
    const original = await prisma.cashEntry.findFirstOrThrow({ where: { bankLineId: line, entryType: "ENTRY" } });
    const before = await effects();
    const e = await err(correctEntryForLine(fx.finance, line, { counterAccountId: c("6-1200"), reason: "Salah kategori (uji R7-G3)", expectedEntryId: original.id }));
    expect(e, "pengganti berkategori 6-1200 pada akun penampung harus ditolak").toMatchObject({ code: "VALIDATION", status: 422, extra: { reason: R_ENTRY } });
    expect(await effects(), "seluruh Koreksi dibatalkan: tanpa baris pembalik, tanpa pengganti").toBe(before);
    expect(await prisma.cashEntry.count({ where: { reversesEntryId: original.id } })).toBe(0);
  });

  it("pembalikan entri (REVERSAL) TIDAK dipagari: entri 4-2100 yang sah dapat dibalik walau akun penampung", async () => {
    const e = await entry(fx.finance);
    const r = await mustSucceed(reverseEntry(fx.finance, e.id, { reason: "Salah catat selisih (uji R7-G3)" }), "pembalikan entri pada akun penampung");
    expect(r).toMatchObject({ entryType: "REVERSAL", cashAccountId: clearing, direction: "OUT" });
  });
});

// ═══════════════════════════ (b) PEMBAYARAN INVOICE MANUAL ═══════════════════════════
describe("(b) pembayaran invoice manual pada akun penampung: HANYA invoice asal website (externalSource terisi)", () => {
  it("invoice asal WEBSITE (pelunasan yang belum otomatis, #143) LOLOS: pembayaran manual tercatat pada akun penampung, invoice lunas", async () => {
    const { invoiceId } = await webOrder();
    const inv = await prisma.invoice.findUniqueOrThrow({ where: { id: invoiceId } });
    expect(inv.externalSource, "prasyarat: invoice benar-benar asal website").toBe("web-utama");
    const p = await mustSucceed(payOn(invoiceId, clearing, 2_250_000, { paymentDate: D(1) }), "pelunasan manual invoice web");
    expect(p).toMatchObject({ cashAccountId: clearing, amount: 2_250_000 });
    expect(await prisma.invoice.findUniqueOrThrow({ where: { id: invoiceId } })).toMatchObject({ paymentStatus: "PAID", balanceAmount: 0n });
  });

  it("invoice LOKAL ditolak 422: galat kolom cashAccountId, alasan baku, invoice tidak berubah, tanpa pembayaran/audit baru", async () => {
    const invoiceId = await localInvoice();
    const before = await prisma.invoice.findUniqueOrThrow({ where: { id: invoiceId } });
    const e = await expectFence(() => payOn(invoiceId, clearing), R_PAY, ["cashAccountId"]);
    expect(e.extra).toMatchObject({ channel: "PAYMENT", invoice: { id: invoiceId, number: before.number } });
    expect(e.message).toContain(before.number!);
    expect(await prisma.invoice.findUniqueOrThrow({ where: { id: invoiceId } })).toMatchObject({ paidAmount: before.paidAmount, balanceAmount: before.balanceAmount, paymentStatus: "UNPAID" });
    expect(await prisma.payment.count({ where: { invoiceId } })).toBe(0);
    expect(await prisma.auditLog.count({ where: { action: "payment.record", entityId: invoiceId } })).toBe(0);
  });

  it("pesan MANDIRI: menyebut akun penampung, bahwa invoice dibuat di sistem ini, aturannya (#108/#143/#145), dan jalan keluar (rekening bank tempat uang benar-benar masuk)", async () => {
    const invoiceId = await localInvoice();
    const e = await expectFence(() => payOn(invoiceId, clearing), R_PAY, ["cashAccountId"]);
    for (const part of ["akun penampung payment gateway", "#108", "#143", "#145", "asal website", "dibuat di sistem ini", "rekening bank", "bukan akun penampung"]) expect(e.message, part).toContain(part);
    expect(e.fieldErrors!.cashAccountId).toContain("rekening bank");
  });

  it("KONTROL: invoice lokal pada akun BIASA (Bank Mandiri) tetap lolos seperti sebelumnya", async () => {
    const invoiceId = await localInvoice();
    const p = await mustSucceed(payOn(invoiceId, fx.bankAcctId), "pembayaran invoice lokal pada Bank Mandiri");
    expect(p.cashAccountId).toBe(fx.bankAcctId);
  });

  it("peran (ROLE_PERMISSIONS): yang berhak mencatat pembayaran → 422 pada invoice lokal; yang tidak berhak → 403 (bukan 422); pada invoice web semua pemegang izin lolos", async () => {
    const local = await localInvoice();
    for (const actor of rolesOf()) {
      const before = await effects();
      const e = await err(payOn(local, clearing, 1_000_000, {}, actor));
      // peta sungguhan saat ini: ketiga peran memegang payment:record, jadi semuanya sampai ke pagar; bila kelak ada peran tanpa izin itu, ia WAJIB 403
      if (has(actor, "payment:record")) expect(e, actor.role).toMatchObject({ code: "VALIDATION", status: 422, extra: { reason: R_PAY } });
      else expect(e, actor.role).toMatchObject({ code: "FORBIDDEN", status: 403 });
      expect(await effects()).toBe(before);
    }
    const { invoiceId } = await webOrder();
    for (const [i, actor] of rolesOf().entries()) {
      const e = await err(payOn(invoiceId, clearing, 100_000 + i * 1_000, { paymentDate: D(1) }, actor));
      if (has(actor, "payment:record")) expect(e, `${actor.role} pada invoice web`).toBeNull();
      else expect(e, actor.role).toMatchObject({ code: "FORBIDDEN", status: 403 });
    }
  });

  it("setelah penanda DICABUT, invoice lokal boleh dibayar ke akun itu lagi; penampung NONAKTIF: ditolak 'tidak aktif' (pagar tidak membukanya)", async () => {
    const invoiceId = await localInvoice();
    await expectFence(() => payOn(invoiceId, clearing), R_PAY, ["cashAccountId"]);
    await updateCashAccount(fx.admin, clearing, { isActive: false });
    expect(await err(payOn(invoiceId, clearing))).toMatchObject({ code: "VALIDATION", fieldErrors: { cashAccountId: "Pilih akun aktif" } });
    await updateCashAccount(fx.admin, clearing, { isActive: true });
    await revokeClearingAccount(fx.admin, clearing, { reason: "Uji pencabutan penanda R7-G3" });
    await mustSucceed(payOn(invoiceId, clearing), "pembayaran invoice lokal setelah penanda dicabut");
  });
});

describe("(b) DP saat terbit (assertDpDetails) pada akun penampung", () => {
  it("DP ke akun penampung pada invoice LOKAL ditolak saat DITERBITKAN (422, TANPA galat kolom, pesan mandiri): draft tetap DRAFT, tanpa pembayaran, nomor tidak dialokasikan", async () => {
    const draft = await dpDraft(clearing); // draft boleh menyebut akun itu (belum ada uang); pagar berjalan saat diajukan/diterbitkan
    const seq = await prisma.invoiceNumberSequence.findFirstOrThrow();
    // Tanpa galat kolom (`[]`): dialog "Setujui & terbitkan" / "Ajukan" tidak merender kolom DP dan `fail()` mengosongkan Notice bila ada galat kolom — `message` mandiri yang tampil.
    const e = await expectFence(() => issueInvoice(fx.finance, draft.id), R_PAY, []);
    expect(e.extra).toMatchObject({ channel: "DOWN_PAYMENT" });
    expect(e.message).toContain("Down Payment");
    expect(e.message).toContain("Kembalikan ke staff"); // jalan keluar untuk Finance Manager yang sedang menyetujui; staf: Edit draft
    expect(e.message).toContain("Edit draft");
    expect(await prisma.invoice.findUniqueOrThrow({ where: { id: draft.id } })).toMatchObject({ status: "DRAFT", number: null });
    expect(await prisma.payment.count({ where: { invoiceId: draft.id } })).toBe(0);
    expect((await prisma.invoiceNumberSequence.findFirstOrThrow()).nextValue).toBe(seq.nextValue);
  });

  it("DP ke akun penampung juga ditolak saat DIAJUKAN Staf (pemeriksaan dini): tetap draft", async () => {
    const draft = await dpDraft(clearing, fx.staff);
    const e = await expectFence(() => submitInvoice(fx.staff, draft.id), R_PAY, []); // tanpa galat kolom: dialog Ajukan hanya menampilkan message
    expect(e.extra).toMatchObject({ channel: "DOWN_PAYMENT" });
    expect((await prisma.invoice.findUniqueOrThrow({ where: { id: draft.id } })).status).toBe("DRAFT");
  });

  it("KONTROL: DP ke akun BIASA tetap lolos (dibukukan sebagai pembayaran DP); setelah penanda dicabut DP ke akun itu lolos juga", async () => {
    const ok = await dpDraft(fx.bankAcctId);
    await mustSucceed(issueInvoice(fx.finance, ok.id), "DP ke Bank Mandiri");
    expect(await prisma.payment.count({ where: { invoiceId: ok.id, isDownPayment: true, cashAccountId: fx.bankAcctId } })).toBe(1);
    const draft = await dpDraft(clearing);
    await revokeClearingAccount(fx.admin, clearing, { reason: "Uji pencabutan penanda R7-G3" });
    await mustSucceed(issueInvoice(fx.finance, draft.id), "DP ke akun yang penandanya sudah dicabut");
  });

  it("perilaku NYATA pada invoice berexternalSource: aturan sama dengan pembayaran manual — DP lolos bila externalSource terisi (tidak terjangkau alur normal: invoice web terbit tanpa DP)", async () => {
    const draft = await dpDraft(clearing);
    await prisma.invoice.update({ where: { id: draft.id }, data: { externalSource: "web-utama", externalRef: `uji-${randomUUID()}` } });
    await mustSucceed(issueInvoice(fx.finance, draft.id), "DP pada invoice berexternalSource");
    expect(await prisma.payment.count({ where: { invoiceId: draft.id, isDownPayment: true, cashAccountId: clearing } })).toBe(1);
  });
});

describe("(b) pengaitan akun pembayaran lama (allocatePayment) — penulis manual yang memindahkan pembayaran lokal ke akun", () => {
  const legacy = async () => (await legacyPayment(fx.finance, { invoiceId: await localInvoice(), cashAccountId: fx.bankAcctId, method: "Transfer", amount: 1_000_000, paymentDate: D(5), reference: `LAMA-${randomUUID().slice(0, 6)}`, confirmOpeningDate: true }, { unallocated: true })).id;

  it("pratinjau menahan (CLEARING_ACCOUNT_PAYMENT_NOT_WEB) dan simpan DITOLAK 409 ALLOCATION_HELD untuk pembayaran invoice lokal; pembayaran tetap tanpa akun", async () => {
    const id = await legacy();
    const pv = await previewPaymentAllocation(fx.finance, id, { accountId: clearing });
    expect(pv.allowed).toBe(false);
    expect(pv.holds.map((h) => h.code)).toContain(R_PAY);
    const hold = pv.holds.find((h) => h.code === R_PAY)!;
    for (const part of ["akun penampung payment gateway", "#143", "#145", "asal website"]) expect(hold.message, part).toContain(part);
    const e = await err(allocatePayment(fx.finance, id, { accountId: clearing, reason: "Uji pengaitan ke akun penampung", token: pv.token }));
    expect(e).toMatchObject({ code: "CONFLICT", extra: { reason: "ALLOCATION_HELD" } });
    expect((e!.extra as { holds: string[] }).holds).toContain(R_PAY);
    expect((await prisma.payment.findUniqueOrThrow({ where: { id } })).cashAccountId).toBeNull();
    expect(await prisma.paymentAccountCheck.count({ where: { paymentId: id } })).toBe(0);
  });

  it("KONTROL: pengaitan ke akun biasa tetap lolos; setelah penanda dicabut, ke akun itu pun lolos", async () => {
    const a = await legacy();
    const pvA = await previewPaymentAllocation(fx.finance, a, { accountId: fx.bankAcctId });
    expect(pvA.holds.map((h) => h.code)).not.toContain(R_PAY);
    await mustSucceed(allocatePayment(fx.finance, a, { accountId: fx.bankAcctId, reason: "Mutasi Mandiri cocok (uji R7-G3)", token: pvA.token }), "pengaitan ke Bank Mandiri");
    const b = await legacy();
    await revokeClearingAccount(fx.admin, clearing, { reason: "Uji pencabutan penanda R7-G3" });
    const pvB = await previewPaymentAllocation(fx.finance, b, { accountId: clearing });
    expect(pvB.holds.map((h) => h.code)).not.toContain(R_PAY);
  });
});

// ═══════════════════════════ (c) SALDO AWAL ═══════════════════════════
describe("(c) saldo awal dan tanggal saldo awal akun penampung tidak dapat diubah", () => {
  it("ubah SALDO AWAL ditolak 422 (kolom openingBalance saja): nilai di basis data utuh, tanpa audit", async () => {
    const e = await expectFence(() => updateCashAccount(fx.admin, clearing, { openingBalance: 5_000_000 }), R_OPEN, ["openingBalance"]);
    expect(e.extra).toMatchObject({ changed: ["openingBalance"] });
    expect((await acctRow(clearing)).openingBalance).toBe(0n);
  });

  it("ubah TANGGAL SALDO AWAL ditolak 422 (kolom openingDate saja)", async () => {
    const e = await expectFence(() => updateCashAccount(fx.admin, clearing, { openingDate: D(61) }), R_OPEN, ["openingDate"]);
    expect(e.extra).toMatchObject({ changed: ["openingDate"] });
    expect((await acctRow(clearing)).openingDate.toISOString().slice(0, 10)).toBe(OPENING);
  });

  it("keduanya diubah sekaligus: kedua kolom dilaporkan; pesan MANDIRI menyebut nilai lama → baru, #145/#108, dan jalan keluar (cabut penanda oleh Administrator)", async () => {
    const e = await expectFence(() => updateCashAccount(fx.admin, clearing, { openingBalance: 5_000_000, openingDate: D(61) }), R_OPEN, ["openingBalance", "openingDate"]);
    for (const part of ["akun penampung payment gateway", "#108", "#145", "saldo awal", "tanggal saldo awal", OPENING, D(61), "Administrator", "mencabut penanda"]) expect(e.message, part).toContain(part);
  });

  it("kiriman nilai yang SAMA bukan perubahan: formulir Edit yang selalu mengirim saldo awal + tanggal saldo awal tetap dapat mengubah nama, catatan, dan default", async () => {
    const a = await mustSucceed(updateCashAccount(fx.admin, clearing, { name: "Midtrans (penyelesaian)", notes: "Akun penampung uji", isDefault: true, openingBalance: 0, openingDate: OPENING }), "ubah nama + catatan + default dengan saldo awal yang sama");
    expect(a).toMatchObject({ name: "Midtrans (penyelesaian)", notes: "Akun penampung uji", isDefault: true, openingBalance: 0, openingDate: OPENING });
    expect(await prisma.integrationClearingAccount.count({ where: { cashAccountId: clearing } }), "penanda utuh setelah ganti nama").toBe(1);
  });

  it("nonaktifkan (saldo nol) dan aktifkan kembali tetap seperti sebelumnya", async () => {
    expect((await mustSucceed(updateCashAccount(fx.admin, clearing, { isActive: false }), "nonaktifkan akun penampung")).isActive).toBe(false);
    expect((await mustSucceed(updateCashAccount(fx.admin, clearing, { isActive: true }), "aktifkan akun penampung")).isActive).toBe(true);
  });

  it("penampung NONAKTIF tetap dipagari: ubah saldo awal ditolak walau akun tidak aktif", async () => {
    await updateCashAccount(fx.admin, clearing, { isActive: false });
    await expectFence(() => updateCashAccount(fx.admin, clearing, { openingBalance: 7_000_000 }), R_OPEN, ["openingBalance"]);
  });

  it("peran (ROLE_PERMISSIONS): hanya pemegang finance:manage yang sampai ke pagar (422); peran lain 403 sebelum menyentuh data", async () => {
    let denied = 0;
    for (const actor of rolesOf()) {
      const before = await effects();
      const e = await err(updateCashAccount(actor, clearing, { openingBalance: 5_000_000 }));
      if (has(actor, "finance:manage")) expect(e, actor.role).toMatchObject({ code: "VALIDATION", status: 422, extra: { reason: R_OPEN } });
      else { expect(e, actor.role).toMatchObject({ code: "FORBIDDEN", status: 403 }); denied++; }
      expect(await effects()).toBe(before);
    }
    expect(denied, "peta izin sungguhan: Finance Manager dan Staf tidak memegang finance:manage").toBeGreaterThan(0);
  });

  it("KONTROL: akun kas BIASA (bukan penampung) boleh mengubah saldo awal dan tanggalnya seperti sebelumnya; setelah penanda dicabut akun penampung juga", async () => {
    const other = await fresh("Rekening biasa uji");
    const a = await mustSucceed(updateCashAccount(fx.admin, other, { openingBalance: 3_000_000, openingDate: D(59) }), "ubah saldo awal akun biasa");
    expect(a).toMatchObject({ openingBalance: 3_000_000, openingDate: D(59) });
    await revokeClearingAccount(fx.admin, clearing, { reason: "Uji pencabutan penanda R7-G3" });
    const b = await mustSucceed(updateCashAccount(fx.admin, clearing, { openingBalance: 1_000 }), "ubah saldo awal setelah penanda dicabut");
    expect(b.openingBalance).toBe(1_000);
  });
});

// ═══════════════════════════ YANG TIDAK DIPAGARI ═══════════════════════════
describe("tidak dipagari (keputusan #145): transfer, pembayaran mesin, pembalikan pembayaran; refund WEB dari akun penampung (#155)", () => {
  it("transfer MASUK (bank → penampung) dan KELUAR (penampung → bank) lolos, begitu pula pembalikan keduanya", async () => {
    const tin = await mustSucceed(createTransfer(fx.finance, { transferDate: D(5), fromAccountId: fx.bankAcctId, toAccountId: clearing, amount: 500_000 }), "transfer masuk ke akun penampung");
    const tout = await mustSucceed(createTransfer(fx.finance, { transferDate: D(4), fromAccountId: clearing, toAccountId: fx.bankAcctId, amount: 200_000 }), "transfer keluar dari akun penampung (pencairan ke bank)");
    expect(tin.toAccountId).toBe(clearing);
    expect(tout.fromAccountId).toBe(clearing);
    for (const t of [tin, tout]) {
      const r = await mustSucceed(reverseTransfer(fx.finance, t.id, { reason: "Uji pembalikan transfer R7-G3" }), "pembalikan transfer");
      expect(r.entryType).toBe("REVERSAL");
    }
  });

  it("pembayaran dari MESIN integrasi lolos (201) pada akun penampung, juga pesanan kedua — pagar tidak bocor ke jalur mesin", async () => {
    const a = await webOrder();
    const b = await webOrder();
    for (const id of [a.paymentId, b.paymentId]) expect(await prisma.payment.findUniqueOrThrow({ where: { id } })).toMatchObject({ cashAccountId: clearing, externalSource: "web-utama" });
  });

  it("refund invoice WEB dibayar DARI akun penampung lolos (refund peserta web yang dipotong Midtrans; keputusan #155 hanya menolak invoice lokal), juga refund kedua", async () => {
    const { paymentId } = await webOrder();
    const r = await mustSucceed(refundPayment(fx.finance, paymentId, { amount: 100_000, refundDate: D(1), method: "Transfer", cashAccountId: clearing, confirmOpeningDate: true, reason: "Uji refund akun penampung R7-G3" }), "refund dari akun penampung");
    expect(r).toMatchObject({ entryType: "REFUND", cashAccountId: clearing });
    const r2 = await mustSucceed(refundPayment(fx.finance, paymentId, { amount: 50_000, refundDate: D(1), method: "Transfer", cashAccountId: clearing, confirmOpeningDate: true, reason: "Uji refund kedua akun penampung R7-H1", reference: "RF-2" }), "refund kedua dari akun penampung");
    expect(r2).toMatchObject({ entryType: "REFUND", cashAccountId: clearing });
  });

  it("pembalikan pembayaran (reversal) pada akun penampung lolos, juga untuk pembayaran manual invoice web", async () => {
    const { paymentId, invoiceId } = await webOrder();
    const manual = await payOn(invoiceId, clearing, 100_000, { paymentDate: D(1) });
    for (const id of [paymentId, manual.id]) {
      const r = await mustSucceed(reversePayment(fx.finance, id, { reason: "Uji pembalikan akun penampung R7-G3" }), "pembalikan pembayaran");
      expect(r).toMatchObject({ entryType: "REVERSAL", cashAccountId: clearing });
    }
  });
});

// ═══════════════════════════ REFUND KELUAR DARI AKUN PENAMPUNG (R7-H1; keputusan CEO #155) ═══════════════════════════
/** Refund `amount` dibayar dari `account` (bawaan: akun penampung) atas pembayaran `paymentId`. */
const refundOn = (paymentId: string, account: string | null, over: Record<string, unknown> = {}, actor: Actor = fx.finance) =>
  refundPayment(actor, paymentId, { amount: 100_000, refundDate: D(1), method: "Transfer", cashAccountId: account, confirmOpeningDate: true, reason: "Uji refund akun penampung R7-H1", ...over });
/** Pindahkan akun sebuah pembayaran ke `account` lewat SQL (meniru data LAMA sebelum pagar #145: pembayaran invoice lokal yang sudah tercatat di akun itu). */
async function movePaymentTo(paymentId: string, account: string): Promise<void> {
  await prisma.$executeRawUnsafe(`ALTER TABLE payments DISABLE TRIGGER USER`);
  try { await prisma.$executeRawUnsafe(`UPDATE payments SET "cashAccountId" = '${account}' WHERE id = '${paymentId}'`); }
  finally { await prisma.$executeRawUnsafe(`ALTER TABLE payments ENABLE TRIGGER USER`); }
}
const BANK_NAME = "Bank Mandiri";
const refundRows = () => prisma.payment.count({ where: { entryType: "REFUND" } });

describe("refund keluar dari akun penampung HANYA untuk invoice asal website (R7-H1; keputusan #155, melengkapi #145)", () => {
  it("refund invoice LOKAL dibayar DARI akun penampung ditolak: alasan baku, galat kolom 'Dibayar dari', pesan mandiri mengarah ke akun asal pembayaran, tanpa efek samping", async () => {
    const inv = await localInvoice();
    const pay = await payOn(inv, fx.bankAcctId);
    const e = await expectFence(() => refundOn(pay.id, clearing), R_PAY, ["cashAccountId"]);
    expect(e.extra).toMatchObject({ channel: "REFUND", invoice: { id: inv, externalSource: null }, origin: { id: fx.bankAcctId, name: BANK_NAME } });
    expect(e.message).toContain("keputusan CEO #155");
    expect(e.message).toContain("refund yang dibayar KELUAR");
    expect(e.message).toContain(`akun asal pembayaran ("${BANK_NAME}")`);
    expect(e.fieldErrors!.cashAccountId).toContain("#155");
    expect(e.fieldErrors!.cashAccountId).toContain(`akun asal pembayaran ("${BANK_NAME}")`);
    expect(await refundRows()).toBe(0);
    expect(await prisma.creditNote.count()).toBe(0);
    expect(await prisma.payment.count({ where: { cashAccountId: clearing } })).toBe(0);
  });

  it("refund invoice lokal yang SAMA lolos bila dibayar dari akun asal (non-penampung) — pagar hanya menolak akun penampung; refund kedua dari akun lain juga lolos", async () => {
    const inv = await localInvoice();
    const pay = await payOn(inv, fx.bankAcctId);
    await expectFence(() => refundOn(pay.id, clearing), R_PAY, ["cashAccountId"]);
    const r = await mustSucceed(refundOn(pay.id, fx.bankAcctId), "refund dari akun asal");
    expect(r).toMatchObject({ entryType: "REFUND", cashAccountId: fx.bankAcctId });
    const kas = await mustSucceed(refundOn(pay.id, fx.cashAcctId, { amount: 50_000, reference: "RF-KAS" }), "refund dari akun kas lain");
    expect(kas).toMatchObject({ entryType: "REFUND", cashAccountId: fx.cashAcctId });
    expect(await refundRows()).toBe(2);
  });

  it("refund invoice lokal dengan `cancelInvoice` dari akun penampung ditolak seluruhnya: invoice tetap terbit, tidak ada refund/nota kredit", async () => {
    const inv = await localInvoice();
    const pay = await payOn(inv, fx.bankAcctId, 1_000_000);
    await expectFence(() => refundOn(pay.id, clearing, { amount: 1_000_000, cancelInvoice: { reason: "Program dibatalkan (uji R7-H1)", createReplacement: false } }, fx.admin), R_PAY, ["cashAccountId"]);
    expect((await prisma.invoice.findUniqueOrThrow({ where: { id: inv } })).status).toBe("ISSUED");
    expect(await refundRows()).toBe(0);
    expect(await prisma.creditNote.count()).toBe(0);
  });

  it("yang diperiksa adalah akun yang MEMBAYAR, bukan akun asal: pembayaran lokal LAMA yang tercatat di akun penampung dapat di-refund dari akun bank (lolos), tetapi tidak dari akun penampung (ditolak; tanpa nama akun asal yang sama)", async () => {
    const inv = await localInvoice();
    const pay = await payOn(inv, fx.bankAcctId);
    await movePaymentTo(pay.id, clearing);
    const e = await expectFence(() => refundOn(pay.id, clearing), R_PAY, ["cashAccountId"]);
    expect((e.extra as { origin: unknown }).origin, "akun asal = akun penampung itu sendiri: tidak disebut sebagai jalan keluar").toBeNull();
    expect(e.message).not.toContain("akun asal pembayaran (");
    expect(e.message).toContain("akun tempat pembayaran asal diterima");
    const ok = await mustSucceed(refundOn(pay.id, fx.bankAcctId), "refund pembayaran lama dari akun bank");
    expect(ok).toMatchObject({ entryType: "REFUND", cashAccountId: fx.bankAcctId });
  });

  it("refund khusus PPh (uang 0, tanpa akun pembayar) atas pembayaran lokal LAMA di akun penampung TIDAK dipagari — tidak ada uang keluar dari akun itu", async () => {
    const inv = await localInvoice();
    const pay = await payOn(inv, fx.bankAcctId, 900_000, { withholdingAmount: 100_000 });
    await movePaymentTo(pay.id, clearing);
    const r = await mustSucceed(refundOn(pay.id, null, { amount: 0, withholdingAmount: 100_000, method: "Pembatalan bukti potong" }), "refund khusus PPh");
    expect(r).toMatchObject({ entryType: "REFUND", amount: 0, cashAccountId: clearing });
  });

  it("pagar refund hanya berlaku pada akun yang BERTANDA: akun yang penandanya dicabut kembali bebas (refund invoice lokal lolos)", async () => {
    const inv = await localInvoice();
    const pay = await payOn(inv, fx.bankAcctId);
    const acct = await fresh("Bekas penampung");
    await designate(acct);
    expect(await err(refundOn(pay.id, acct)), "selama bertanda: ditolak").toMatchObject({ code: "VALIDATION", status: 422, extra: { reason: R_PAY } });
    await mustSucceed(revokeClearingAccount(fx.admin, acct, { reason: "Uji pencabutan penanda R7-H1" }), "cabut penanda");
    const r = await mustSucceed(refundOn(pay.id, acct), "refund dari akun yang penandanya sudah dicabut");
    expect(r).toMatchObject({ entryType: "REFUND", cashAccountId: acct });
  });

  it("pembalikan refund dan pembalikan pembayaran pada akun penampung tetap lolos (memperbaiki yang sudah sah)", async () => {
    const { paymentId } = await webOrder();
    const rf = await mustSucceed(refundOn(paymentId, clearing), "refund web dari akun penampung");
    const rev = await mustSucceed(reversePayment(fx.finance, rf.id, { reason: "Uji pembalikan refund R7-H1" }), "pembalikan refund");
    expect(rev).toMatchObject({ entryType: "REFUND_REVERSAL", cashAccountId: clearing });
  });

  it("peran (ROLE_PERMISSIONS): pemegang izin refund → 422 pada invoice lokal; yang tidak berhak → 403 (izin lebih dulu, bukan 422); pada invoice web pemegang izin lolos", async () => {
    const local = await localInvoice();
    const pay = await payOn(local, fx.bankAcctId);
    for (const actor of rolesOf()) {
      const before = await effects();
      const e = await err(refundOn(pay.id, clearing, {}, actor));
      if (has(actor, "payment:reverse")) expect(e, actor.role).toMatchObject({ code: "VALIDATION", status: 422, extra: { reason: R_PAY } });
      else expect(e, actor.role).toMatchObject({ code: "FORBIDDEN", status: 403 });
      expect(await effects()).toBe(before);
    }
    const { paymentId } = await webOrder();
    for (const [i, actor] of rolesOf().entries()) {
      const e = await err(refundOn(paymentId, clearing, { amount: 10_000 + i * 1_000, reference: `RF-${i}` }, actor));
      if (has(actor, "payment:reverse")) expect(e, `${actor.role} pada invoice web`).toBeNull();
      else expect(e, actor.role).toMatchObject({ code: "FORBIDDEN", status: 403 });
    }
  });
});

// ═══════════════════════════ BALAPAN DETERMINISTIK ═══════════════════════════
describe("balapan deterministik × designateClearingAccount: penanda dibaca SESUDAH kunci bersama akun — tepat satu menang, tanpa 40001/40P01", () => {
  /** Penulis yang diuji: `prepare` menyiapkan data SEBELUM kunci audit ditahan (membuat invoice menulis audit, jadi tidak boleh dilakukan sesudahnya); `write` = aksi yang berlomba. */
  interface Writer { name: string; prepare: () => Promise<string | null>; write: (x: string, prepared: string | null) => Promise<unknown>; asWriter: string }
  const WRITERS: Writer[] = [
    { name: "entri kategori biasa 6-1200", prepare: async () => null, write: (x) => entry(fx.finance, { counterAccountId: c("6-1200"), direction: "OUT" }, x), asWriter: "CASH_ENTRY" },
    { name: "pembayaran invoice lokal", prepare: () => localInvoice(), write: (x, inv) => payOn(inv!, x), asWriter: "PAYMENT" },
    { name: "ubah saldo awal", prepare: async () => null, write: (x) => updateCashAccount(fx.admin, x, { openingBalance: 5_000_000 }), asWriter: "OPENING_BALANCE" },
    // R7-H1 (#155): refund invoice lokal yang dibayar keluar dari akun X — kunci akun FOR SHARE lalu penanda dibaca, urutan yang sama dengan pembayaran manual.
    { name: "refund invoice lokal dibayar dari akun", prepare: async () => (await payOn(await localInvoice(), fx.bankAcctId)).id, write: (x, paymentId) => refundOn(paymentId!, x), asWriter: "PAYMENT" },
  ];
  const REASON_OF: Record<string, string> = { "entri kategori biasa 6-1200": R_ENTRY, "pembayaran invoice lokal": R_PAY, "ubah saldo awal": R_OPEN, "refund invoice lokal dibayar dari akun": R_PAY };
  const stalledDesignate = async (x: string) => {
    const auditLock = await holdAudit();
    const d = track(outcome(designate(x)));
    expect(await waitBlocked(1), "penetapan harus sudah memegang kunci akun (FOR UPDATE) dan menunggu INSERT audit").toBe(true);
    return { auditLock, d };
  };
  const ROUNDS = 3;

  describe("penetapan LEBIH DULU (kunci X dipegang, penanda belum commit) — penulis menunggu, lalu melihat penanda baru dan menolak", () => {
    it.each(WRITERS.map((w) => [w.name, w] as const))("%s: ditolak pagar setelah penetapan commit — pagar yang dibaca SEBELUM kunci akan meloloskannya (tes ini membunuhnya)", async (_name, w) => {
      for (let round = 0; round < ROUNDS; round++) {
        const x = await fresh(`Calon penampung ${round}`);
        const prepared = await w.prepare();
        const { auditLock, d } = await stalledDesignate(x);
        let settled = false;
        const r = track(outcome(w.write(x, prepared)).then((v) => { settled = true; return v; }));
        expect(await waitBlocked(2), `ronde ${round}: penulis harus MENUNGGU penetapan yang sedang berjalan`).toBe(true);
        expect(settled).toBe(false);
        await auditLock.release();
        expect([await d, await r], `ronde ${round}`).toEqual(["ok", REASON_OF[w.name]]);
        expect(await prisma.integrationClearingAccount.count({ where: { cashAccountId: x } })).toBe(1);
        expect(await prisma.cashEntry.count({ where: { cashAccountId: x } })).toBe(0);
        expect(await prisma.payment.count({ where: { cashAccountId: x } })).toBe(0);
        expect((await acctRow(x)).openingBalance).toBe(0n);
      }
    });

    it("ubah TANGGAL saldo awal yang menunggu penetapan juga ditolak pagar setelah penetapan commit", async () => {
      const x = await fresh("Calon penampung tanggal");
      const { auditLock, d } = await stalledDesignate(x);
      const r = track(outcome(updateCashAccount(fx.admin, x, { openingDate: D(61) })));
      expect(await waitBlocked(2)).toBe(true);
      await auditLock.release();
      expect([await d, await r]).toEqual(["ok", R_OPEN]);
      expect((await acctRow(x)).openingDate.toISOString().slice(0, 10)).toBe(OPENING);
    });

    it("kategori SAH 6-1800 yang menunggu penetapan LOLOS setelah penetapan commit (pagar tidak menolak yang diizinkan); entri tercatat pada akun penampung baru", async () => {
      const x = await fresh("Calon penampung sah");
      const { auditLock, d } = await stalledDesignate(x);
      const r = track(outcome(entry(fx.finance, { counterAccountId: c("6-1800"), direction: "OUT" }, x)));
      expect(await waitBlocked(2)).toBe(true);
      await auditLock.release();
      expect([await d, await r]).toEqual(["ok", "ok"]);
      expect(await prisma.cashEntry.count({ where: { cashAccountId: x, counterAccountId: c("6-1800") } })).toBe(1);
    });
  });

  describe("penulis LEBIH DULU (kunci X dipegang, belum commit) — penetapan menunggu, lalu melihat jejaknya dan menolak 409", () => {
    it.each(WRITERS.map((w) => [w.name, w] as const))("%s (sah di akun biasa): penulis commit, penetapan ditolak CLEARING_ACCOUNT_HAS_ACTIVITY — tidak ada akun penampung yang menyimpan entri/pembayaran terlarang", async (_name, w) => {
      for (let round = 0; round < ROUNDS; round++) {
        const x = await fresh(`Calon penampung ${round}`);
        const prepared = await w.prepare();
        const auditLock = await holdAudit();
        const r = track(outcome(w.write(x, prepared)));
        expect(await waitBlocked(1), "penulis harus sudah memegang kunci akun dan menunggu INSERT audit").toBe(true);
        let settled = false;
        const d = track(err(designate(x)).then((e) => { settled = true; return e; }));
        expect(await waitBlocked(2), `ronde ${round}: penetapan harus MENUNGGU penulis yang sedang berjalan`).toBe(true);
        expect(settled).toBe(false);
        await auditLock.release();
        expect(await r, `ronde ${round}`).toBe("ok");
        const e = await d;
        expect(e, `ronde ${round}`).toMatchObject({ code: "CONFLICT", status: 409, extra: { reason: HAS_ACTIVITY } });
        expect((e!.extra as { traces: { kind: string }[] }).traces.map((t) => t.kind)).toContain(w.asWriter);
        expect(await prisma.integrationClearingAccount.count({ where: { cashAccountId: x } })).toBe(0);
      }
    });
  });

  it("tanpa paksaan, diulang 8 ronde (urutan kedatangan berganti): tepat satu hasil sah — [penetapan ok, penulis ditolak pagar] ATAU [penulis ok, penetapan ditolak jejak]; tidak pernah keduanya ok, tidak ada galat basis data", async () => {
    for (let round = 0; round < 8; round++) {
      const x = await fresh(`Calon penampung bebas ${round}`);
      const runD = () => track(outcome(designate(x)));
      const runW = () => track(outcome(entry(fx.finance, { counterAccountId: c("6-1200"), direction: "OUT" }, x)));
      const [r1, r2] = round % 2 === 0 ? await Promise.all([runD(), runW()]) : await Promise.all([runW(), runD()]).then(([w, d]) => [d, w] as const);
      expect([r1, r2], `ronde ${round}`).toSatisfy((r: string[]) => (r[0] === "ok" && r[1] === R_ENTRY) || (r[0] === HAS_ACTIVITY && r[1] === "ok"));
      const marked = await prisma.integrationClearingAccount.count({ where: { cashAccountId: x } });
      const entries = await prisma.cashEntry.count({ where: { cashAccountId: x } });
      expect(marked + entries, `ronde ${round}: akun penampung tidak pernah menyimpan entri terlarang`).toBe(1);
    }
  });
});

// ═══════════════════════════ PETA PENULIS (penjaga regresi) ═══════════════════════════
describe("peta penulis: pembuat baris pada akun penampung hanya lewat jalur yang dipagari atau yang dikecualikan", () => {
  it("satu-satunya penulis `cash_entries` bertipe ENTRY adalah createEntryTx; REVERSAL hanya reverseEntryTx — keduanya tercatat di sini agar penulis baru tidak lolos tanpa pagar", async () => {
    const { readFileSync, readdirSync } = await import("node:fs");
    const { join } = await import("node:path");
    const dir = join(process.cwd(), "src/server/services");
    const writers = readdirSync(dir).filter((f) => f.endsWith(".ts")).flatMap((f) => {
      const text = readFileSync(join(dir, f), "utf8");
      return [...text.matchAll(/cashEntry\.(create|createMany|upsert)\(/g)].map(() => f);
    });
    expect(writers.sort(), "penulis baru `cashEntry.create*` harus ditinjau terhadap pagar #145 (lalu perbarui peta ini)").toEqual(["cash-entries.ts", "cash-entries.ts"]);
  });

  it("penulis `payment.create` hanya di jalur yang dikenal (manual: payments.ts/invoices.ts DP; mesin: lewat insertPaymentRowTx)", async () => {
    const { readFileSync, readdirSync } = await import("node:fs");
    const { join } = await import("node:path");
    const dir = join(process.cwd(), "src/server/services");
    const writers = readdirSync(dir).filter((f) => f.endsWith(".ts")).flatMap((f) => {
      const text = readFileSync(join(dir, f), "utf8");
      return [...text.matchAll(/\.payment\.create\(/g)].map(() => f);
    });
    expect(writers.sort(), "penulis baru `payment.create` harus ditinjau terhadap pagar #145 (lalu perbarui peta ini)").toEqual(["invoices.ts", "payments.ts", "payments.ts", "payments.ts", "payments.ts"]);
  });
});
