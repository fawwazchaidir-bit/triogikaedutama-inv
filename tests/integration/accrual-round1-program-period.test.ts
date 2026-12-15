import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { randomUUID } from "node:crypto";
import { prisma } from "@/server/db";
import { resetDb, seedFixtures, demiChefInput, type Fixtures } from "../helpers/db";
import { cancelInvoice, createDraft, duplicateInvoice, getInvoice, issueInvoice, recallInvoice, submitInvoice, updateDraft } from "@/server/services/invoices";
import { createProduct, updateProduct } from "@/server/services/products";
import { getRevenueSchedule, rescheduleInvoice } from "@/server/services/revenue-plans";
import { AppError } from "@/server/errors";
import { dateToIso } from "@/server/json";

/**
 * BUKU AKRUAL WP-03 — periode pelaksanaan program pada invoice (docs/RENCANA-AKRUAL.md §8 WP-03, K-3).
 *  • draft: periode keduanya/tidak sama sekali, mulai ≤ selesai, ≤ 366 hari; boleh mulai sebelum tanggal invoice;
 *  • diajukan/diterbitkan: invoice bertanggal ≥ accrualStartDate wajib berperiode per baris PROGRAM (galat per kolom `lines.N.programStart`);
 *    tanpa periode hanya produk bertanda AT_ISSUE; invoice < accrualStartDate tidak wajib;
 *  • penerbitan membuat rencana seq 1 dalam transaksi yang SAMA (gagal → tidak ada yang tersimpan, nomor tidak hangus);
 *  • ubah jadwal (Administrator/Finance Manager): seq berikutnya, alasan wajib, berlaku sejak mulai buku akrual (belum ada periode akrual tertutup), audit;
 *  • bendera produk AT_ISSUE hanya dapat diubah Administrator/Finance Manager.
 */
let fx: Fixtures;
const S = "2027-01-01";
const sql = (q: string) => prisma.$executeRawUnsafe(q);
const setAccrualStart = (d: string | null) => sql(`UPDATE company_settings SET "accrualStartDate" = ${d ? `'${d}'` : "NULL"} WHERE id = 1`);
async function rejection(p: Promise<unknown>): Promise<AppError> {
  try { await p; } catch (e) { if (e instanceof AppError) return e; throw e; }
  throw new Error("seharusnya ditolak");
}
async function dbRejection(p: Promise<unknown>): Promise<string> {
  try { await p; } catch (e) { return String((e as Error).message); }
  throw new Error("seharusnya ditolak database");
}
const line = (o: Record<string, unknown> = {}) => ({ ...demiChefInput(fx).lines[0]!, ...o });
const draft = (o: Record<string, unknown> = {}, who = fx.staff) => createDraft(who, demiChefInput(fx, { invoiceDate: "2027-01-15", paymentTermDays: 30, ...o }));
const nextNumber = async () => (await prisma.invoiceNumberSequence.findFirstOrThrow({ where: { scopeKey: "ALL" } })).nextValue;
const plansOf = async (invoiceId: string) => (await prisma.revenueRecognitionPlan.findMany({ where: { invoiceItem: { invoiceId } }, include: { invoiceItem: { select: { lineNo: true } } }, orderBy: [{ invoiceItem: { lineNo: "asc" } }, { seq: "asc" }] }))
  .map((p) => ({ lineNo: p.invoiceItem.lineNo, seq: p.seq, recognition: p.recognition, start: p.programStart ? dateToIso(p.programStart) : null, end: p.programEnd ? dateToIso(p.programEnd) : null, effectiveFrom: dateToIso(p.effectiveFrom), reason: p.reason }));
const productBody = (o: Record<string, unknown> = {}) => ({ code: "MODUL-BUKU", name: "Modul Cetak", descriptionTemplate: "{name}", unit: "Unit", defaultPrice: 150_000, taxConfigId: null, isActive: true, ...o });

beforeEach(async () => {
  await resetDb();
  fx = await seedFixtures({ finance: true, openingDate: "2026-01-01" });
  await setAccrualStart(S);
});
afterAll(async () => { await prisma.$disconnect(); });

