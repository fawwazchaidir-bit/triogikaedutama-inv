import { describe, expect, it } from "vitest";
import {
  CLEARING_ENTRY_CATEGORY, CLEARING_IN_CODE, CLEARING_OPENING_LOCKED, CLEARING_OUT_CODE, CLEARING_PAYMENT_NOT_WEB,
  clearingEntryViolation, clearingOpeningChanges, clearingOpeningViolation, clearingPaymentViolation, isClearingEntryAllowed, isClearingPaymentAllowed,
  type ClearingPaymentChannel,
} from "@/lib/integration/clearing-fence";
import { EXCEPTION_REASON_IDS, isExceptionReason } from "@/lib/integration/exception-reasons";
import { formatRupiah } from "@/lib/finance/money";

/**
 * R7-G3 (keputusan CEO #145): keputusan MURNI pagar akun penampung payment gateway — tanpa basis data. Pemasangan, penguncian, dan balapan diuji di
 * `tests/integration/integration-clearing-fence.test.ts`; di sini seluruh tabel keputusan, bentuk galat, dan pesan dikunci agar mutan pada fungsi murni mati lewat assertion.
 *   (a) entri kas manual: HANYA uang MASUK 4-2100 atau uang KELUAR 6-1800 (selisih pencairan, #109);
 *   (b) pembayaran invoice manual: HANYA invoice asal website (`externalSource` terisi, #143);
 *   (c) saldo awal dan tanggal saldo awal tidak dapat diubah (nilai SAMA bukan perubahan);
 *   (R7-H1, keputusan CEO #155, melengkapi #145) refund yang dibayar KELUAR dari akun penampung: HANYA invoice asal website — jalur "REFUND" pada fungsi keputusan yang sama dengan (b).
 */
const R = (n: number) => formatRupiah(n, "PLAIN"); // pemisah rupiah mengikuti pemformat resmi (bukan teks tulis tangan)
const ACCT = { id: "11111111-1111-4111-8111-111111111111", name: "Midtrans (dalam penyelesaian)" };

describe("(a) isClearingEntryAllowed — tabel keputusan lengkap arah × kategori", () => {
  const CODES = ["4-2100", "6-1800", "4-2200", "4-1100", "4-1900", "5-1100", "6-1200", "6-1700", "6-1900", "3-1100", "3-1200", "2-1210", "2-1230", "2-2100", "1-1100", "1-1200", "4-210", "4-21000", "6-180", "", " 4-2100", "4-2100 "];
  it.each(CODES.flatMap((code) => (["IN", "OUT"] as const).map((direction) => [code, direction] as const)))("%j %s", (code, direction) => {
    const expected = (direction === "IN" && code === "4-2100") || (direction === "OUT" && code === "6-1800");
    expect(isClearingEntryAllowed({ direction, code })).toBe(expected);
  });

  it("kode selisih pencairan = 4-2100 (masuk, lebih) dan 6-1800 (keluar, kurang) persis (#109)", () => {
    expect(CLEARING_IN_CODE).toBe("4-2100");
    expect(CLEARING_OUT_CODE).toBe("6-1800");
    expect(isClearingEntryAllowed({ direction: "IN", code: CLEARING_IN_CODE })).toBe(true);
    expect(isClearingEntryAllowed({ direction: "OUT", code: CLEARING_OUT_CODE })).toBe(true);
    expect(isClearingEntryAllowed({ direction: "IN", code: CLEARING_OUT_CODE })).toBe(false); // arah sebaliknya
    expect(isClearingEntryAllowed({ direction: "OUT", code: CLEARING_IN_CODE })).toBe(false);
  });
});

