import { describe, expect, it } from "vitest";
import { Prisma } from "@prisma/client";
import { AppError } from "@/server/errors";
import { decideProgramPeriod, translateKnownError } from "@/server/services/participant-payments";

/**
 * `translateKnownError`: pesan trigger/guard database yang kalah balapan dengan pra-cek diterjemahkan menjadi galat bisnis ber-reason (bukan 500 yang diulang
 * web tanpa akhir). String di bawah SALINAN PERSIS dari migrasi (`RAISE EXCEPTION`), dengan nilai contoh pada tempat `%`. Berlaku untuk galat Prisma mentah
 * maupun AppError lapisan layanan.
 */
const raw = (message: string) => new Prisma.PrismaClientUnknownRequestError(message, { clientVersion: "test" });
const reasonOf = (e: AppError | null) => e?.extra?.reason ?? null;

// prisma/migrations/20261026104000_books_lock, 20261027020000_invoice_issue_lock
const CASH_CLOSED = "Buku sudah ditutup sampai 2026-12-17: transaksi bertanggal 2026-12-17 ditolak (koreksi lewat pembalikan bertanggal hari ini)";
const ISSUE_CLOSED = "Buku sudah ditutup sampai 2026-11-30: invoice bertanggal 2026-11-10 tidak dapat diterbitkan";
// prisma/migrations/20261214000000_accrual_period_close (accrual_freeze_guard)
const ACCRUAL_CLOSED = "Buku akrual sudah ditutup sampai 2026-11-30: jadwal pengakuan pendapatan yang berlaku bertanggal 2026-11-10 ditolak (angka periode akrual itu sudah dibekukan)";
// prisma/migrations/20261213000000_accrual_opening (accrual_opening_frozen)
const OPENING_LOCKED = "Saldo awal akrual sudah dikunci: periode program invoice sebelum 2026-11-05 tidak dapat diubah (buka kunci saldo awal akrual dulu)";
// prisma/migrations/20261209000000_credit_note_fixes (trg_payments_credit_notes)
const CREDIT_OVER = "Nota kredit: pembayaran melebihi sisa tagihan setelah nota kredit (dibayar 1000100 + nota kredit 2250000 > total 3250000)";
// prisma/migrations/20261207000000_revenue_recognition_plans (invoices_recognition_plans)
const PERIOD_REQUIRED = "Periode pelaksanaan program wajib diisi untuk invoice bertanggal mulai 2026-11-05 (baris 1)";

describe("translateKnownError — galat Prisma mentah (teks trigger)", () => {
  it("buku KAS ditutup (pesan books_lock / invoice_issue_lock) → 409 BOOKS_CLOSED dengan tanggal dari pesan", () => {
    for (const m of [CASH_CLOSED, ISSUE_CLOSED]) {
      const t = translateKnownError(raw(m));
      expect(t, m).toBeInstanceOf(AppError);
      expect(t).toMatchObject({ code: "CONFLICT", status: 409, extra: { reason: "BOOKS_CLOSED" } });
    }
    expect(translateKnownError(raw(CASH_CLOSED))!.message).toMatch(/^Buku sudah ditutup sampai 2026-12-17:/);
  });

  it("buku AKRUAL ditutup (accrual_freeze_guard) → 409 BOOKS_CLOSED (tidak ada alasan ACCRUAL_PERIOD_CLOSED terpisah)", () => {
    const t = translateKnownError(raw(ACCRUAL_CLOSED))!;
    expect(t).toMatchObject({ code: "CONFLICT", status: 409, extra: { reason: "BOOKS_CLOSED" } });
    expect(t.message).toMatch(/^Buku akrual sudah ditutup sampai 2026-11-30:/);
  });

  it("saldo awal akrual terkunci (accrual_opening_frozen) → 409 BOOKS_CLOSED", () => {
    expect(translateKnownError(raw(OPENING_LOCKED))).toMatchObject({ code: "CONFLICT", extra: { reason: "BOOKS_CLOSED" } });
  });

  it("pembayaran melebihi sisa setelah nota kredit (payments_credit_notes) → 409 SETTLED_BY_CREDIT_NOTE", () => {
    expect(translateKnownError(raw(CREDIT_OVER))).toMatchObject({ code: "CONFLICT", status: 409, extra: { reason: "SETTLED_BY_CREDIT_NOTE" } });
  });

  it("periode wajib (invoices_recognition_plans) → 422 PROGRAM_PERIOD_REQUIRED dengan fieldErrors scheduleStart", () => {
    const t = translateKnownError(raw(PERIOD_REQUIRED))!;
    expect(t).toMatchObject({ code: "VALIDATION", status: 422, extra: { reason: "PROGRAM_PERIOD_REQUIRED" }, fieldErrors: { "registration.program.scheduleStart": expect.any(String) } });
  });

  it("pesan terbungkus teks driver (pesan Prisma memuat teks trigger di tengah) tetap dikenali; galat lain/ non-Error → null (dilempar apa adanya)", () => {
    expect(reasonOf(translateKnownError(new Error(`Invalid \`prisma.payment.create()\` invocation: ERROR: ${CREDIT_OVER}`)))).toBe("SETTLED_BY_CREDIT_NOTE");
    expect(reasonOf(translateKnownError(new Error(`ERROR: ${ACCRUAL_CLOSED}`)))).toBe("BOOKS_CLOSED");
    for (const e of [new Error("koneksi putus"), raw("Foreign key constraint failed"), "teks biasa", null, undefined, 42, {}]) expect(translateKnownError(e)).toBeNull();
  });
});