describe("draft: isian periode program", () => {
  it("tersimpan per baris dan tampil di DTO; mulai boleh sebelum tanggal invoice; tepat 366 hari boleh, 367 ditolak", async () => {
    const d = await draft({ lines: [line({ programStart: "2027-01-10", programEnd: "2027-01-20" }), line({ programStart: "2027-01-01", programEnd: "2028-01-01" })] });
    expect(d.lines.map((l) => [l.programStart, l.programEnd, l.recognition])).toEqual([["2027-01-10", "2027-01-20", "PROGRAM"], ["2027-01-01", "2028-01-01", "PROGRAM"]]);
    const e = await rejection(updateDraft(fx.staff, d.id, demiChefInput(fx, { invoiceDate: "2027-01-15", lines: [line(), line({ programStart: "2027-01-01", programEnd: "2028-01-02" })] })));
    expect(e.code).toBe("VALIDATION");
    expect(e.fieldErrors).toEqual({ "lines.1.programEnd": "Rentang program maksimal 366 hari" });
  });

  it("hanya satu tanggal / selesai sebelum mulai / format salah → VALIDATION per kolom; draft tanpa periode tetap boleh disimpan", async () => {
    expect((await rejection(draft({ lines: [line({ programStart: "2027-01-10" })] }))).fieldErrors).toEqual({ "lines.0.programEnd": "Isi tanggal selesai program (atau kosongkan keduanya)" });
    expect((await rejection(draft({ lines: [line(), line({ programEnd: "2027-01-10" })] }))).fieldErrors).toEqual({ "lines.1.programStart": "Isi tanggal mulai program (atau kosongkan keduanya)" });
    expect((await rejection(draft({ lines: [line({ programStart: "2027-01-10", programEnd: "2027-01-09" })] }))).fieldErrors).toEqual({ "lines.0.programEnd": "Tanggal selesai tidak boleh sebelum tanggal mulai" });
    expect((await rejection(draft({ lines: [line({ programStart: "2027-02-30", programEnd: "2027-03-01" })] }))).code).toBe("VALIDATION");
    const ok = await draft({ lines: [line({ programStart: "", programEnd: "" })] });
    expect(ok.lines[0]!.programStart).toBeNull();
  });
});