describe("(a) clearingEntryViolation — bentuk galat", () => {
  const v = (direction: "IN" | "OUT", code: string, name = "Nama kategori") => clearingEntryViolation({ account: ACCT, direction, counter: { code, name } });

  it("yang diizinkan → null", () => {
    expect(v("IN", "4-2100")).toBeNull();
    expect(v("OUT", "6-1800")).toBeNull();
  });

  it("kategori biasa: alasan baku, kolom kategori + akun (tanpa arah), extra lengkap", () => {
    const x = v("OUT", "6-1200", "Sewa Kantor")!;
    expect(x.reason).toBe("CLEARING_ACCOUNT_ENTRY_CATEGORY");
    expect(x.reason).toBe(CLEARING_ENTRY_CATEGORY);
    expect(Object.keys(x.fieldErrors).sort()).toEqual(["cashAccountId", "counterAccountId"]);
    expect(x.extra).toEqual({
      account: ACCT, direction: "OUT", category: { code: "6-1200", name: "Sewa Kantor" },
      allowed: [{ direction: "IN", code: "4-2100" }, { direction: "OUT", code: "6-1800" }],
    });
  });

  it("arah SEBALIKNYA pada kategori selisih menambah kolom arah (4-2100 hanya masuk, 6-1800 hanya keluar)", () => {
    const a = v("OUT", "4-2100")!;
    expect(Object.keys(a.fieldErrors).sort()).toEqual(["cashAccountId", "counterAccountId", "direction"]);
    expect(a.fieldErrors.direction).toContain("4-2100 hanya untuk uang masuk");
    const b = v("IN", "6-1800")!;
    expect(Object.keys(b.fieldErrors).sort()).toEqual(["cashAccountId", "counterAccountId", "direction"]);
    expect(b.fieldErrors.direction).toContain("6-1800 hanya untuk uang keluar");
    for (const x of [a, b]) expect(x.fieldErrors.direction).toContain("#145");
  });

  it("pesan MANDIRI: akun penampung, arah + kategori yang ditolak, aturan (#108/#109/#145), jalan keluar", () => {
    const x = v("IN", "4-2200", "Pendapatan Bunga")!;
    for (const part of [`Akun "${ACCT.name}"`, "akun penampung payment gateway", "#108", "#109", "#145", "uang MASUK berkategori 4-2100", "uang KELUAR berkategori 6-1800", "uang masuk berkategori 4-2200 (Pendapatan Bunga)", "akun kas/bank lain", "Transfer antar akun"]) {
      expect(x.message, part).toContain(part);
    }
    expect(v("OUT", "5-1100")!.message).toContain("uang keluar berkategori 5-1100");
    for (const f of ["counterAccountId", "cashAccountId"]) {
      expect(x.fieldErrors[f], f).toContain("#145");
      expect(x.fieldErrors[f], f).toContain(`"${ACCT.name}"`); // menyebut nama akun
    }
    expect(x.fieldErrors.counterAccountId).toContain("4-2100");
    expect(x.fieldErrors.counterAccountId).toContain("6-1800");
    expect(x.fieldErrors.cashAccountId).toContain("Transfer");
  });
});