describe("translateKnownError — AppError lapisan layanan (tanpa reason)", () => {
  it("assertBooksOpen (pesan panjang, tanggal 'd MMMM yyyy') dan assertAccrualPeriodOpen → BOOKS_CLOSED dengan pesan asli dipertahankan", () => {
    const cash = new AppError("VALIDATION", "Buku sudah ditutup sampai 17 Desember 2026: invoice bertanggal 17 Desember 2026 tidak dapat diterbitkan.");
    const accrual = new AppError("VALIDATION", "Buku akrual sudah ditutup sampai 30 November 2026: jadwal bertanggal 10 November 2026 tidak dapat dicatat.");
    expect(translateKnownError(cash)).toMatchObject({ code: "CONFLICT", message: cash.message, extra: { reason: "BOOKS_CLOSED" } });
    expect(translateKnownError(accrual)).toMatchObject({ code: "CONFLICT", message: accrual.message, extra: { reason: "BOOKS_CLOSED" } });
  });

  it("AppError yang SUDAH ber-reason tidak disentuh; AppError tanpa pola → null", () => {
    expect(translateKnownError(new AppError("VALIDATION", CASH_CLOSED, undefined, { reason: "PRICE_MISMATCH" }))).toBeNull();
    expect(translateKnownError(new AppError("VALIDATION", "Total berubah"))).toBeNull();
    expect(translateKnownError(new AppError("CONFLICT", "Invoice sudah dibatalkan."))).toBeNull();
  });
});

describe("decideProgramPeriod — tabel keputusan (fungsi murni)", () => {
  const S = "2027-01-01";
  const dec = (invoiceDate: string, accrualStartDate: string | null, start: string | null | undefined, end: string | null | undefined, atIssueProduct = false) =>
    decideProgramPeriod({ invoiceDate, accrualStartDate, scheduleStart: start, scheduleEnd: end, atIssueProduct });
  const reject = (fn: () => unknown) => { try { fn(); } catch (e) { return e as AppError; } throw new Error("seharusnya ditolak"); };

  it("1: S kosong → tanpa periode (apa pun jadwalnya, termasuk rusak)", () => {
    expect(dec("2027-02-01", null, "2027-03-01", "2027-02-01")).toEqual({ programStart: null, programEnd: null, source: "none" });
    expect(dec("2027-02-01", null, undefined, undefined, true)).toEqual({ programStart: null, programEnd: null, source: "AT_ISSUE" });
  });

  it("2: tanggal invoice < S → petakan hanya bila sah DAN selesai ≥ S; selain itu tanpa periode; tidak pernah melempar", () => {
    expect(dec("2026-12-20", S, "2027-02-15", "2027-02-19")).toEqual({ programStart: "2027-02-15", programEnd: "2027-02-19", source: "web" });
    expect(dec("2026-12-20", S, "2026-12-25", "2027-01-01")).toMatchObject({ source: "web" }); // selesai tepat = S
    for (const [a, b] of [["2026-12-01", "2026-12-31"], [undefined, undefined], ["2027-02-15", undefined], ["2027-02-19", "2027-02-15"], ["2027-01-01", "2028-01-02"]] as const) {
      expect(dec("2026-12-20", S, a, b), `${a}..${b}`).toEqual({ programStart: null, programEnd: null, source: "none" });
    }
  });

  it("3: tanggal invoice ≥ S → jadwal sah dipetakan (menang atas AT_ISSUE); tanpa jadwal + AT_ISSUE → AT_ISSUE; selain itu REQUIRED/INVALID", () => {
    expect(dec("2027-01-10", S, "2027-02-15", "2027-02-19")).toMatchObject({ source: "web" });
    expect(dec("2027-01-10", S, "2027-02-15", "2027-02-19", true)).toMatchObject({ source: "web" });
    expect(dec("2027-01-10", S, "2027-01-01", "2028-01-01")).toMatchObject({ source: "web" }); // tepat 366 hari
    expect(dec("2027-03-01", S, "2027-02-15", "2027-02-19")).toMatchObject({ source: "web" }); // sudah selesai saat dibayar: catch-up
    for (const [a, b] of [[undefined, undefined], [null, null], ["2027-02-15", undefined], [undefined, "2027-02-19"], ["2027-01-01", "2028-01-02"], ["2027-01-01", "2030-01-01"]] as const) {
      expect(reasonOf(reject(() => dec("2027-01-10", S, a, b))), `${a}..${b}`).toBe("PROGRAM_PERIOD_REQUIRED");
      expect(dec("2027-01-10", S, a, b, true), `${a}..${b} AT_ISSUE`).toEqual({ programStart: null, programEnd: null, source: "AT_ISSUE" });
    }
    const inv = reject(() => dec("2027-01-10", S, "2027-02-19", "2027-02-15"));
    expect(reasonOf(inv)).toBe("PROGRAM_PERIOD_INVALID");
    expect(inv.fieldErrors).toEqual({ "registration.program.scheduleEnd": "Tanggal selesai sebelum tanggal mulai" });
    expect(dec("2027-01-10", S, "2027-02-19", "2027-02-15", true).source).toBe("AT_ISSUE"); // 3b mendahului 3c
    expect(reject(() => dec("2027-01-10", S, undefined, undefined)).fieldErrors).toEqual({ "registration.program.scheduleStart": "Jadwal pelaksanaan program wajib dan harus lengkap" });
  });

  it("batas S: tanggal invoice = S termasuk era akrual (≥ S), S − 1 hari termasuk era kas", () => {
    expect(reasonOf(reject(() => dec(S, S, undefined, undefined)))).toBe("PROGRAM_PERIOD_REQUIRED");
    expect(dec("2026-12-31", S, undefined, undefined)).toMatchObject({ source: "none" });
  });
});