describe("diajukan / diterbitkan: periode wajib untuk invoice ≥ accrualStartDate", () => {
  it("tanpa periode: ajukan ditolak per baris; terbit dari draft ditolak SEBELUM nomor dialokasikan (nomor tidak hangus)", async () => {
    const d = await draft({ lines: [line({ programStart: "2027-01-10", programEnd: "2027-01-20" }), line()] });
    const e = await rejection(submitInvoice(fx.staff, d.id));
    expect(e.code).toBe("VALIDATION");
    expect(e.fieldErrors).toEqual({ "lines.1.programStart": "Periode pelaksanaan program wajib diisi" });
    expect(e.message).toMatch(/baris 2/);
    const before = await nextNumber();
    const own = await draft({ lines: [line()] }, fx.finance);
    expect((await rejection(issueInvoice(fx.finance, own.id))).code).toBe("VALIDATION");
    expect(await nextNumber()).toBe(before);
    expect((await getInvoice(fx.finance, own.id)).status).toBe("DRAFT");
    expect(await prisma.revenueRecognitionPlan.count()).toBe(0);
  });

  it("invoice bertanggal < accrualStartDate tidak wajib berperiode; yang diisi tetap menjadi rencana seq 1", async () => {
    const a = await issueInvoice(fx.finance, (await draft({ invoiceDate: "2026-12-20", lines: [line()] }, fx.finance)).id);
    expect(a.status).toBe("ISSUED");
    expect(await plansOf(a.id)).toEqual([]);
    const b = await issueInvoice(fx.finance, (await draft({ invoiceDate: "2026-12-20", lines: [line(), line({ programStart: "2026-12-28", programEnd: "2027-01-08" })] }, fx.finance)).id);
    expect(await plansOf(b.id)).toEqual([{ lineNo: 2, seq: 1, recognition: "PROGRAM", start: "2026-12-28", end: "2027-01-08", effectiveFrom: "2026-12-20", reason: null }]);
  });

  it("buku akrual belum aktif (accrualStartDate kosong): perilaku lama — tanpa periode tetap dapat diterbitkan", async () => {
    await setAccrualStart(null);
    const inv = await issueInvoice(fx.finance, (await draft({ lines: [line()] }, fx.finance)).id);
    expect(inv.status).toBe("ISSUED");
  });

  it("alur staf ajukan → Finance setujui: rencana seq 1 dibuat persis dari isian draft dalam transaksi penerbitan; audit mencatat jumlah rencana", async () => {
    const d = await draft({ lines: [line({ programStart: "2027-01-05", programEnd: "2027-02-04" }), line({ programStart: "2027-01-20", programEnd: "2027-01-22", description: "Baris dua" })] });
    await submitInvoice(fx.staff, d.id);
    const inv = await issueInvoice(fx.finance, d.id);
    expect(await plansOf(inv.id)).toEqual([
      { lineNo: 1, seq: 1, recognition: "PROGRAM", start: "2027-01-05", end: "2027-02-04", effectiveFrom: "2027-01-15", reason: null },
      { lineNo: 2, seq: 1, recognition: "PROGRAM", start: "2027-01-20", end: "2027-01-22", effectiveFrom: "2027-01-15", reason: null },
    ]);
    const log = await prisma.auditLog.findFirstOrThrow({ where: { action: "invoice.issue", entityId: inv.id } });
    expect((log.after as { recognitionPlans: number }).recognitionPlans).toBe(2);
    expect(inv.lines.map((l) => [l.programStart, l.programEnd])).toEqual([["2027-01-05", "2027-02-04"], ["2027-01-20", "2027-01-22"]]);
  });

  it("baris bebas (tanpa produk) tanpa periode ditolak; produk biasa tidak dapat lolos tanpa periode", async () => {
    const d = await draft({ lines: [line({ productId: null, description: "Biaya lain" })] });
    expect(d.lines[0]!.recognition).toBe("PROGRAM");
    expect((await rejection(submitInvoice(fx.staff, d.id))).fieldErrors).toEqual({ "lines.0.programStart": "Periode pelaksanaan program wajib diisi" });
  });

  it("kegagalan atomik: bila pembuatan rencana gagal, penerbitan batal seluruhnya (status, nomor, pembayaran DP)", async () => {
    await sql(`CREATE FUNCTION uji_tolak_rencana() RETURNS trigger AS $$ BEGIN RAISE EXCEPTION 'uji: rencana ditolak'; END; $$ LANGUAGE plpgsql`);
    await sql(`CREATE TRIGGER uji_tolak_rencana BEFORE INSERT ON revenue_recognition_plans FOR EACH ROW EXECUTE FUNCTION uji_tolak_rencana()`);
    try {
      const d = await draft({ downPayment: 1_000_000, dpReceivedDate: "2026-12-01", lines: [line({ programStart: "2027-01-20", programEnd: "2027-01-22" })] }, fx.finance);
      const before = await nextNumber();
      await expect(issueInvoice(fx.finance, d.id)).rejects.toThrow(/uji: rencana ditolak/);
      expect(await nextNumber()).toBe(before);
      expect((await getInvoice(fx.finance, d.id)).status).toBe("DRAFT");
      expect(await prisma.payment.count({ where: { invoiceId: d.id } })).toBe(0);
    } finally {
      await sql(`DROP TRIGGER uji_tolak_rencana ON revenue_recognition_plans`);
      await sql(`DROP FUNCTION uji_tolak_rencana()`);
    }
  });

  it("duplikasi & pengganti invoice batal menyalin periode (diperiksa ulang sebelum diajukan)", async () => {
    const inv = await issueInvoice(fx.finance, (await draft({ lines: [line({ programStart: "2027-01-20", programEnd: "2027-01-22" })] }, fx.finance)).id);
    const copy = await duplicateInvoice(fx.staff, inv.id);
    expect([copy.lines[0]!.programStart, copy.lines[0]!.programEnd]).toEqual(["2027-01-20", "2027-01-22"]);
    const { replacementId } = await cancelInvoice(fx.finance, inv.id, { reason: "Salah pelanggan", createReplacement: true });
    const rep = await getInvoice(fx.finance, replacementId!);
    expect([rep.lines[0]!.programStart, rep.lines[0]!.programEnd]).toEqual(["2027-01-20", "2027-01-22"]);
  });
});