describe("(b) pembayaran invoice manual", () => {
  it.each([[null, false], [undefined, false], ["", false], ["web-utama", true], ["x", true]] as const)("isClearingPaymentAllowed(externalSource=%j) → %s", (externalSource, expected) => {
    expect(isClearingPaymentAllowed({ externalSource })).toBe(expected);
  });

  const v = (channel: ClearingPaymentChannel, over: { number?: string | null; externalSource?: string | null } = {}) =>
    clearingPaymentViolation({ account: ACCT, invoice: { id: "inv-1", number: over.number === undefined ? "00455" : over.number, externalSource: over.externalSource === undefined ? null : over.externalSource }, channel });

  it("invoice asal website → null untuk semua jalur", () => {
    for (const channel of ["PAYMENT", "DOWN_PAYMENT", "ALLOCATION", "REFUND"] as const) expect(v(channel, { externalSource: "web-utama" }), channel).toBeNull();
  });

  it.each([["PAYMENT", "cashAccountId"], ["ALLOCATION", "accountId"]] as const)("invoice lokal, jalur %s: alasan baku + galat pada kolom %s SAJA", (channel, field) => {
    const x = v(channel)!;
    expect(x.reason).toBe("CLEARING_ACCOUNT_PAYMENT_NOT_WEB");
    expect(x.reason).toBe(CLEARING_PAYMENT_NOT_WEB);
    expect(Object.keys(x.fieldErrors)).toEqual([field]);
    expect(x.fieldErrors[field]).toContain("#145");
    expect(x.fieldErrors[field]).toContain("rekening bank");
    expect(x.extra).toEqual({ account: ACCT, channel, invoice: { id: "inv-1", number: "00455", externalSource: null } });
  });

  // Temuan peninjau R7-G3: galat DP muncul di dialog "Ajukan untuk verifikasi?" / "Setujui & terbitkan invoice?" (invoice-actions.tsx) yang TIDAK memiliki kolom dpCashAccountId, dan
  // `fail()` di sana mengosongkan Notice atas begitu ada galat kolom → dialog diam saja. Jadi galat DP TIDAK memakai galat kolom: `message` mandiri-lah yang tampil (Notice dialog + toast formulir).
  it("invoice lokal, jalur DOWN_PAYMENT: alasan baku, TANPA galat kolom (dialog Ajukan/Setujui tidak punya kolom DP; message yang tampil), extra tetap lengkap", () => {
    const x = v("DOWN_PAYMENT")!;
    expect(x.reason).toBe(CLEARING_PAYMENT_NOT_WEB);
    expect(x.fieldErrors, "galat kolom akan membuat Notice dialog kosong dan pesan tak terlihat").toEqual({});
    expect(x.extra).toEqual({ account: ACCT, channel: "DOWN_PAYMENT", invoice: { id: "inv-1", number: "00455", externalSource: null } });
  });

  it("pesan MANDIRI per jalur: akun penampung, asal invoice, aturan (#108/#143/#145), jalan keluar", () => {
    for (const part of [`Akun "${ACCT.name}"`, "akun penampung payment gateway", "#108", "#143", "#145", "asal website", "invoice 00455 dibuat di sistem ini", "rekening bank", "bukan akun penampung", "pembayaran manual hanya"]) {
      expect(v("PAYMENT")!.message, part).toContain(part);
    }
    expect(v("DOWN_PAYMENT")!.message).toContain("Down Payment (DP) yang dibukukan saat invoice diterbitkan");
    expect(v("ALLOCATION")!.message).toContain("pengaitan pembayaran lama ke akun");
  });

  it("pesan DP berdiri sendiri (satu-satunya yang tampil): nama akun, aturan, jalan keluar di draft — staf Edit draft, Finance Manager Kembalikan ke staff; jalur lain tidak membawa petunjuk draft", () => {
    const m = v("DOWN_PAYMENT")!.message;
    for (const part of [`Akun "${ACCT.name}"`, "#108", "#143", "#145", "rekening bank", "akun penerima DP", "Edit draft", "Kembalikan ke staff"]) expect(m, part).toContain(part);
    for (const channel of ["PAYMENT", "ALLOCATION"] as const) expect(v(channel)!.message, channel).not.toContain("Kembalikan ke staff");
  });

  it("invoice tanpa nomor (draft pada DP saat diajukan) disebut 'invoice ini'", () => {
    const x = v("DOWN_PAYMENT", { number: null })!;
    expect(x.message).toContain("invoice ini dibuat di sistem ini");
    expect(x.message).not.toContain("invoice null");
    expect((x.extra as { invoice: { number: null } }).invoice.number).toBeNull();
  });
});