describe("produk bertanda AT_ISSUE (bukan program)", () => {
  it("hanya Administrator/Finance Manager yang dapat menetapkan/mengubah bendera; staf tetap dapat mengubah data lain tanpa mengubah bendera", async () => {
    expect((await rejection(createProduct(fx.staff, productBody({ revenueRecognition: "AT_ISSUE" })))).code).toBe("FORBIDDEN");
    const p = await createProduct(fx.finance, productBody({ revenueRecognition: "AT_ISSUE" }));
    expect(p.revenueRecognition).toBe("AT_ISSUE");
    const renamed = await updateProduct(fx.staff, p.id, productBody({ name: "Modul Cetak Edisi 2" })); // tanpa bendera → tetap
    expect(renamed.revenueRecognition).toBe("AT_ISSUE");
    expect((await rejection(updateProduct(fx.staff, p.id, productBody({ revenueRecognition: "PROGRAM" })))).code).toBe("FORBIDDEN");
    await updateProduct(fx.staff, p.id, productBody({ revenueRecognition: "AT_ISSUE" })); // sama dengan tersimpan → bukan perubahan
    expect((await updateProduct(fx.admin, p.id, productBody({ revenueRecognition: "PROGRAM" }))).revenueRecognition).toBe("PROGRAM");
    const log = await prisma.auditLog.findFirstOrThrow({ where: { action: "product.update", entityId: p.id, summary: { contains: "revenueRecognition" } } });
    expect(log.after).toMatchObject({ revenueRecognition: "PROGRAM" });
  });

  it("baris produk AT_ISSUE tanpa periode → diakui saat terbit (rencana AT_ISSUE); dengan periode → PROGRAM", async () => {
    const p = await createProduct(fx.finance, productBody({ revenueRecognition: "AT_ISSUE" }));
    const buku = { productId: p.id, description: "Modul Cetak", quantity: 10, unit: "Unit", unitPrice: 150_000, discount: 0, taxConfigId: null };
    const d = await draft({ lines: [line({ programStart: "2027-01-20", programEnd: "2027-01-22" }), buku, { ...buku, programStart: "2027-01-20", programEnd: "2027-01-22" }] });
    expect(d.lines.map((l) => l.recognition)).toEqual(["PROGRAM", "AT_ISSUE", "PROGRAM"]);
    await submitInvoice(fx.staff, d.id);
    const inv = await issueInvoice(fx.finance, d.id);
    expect((await plansOf(inv.id)).map((x) => [x.lineNo, x.recognition, x.start])).toEqual([[1, "PROGRAM", "2027-01-20"], [2, "AT_ISSUE", null], [3, "PROGRAM", "2027-01-20"]]);
  });

  it("bendera dicabut setelah diajukan → persetujuan ditolak (konflik, kembalikan ke staf) tanpa nomor hangus; setelah ditarik & diajukan ulang wajib berperiode", async () => {
    const p = await createProduct(fx.finance, productBody({ revenueRecognition: "AT_ISSUE" }));
    const d = await draft({ lines: [{ productId: p.id, description: "Modul", quantity: 1, unit: "Unit", unitPrice: 150_000, discount: 0, taxConfigId: null }] });
    await submitInvoice(fx.staff, d.id);
    await updateProduct(fx.finance, p.id, productBody({ revenueRecognition: "PROGRAM" }));
    const before = await nextNumber();
    const e = await rejection(issueInvoice(fx.finance, d.id));
    expect(e.code).toBe("CONFLICT");
    expect(e.message).toMatch(/Kembalikan ke staf/);
    expect(await nextNumber()).toBe(before);
    await recallInvoice(fx.staff, d.id);
    expect((await rejection(submitInvoice(fx.staff, d.id))).fieldErrors).toEqual({ "lines.0.programStart": expect.stringMatching(/tidak lagi bertanda/) });
  });
});

describe("pagar database (SQL langsung)", () => {
  async function issued() {
    return issueInvoice(fx.finance, (await draft({ lines: [line({ programStart: "2027-01-20", programEnd: "2027-01-22" })] }, fx.finance)).id);
  }
  const itemOf = async (invoiceId: string) => (await prisma.invoiceItem.findFirstOrThrow({ where: { invoiceId } })).id;
  const insertPlan = (itemId: string, o: { seq?: number; rec?: string; start?: string | null; end?: string | null; eff?: string; reason?: string | null } = {}) => {
    const v = (x: string | null | undefined) => (x === null || x === undefined ? "NULL" : `'${x}'`);
    return sql(`INSERT INTO revenue_recognition_plans (id, "invoiceItemId", seq, recognition, "programStart", "programEnd", "effectiveFrom", reason, "createdById")
      VALUES ('${randomUUID()}', '${itemId}', ${o.seq ?? 2}, '${o.rec ?? "PROGRAM"}', ${v(o.start === undefined ? "2027-02-01" : o.start)}, ${v(o.end === undefined ? "2027-02-05" : o.end)}, '${o.eff ?? S}', ${v(o.reason === undefined ? "Uji SQL langsung" : o.reason)}, '${fx.finance.userId}')`);
  };

  it("kolom periode baris invoice TERBIT tidak dapat diubah (trigger lama invoice_items_guard); CHECK bentuk periode pada draft", async () => {
    const inv = await issued();
    expect(await dbRejection(sql(`UPDATE invoice_items SET "programEnd" = '2027-03-01' WHERE "invoiceId" = '${inv.id}'`))).toMatch(/hanya dapat diubah saat invoice berstatus DRAFT/);
    const d = await draft();
    const item = await itemOf(d.id);
    expect(await dbRejection(sql(`UPDATE invoice_items SET "programStart" = '2027-01-10' WHERE id = '${item}'`))).toMatch(/invoice_items_program_period/);
    expect(await dbRejection(sql(`UPDATE invoice_items SET "programStart" = '2027-01-10', "programEnd" = '2028-01-11' WHERE id = '${item}'`))).toMatch(/invoice_items_program_period/);
    expect(await dbRejection(sql(`UPDATE invoice_items SET "programStart" = '2027-01-10', "programEnd" = '2027-01-11', recognition = 'AT_ISSUE' WHERE id = '${item}'`))).toMatch(/invoice_items_program_period/);
  });

  it("rencana append-only: UPDATE/DELETE ditolak; hanya untuk invoice terbit; seq berurutan; bentuk & alasan dicek; ubah jadwal tidak sebelum mulai buku akrual", async () => {
    const inv = await issued();
    const item = await itemOf(inv.id);
    expect(await dbRejection(sql(`UPDATE revenue_recognition_plans SET "programEnd" = '2027-03-01' WHERE "invoiceItemId" = '${item}'`))).toMatch(/tidak boleh diubah|append-only|tidak dapat diubah/i);
    expect(await dbRejection(sql(`DELETE FROM revenue_recognition_plans WHERE "invoiceItemId" = '${item}'`))).toMatch(/tidak boleh|append-only|tidak dapat/i);
    expect(await dbRejection(insertPlan(item, { seq: 3 }))).toMatch(/Urutan rencana pengakuan harus 2/);
    expect(await dbRejection(insertPlan(item, { rec: "AT_ISSUE" }))).toMatch(/revenue_recognition_plans_shape/);
    expect(await dbRejection(insertPlan(item, { start: "2027-01-01", end: "2028-01-02" }))).toMatch(/revenue_recognition_plans_shape/);
    expect(await dbRejection(insertPlan(item, { reason: "abc" }))).toMatch(/revenue_recognition_plans_reason/);
    expect(await dbRejection(insertPlan(item, { eff: "2026-12-31" }))).toMatch(/sebelum buku akrual dimulai/);
    await insertPlan(item); // sah
    expect((await plansOf(inv.id)).map((p) => p.seq)).toEqual([1, 2]);
    const d = await draft();
    expect(await dbRejection(insertPlan(await itemOf(d.id), { seq: 1, reason: null }))).toMatch(/hanya untuk invoice terbit/);
    await setAccrualStart(null);
    expect(await dbRejection(insertPlan(item, { seq: 3 }))).toMatch(/Buku akrual belum diaktifkan/);
  });

  it("status ISSUED lewat SQL langsung tanpa rencana / tanpa periode ditolak saat COMMIT (trigger tertunda)", async () => {
    const withPeriod = await draft({ lines: [line({ programStart: "2027-01-20", programEnd: "2027-01-22" })] }, fx.finance);
    const noPeriod = await draft({ lines: [line()] }, fx.finance);
    const issueRaw = (id: string, n: string) => prisma.$transaction([
      prisma.$executeRawUnsafe(`UPDATE invoices SET status = 'ISSUED', number = '${n}', "numberScope" = 'ALL', "numberSeq" = ${Number(n)}, "issuedAt" = now(), "issuedById" = '${fx.finance.userId}' WHERE id = '${id}'`),
    ]);
    expect(await dbRejection(issueRaw(withPeriod.id, "90001"))).toMatch(/seq 1\) tidak dibuat/);
    expect(await dbRejection(issueRaw(noPeriod.id, "90002"))).toMatch(/Periode pelaksanaan program wajib diisi/);
    expect((await getInvoice(fx.finance, withPeriod.id)).status).toBe("DRAFT");
  });
});