describe("refund dibayar keluar dari akun penampung (R7-H1; keputusan CEO #155, melengkapi #145)", () => {
  const BANK = { id: "22222222-2222-4222-8222-222222222222", name: "BCA Operasional" };
  const inv = (over: { number?: string | null; externalSource?: string | null } = {}) =>
    ({ id: "inv-9", number: over.number === undefined ? "00901" : over.number, externalSource: over.externalSource === undefined ? null : over.externalSource });
  const r = (over: { number?: string | null; externalSource?: string | null } = {}, origin?: { id: string; name: string } | null) =>
    clearingPaymentViolation({ account: ACCT, invoice: inv(over), channel: "REFUND", origin });

  it("invoice asal website → null (refund peserta web yang dipotong Midtrans tetap boleh), juga dengan akun asal diberikan", () => {
    expect(r({ externalSource: "web-utama" })).toBeNull();
    expect(r({ externalSource: "web-utama" }, BANK)).toBeNull();
    expect(r({ externalSource: "x" })).toBeNull();
  });

  it.each([[null], [undefined], [""]] as const)("invoice lokal (externalSource=%j) → ditolak dengan alasan baku yang SAMA dengan pagar (b)", (externalSource) => {
    const x = r({ externalSource: externalSource as string | null | undefined })!;
    expect(x).not.toBeNull();
    expect(x.reason).toBe(CLEARING_PAYMENT_NOT_WEB);
    expect(x.reason).toBe("CLEARING_ACCOUNT_PAYMENT_NOT_WEB");
  });

  it("galat KOLOM hanya `cashAccountId` (kolom \"Dibayar dari\" pada dialog refund), mandiri: menyebut akun penampung, #155, #145, dan jalan keluar", () => {
    const x = r({}, BANK)!;
    expect(Object.keys(x.fieldErrors)).toEqual(["cashAccountId"]);
    for (const part of [`"${ACCT.name}"`, "akun penampung payment gateway", "#155", "#145", `"${BANK.name}"`, "benar-benar mengeluarkan uang"]) expect(x.fieldErrors.cashAccountId, part).toContain(part);
    expect(x.fieldErrors.cashAccountId!.length).toBeGreaterThan(80);
  });

  it("pesan MANDIRI: akun penampung, aturan refund, asal invoice, #108/#155/#145, dan petunjuk mengarah ke akun asal pembayaran", () => {
    const m = r({}, BANK)!.message;
    for (const part of [`Akun "${ACCT.name}"`, "akun penampung payment gateway", "#108", "keputusan CEO #155", "keputusan CEO #145", "refund yang dibayar KELUAR", "invoice asal website", "Midtrans", "invoice 00901 dibuat di sistem ini",
      `akun asal pembayaran ("${BANK.name}")`, "bukan dari akun penampung"]) expect(m, part).toContain(part);
  });

  it("tanpa akun asal (null/undefined), atau akun asal = akun penampung itu sendiri: petunjuk umum tanpa nama akun asal (tidak mengarahkan ke akun penampung)", () => {
    for (const origin of [null, undefined, ACCT]) {
      const x = r({}, origin)!;
      expect(x.message, String(origin?.name)).not.toContain("akun asal pembayaran (");
      expect(x.message).toContain("akun tempat pembayaran asal diterima");
      expect(x.fieldErrors.cashAccountId).not.toContain("akun asal pembayaran (");
      expect((x.extra as { origin: unknown }).origin).toBeNull();
    }
  });

  it("extra lengkap dan stabil: akun penampung, jalur REFUND, invoice (id, nomor, asal), dan akun asal bila ada", () => {
    expect(r({}, BANK)!.extra).toEqual({ account: ACCT, channel: "REFUND", invoice: { id: "inv-9", number: "00901", externalSource: null }, origin: BANK });
    expect(r({ number: null })!.extra).toEqual({ account: ACCT, channel: "REFUND", invoice: { id: "inv-9", number: null, externalSource: null }, origin: null });
    expect(r({ number: null })!.message).toContain("invoice ini dibuat di sistem ini");
  });

  it("pesan refund TIDAK memakai redaksi pembayaran masuk (jalur lain tak berubah): tidak ada 'rekening bank tempat uang benar-benar masuk'", () => {
    expect(r({}, BANK)!.message).not.toContain("pembayaran manual hanya");
    expect(r({}, BANK)!.fieldErrors.cashAccountId).not.toContain("tempat uang benar-benar masuk");
    expect(clearingPaymentViolation({ account: ACCT, invoice: inv(), channel: "PAYMENT" })!.fieldErrors.cashAccountId).toContain("tempat uang benar-benar masuk");
  });
});

describe("(c) saldo awal dan tanggal saldo awal", () => {
  const cur = { openingBalance: 0n, openingDate: "2026-10-01" };

  it.each([
    ["tanpa kiriman", {}, []],
    ["saldo sama", { openingBalance: 0n }, []],
    ["tanggal sama", { openingDate: "2026-10-01" }, []],
    ["keduanya sama", { openingBalance: 0n, openingDate: "2026-10-01" }, []],
    ["saldo beda", { openingBalance: 1n }, ["openingBalance"]],
    ["saldo negatif", { openingBalance: -1n }, ["openingBalance"]],
    ["tanggal beda (sehari)", { openingDate: "2026-10-02" }, ["openingDate"]],
    ["tanggal beda (lebih awal)", { openingDate: "2026-09-30" }, ["openingDate"]],
    ["saldo beda, tanggal sama", { openingBalance: 5_000_000n, openingDate: "2026-10-01" }, ["openingBalance"]],
    ["saldo sama, tanggal beda", { openingBalance: 0n, openingDate: "2026-10-02" }, ["openingDate"]],
    ["keduanya beda", { openingBalance: 5_000_000n, openingDate: "2026-10-02" }, ["openingBalance", "openingDate"]],
  ] as const)("clearingOpeningChanges: %s", (_name, next, expected) => {
    expect(clearingOpeningChanges({ current: cur, next })).toEqual(expected);
  });

  it("saldo tersimpan ≠ 0 (data warisan): mengirim nilai yang sama bukan perubahan; nilai lain adalah perubahan", () => {
    const c = { openingBalance: 7_500_000n, openingDate: "2026-10-01" };
    expect(clearingOpeningChanges({ current: c, next: { openingBalance: 7_500_000n } })).toEqual([]);
    expect(clearingOpeningChanges({ current: c, next: { openingBalance: 0n } })).toEqual(["openingBalance"]);
  });

  it("clearingOpeningViolation: null bila tidak ada perubahan", () => {
    expect(clearingOpeningViolation({ account: ACCT, current: cur, next: { openingBalance: 0n, openingDate: "2026-10-01" } })).toBeNull();
  });

  it("hanya kolom yang DIUBAH yang bergalat; alasan baku; extra memuat nilai lama dan yang diminta", () => {
    const a = clearingOpeningViolation({ account: ACCT, current: cur, next: { openingBalance: 5_000_000n, openingDate: "2026-10-01" } })!;
    expect(a.reason).toBe("CLEARING_ACCOUNT_OPENING_LOCKED");
    expect(a.reason).toBe(CLEARING_OPENING_LOCKED);
    expect(Object.keys(a.fieldErrors)).toEqual(["openingBalance"]);
    expect(a.extra).toEqual({ account: ACCT, changed: ["openingBalance"], current: { openingBalance: 0, openingDate: "2026-10-01" }, requested: { openingBalance: 5_000_000, openingDate: "2026-10-01" } });
    const b = clearingOpeningViolation({ account: ACCT, current: cur, next: { openingDate: "2026-09-01" } })!;
    expect(Object.keys(b.fieldErrors)).toEqual(["openingDate"]);
    expect(b.extra).toMatchObject({ changed: ["openingDate"], requested: { openingBalance: null, openingDate: "2026-09-01" } });
    const c = clearingOpeningViolation({ account: ACCT, current: cur, next: { openingBalance: 1n, openingDate: "2026-09-01" } })!;
    expect(Object.keys(c.fieldErrors).sort()).toEqual(["openingBalance", "openingDate"]);
  });

  it("pesan MANDIRI: akun penampung, aturan (#108/#145), nilai lama → baru, yang masih boleh, dan jalan keluar", () => {
    const x = clearingOpeningViolation({ account: ACCT, current: cur, next: { openingBalance: 5_000_000n, openingDate: "2026-09-01" } })!;
    for (const part of [`Akun "${ACCT.name}"`, "akun penampung payment gateway", "#108", "#145", `saldo awal ${R(0)} → ${R(5_000_000)}`, "tanggal saldo awal 2026-10-01 → 2026-09-01", "nama, catatan, default, atau status aktif tetap boleh", "Administrator", "mencabut penanda"]) {
      expect(x.message, part).toContain(part);
    }
    expect(x.fieldErrors.openingBalance).toContain(`Kembalikan ke ${R(0)}`);
    expect(x.fieldErrors.openingDate).toContain("Kembalikan ke 2026-10-01");
    for (const f of Object.values(x.fieldErrors)) { expect(f).toContain("#145"); expect(f).toMatch(/akun penampung payment gateway/i); }
    // hanya kolom yang berubah yang disebut pada pesan
    const only = clearingOpeningViolation({ account: ACCT, current: cur, next: { openingBalance: 9n } })!;
    expect(only.message).toContain(`saldo awal ${R(0)} → ${R(9)}`);
    expect(only.message).not.toContain("tanggal saldo awal 2026");
  });
});

describe("kode alasan", () => {
  it("tiga kode baku, berbeda satu sama lain, dan BUKAN salah satu dari 18 kode alasan kotak Pengecualian integrasi", () => {
    const codes = [CLEARING_ENTRY_CATEGORY, CLEARING_PAYMENT_NOT_WEB, CLEARING_OPENING_LOCKED];
    expect(codes).toEqual(["CLEARING_ACCOUNT_ENTRY_CATEGORY", "CLEARING_ACCOUNT_PAYMENT_NOT_WEB", "CLEARING_ACCOUNT_OPENING_LOCKED"]);
    expect(new Set(codes).size).toBe(3);
    for (const c of codes) expect(isExceptionReason(c), c).toBe(false);
    expect(EXCEPTION_REASON_IDS).toHaveLength(18);
  });
});