describe("ubah jadwal program (revenue:reschedule)", () => {
  async function issued(lines = [line({ programStart: "2027-01-20", programEnd: "2027-02-19", unitPrice: 3_100_000, quantity: 1 })], o: Record<string, unknown> = {}) {
    return issueInvoice(fx.finance, (await draft({ lines, ...o }, fx.finance)).id);
  }

  it("jadwal hitung tangan: 3.100.000, program 20 Jan–19 Feb 2027 (31 hari) → 31 Jan 1.200.000 (12 hari) + 19 Feb 1.900.000", async () => {
    const inv = await issued();
    const s = (await getRevenueSchedule(fx.staff, inv.id))!;
    expect(s.accrualStartDate).toBe(S);
    expect(s.rescheduleFrom).toBe(S);
    expect(s.lines[0]!.entries.map((e) => [e.date, e.kind, e.amount])).toEqual([["2027-01-31", "RECOGNIZE", 1_200_000], ["2027-02-19", "RECOGNIZE", 1_900_000]]);
    expect(s.lines[0]!.dpp).toBe(3_100_000);
    expect(s.lines[0]!.recognized + s.lines[0]!.deferred + s.lines[0]!.reduced).toBe(3_100_000);
    expect(s.warnings).toEqual([]);
  });

  it("Finance mengubah jadwal: seq 2 berlaku sejak mulai buku akrual, alasan & audit tercatat, jadwal dihitung ulang; staf FORBIDDEN", async () => {
    const inv = await issued();
    const itemId = inv.lines[0]!.id;
    expect((await rejection(rescheduleInvoice(fx.staff, inv.id, { reason: "Program diundur klien", lines: [{ itemId, programStart: "2027-03-01", programEnd: "2027-03-31" }] }))).code).toBe("FORBIDDEN");
    const s = (await rescheduleInvoice(fx.finance, inv.id, { reason: "Program diundur klien", lines: [{ itemId, programStart: "2027-03-01", programEnd: "2027-03-31" }] }))!;
    expect(await plansOf(inv.id)).toEqual([
      { lineNo: 1, seq: 1, recognition: "PROGRAM", start: "2027-01-20", end: "2027-02-19", effectiveFrom: "2027-01-15", reason: null },
      { lineNo: 1, seq: 2, recognition: "PROGRAM", start: "2027-03-01", end: "2027-03-31", effectiveFrom: S, reason: "Program diundur klien" },
    ]);
    // Rencana baru berlaku sebelum tanggal invoice → menggantikan rencana lama sepenuhnya: seluruhnya diakui 31 Mar.
    expect(s.lines[0]!.entries.map((e) => [e.date, e.amount])).toEqual([["2027-03-31", 3_100_000]]);
    expect(s.lines[0]!.plans.map((p) => p.seq)).toEqual([1, 2]);
    expect(s.lines[0]!.current).toMatchObject({ seq: 2, programStart: "2027-03-01", createdByName: "Finance Uji" });
    const log = await prisma.auditLog.findFirstOrThrow({ where: { action: "invoice.reschedule", entityId: inv.id } });
    expect(log.reason).toBe("Program diundur klien");
    expect(log.before).toEqual([{ lineNo: 1, programStart: "2027-01-20", programEnd: "2027-02-19", seq: 1 }]);
    expect(log.after).toEqual([{ lineNo: 1, programStart: "2027-03-01", programEnd: "2027-03-31", effectiveFrom: S }]);
  });

  it("invoice 2026 dengan program lintas tahun: ubah jadwal berlaku 1 Jan 2027, bagian 2026 tetap; hanya sisa yang disebar ulang", async () => {
    // 3.100.000, terbit 1 Des 2026, program 1 Des 2026–31 Jan 2027 (62 hari): catch-up 1 Des (1 hari) = 50.000; 2–31 Des = ⌊3.050.000 × 30 / 61⌋ = 1.500.000;
    // sisa per 1 Jan 2027 = 1.550.000. Diubah: selesai 28 Feb 2027 → sisa disebar 1 Jan–28 Feb (59 hari): Jan = ⌊1.550.000 × 31 / 59⌋ = 814.406; Feb sisanya 735.594.
    const inv = await issued([line({ programStart: "2026-12-01", programEnd: "2027-01-31", unitPrice: 3_100_000, quantity: 1 })], { invoiceDate: "2026-12-01" });
    const s = (await rescheduleInvoice(fx.finance, inv.id, { reason: "Diperpanjang sebulan", lines: [{ itemId: inv.lines[0]!.id, programStart: "2026-12-01", programEnd: "2027-02-28" }] }))!;
    expect(s.lines[0]!.entries.map((e) => [e.date, e.amount])).toEqual([["2026-12-01", 50_000], ["2026-12-31", 1_500_000], ["2027-01-31", 814_406], ["2027-02-28", 735_594]]);
  });

  it("ditolak: tanpa perubahan, alasan < 5 karakter, periode tidak sah, invoice batal, baris AT_ISSUE, baris tanpa rencana, buku akrual belum aktif", async () => {
    const inv = await issued();
    const itemId = inv.lines[0]!.id;
    const body = (o: Record<string, unknown> = {}) => ({ reason: "Program diundur", lines: [{ itemId, programStart: "2027-03-01", programEnd: "2027-03-31" }], ...o });
    expect((await rejection(rescheduleInvoice(fx.finance, inv.id, body({ lines: [{ itemId, programStart: "2027-01-20", programEnd: "2027-02-19" }] })))).message).toMatch(/Tidak ada perubahan/);
    expect((await rejection(rescheduleInvoice(fx.finance, inv.id, body({ reason: "ok" })))).code).toBe("VALIDATION");
    expect((await rejection(rescheduleInvoice(fx.finance, inv.id, body({ lines: [{ itemId, programStart: "2027-03-31", programEnd: "2027-03-01" }] })))).fieldErrors).toEqual({ "lines.0.programEnd": "Tanggal selesai tidak boleh sebelum tanggal mulai" });
    expect((await rejection(rescheduleInvoice(fx.finance, inv.id, body({ lines: [{ itemId: randomUUID(), programStart: "2027-03-01", programEnd: "2027-03-31" }] })))).code).toBe("VALIDATION");

    const p = await createProduct(fx.finance, productBody({ revenueRecognition: "AT_ISSUE" }));
    const buku = await issued([{ productId: p.id, description: "Modul", quantity: 1, unit: "Unit", unitPrice: 150_000, discount: 0, taxConfigId: null }]);
    expect((await rejection(rescheduleInvoice(fx.finance, buku.id, body({ lines: [{ itemId: buku.lines[0]!.id, programStart: "2027-03-01", programEnd: "2027-03-31" }] })))).message).toMatch(/bukan program/);
    const old = await issued([line()], { invoiceDate: "2026-12-10" });
    expect((await rejection(rescheduleInvoice(fx.finance, old.id, body({ lines: [{ itemId: old.lines[0]!.id, programStart: "2027-03-01", programEnd: "2027-03-31" }] })))).message).toMatch(/inventarisasi/);

    await cancelInvoice(fx.finance, inv.id, { reason: "Program batal" });
    expect((await rejection(rescheduleInvoice(fx.finance, inv.id, body()))).message).toMatch(/dibatalkan/);
    const inv2 = await issued();
    await setAccrualStart(null);
    expect((await rejection(rescheduleInvoice(fx.finance, inv2.id, body({ lines: [{ itemId: inv2.lines[0]!.id, programStart: "2027-03-01", programEnd: "2027-03-31" }] })))).message).toMatch(/belum diaktifkan/);
    expect(await getRevenueSchedule(fx.finance, inv2.id)).toBeNull();
  });

  it("panel jadwal: draft → null; invoice 2026 tanpa periode → peringatan inventarisasi; staf lain melihat (finance:view)", async () => {
    const d = await draft({ lines: [line({ programStart: "2027-01-20", programEnd: "2027-01-22" })] });
    expect(await getRevenueSchedule(fx.staff, d.id)).toBeNull();
    const old = await issueInvoice(fx.finance, (await draft({ invoiceDate: "2026-12-10", lines: [line()] }, fx.finance)).id);
    const s = (await getRevenueSchedule(fx.staff2, old.id))!;
    expect(s.warnings[0]).toMatch(/inventarisasi/);
    expect(s.lines[0]!.current).toBeNull();
    expect((await rejection(getRevenueSchedule(fx.staff, randomUUID()))).code).toBe("NOT_FOUND");
  });
});
