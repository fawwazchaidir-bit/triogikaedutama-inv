import { describe, expect, it } from "vitest";
import { apiClientCreateSchema, apiClientUpdateSchema } from "@/lib/integration/client-schema";
import { SCOPE_IDS } from "@/lib/integration/scopes";

/** Skema masukan kredensial integrasi: pembuatan memakai nilai bawaan, pembaruan PARSIAL tidak boleh menerapkannya (bug lama `.partial()` + `.default()`). */
const UUID = "0b7f2c1e-3a45-4c0e-9d3b-0f6a7e1b2c3d";

describe("apiClientUpdateSchema (PATCH parsial)", () => {
  it("hanya field yang dikirim yang muncul — tanpa nilai bawaan siluman untuk allowedIps/rateLimitPerMinute/akun/go-live", () => {
    expect(apiClientUpdateSchema.parse({ name: "Nama baru" })).toEqual({ name: "Nama baru" });
    expect(apiClientUpdateSchema.parse({})).toEqual({});
    expect(apiClientUpdateSchema.parse({ rateLimitPerMinute: "60" })).toEqual({ rateLimitPerMinute: 60 });
  });

  it("akun & go-live: undefined = tidak berubah, null = hapus, nilai valid lolos", () => {
    expect(Object.keys(apiClientUpdateSchema.parse({ name: "Nama baru" }))).not.toContain("goLiveDate");
    expect(apiClientUpdateSchema.parse({ receivingCashAccountId: null, goLiveDate: null })).toEqual({ receivingCashAccountId: null, goLiveDate: null });
    expect(apiClientUpdateSchema.parse({ receivingCashAccountId: UUID, goLiveDate: "2026-12-20" })).toEqual({ receivingCashAccountId: UUID, goLiveDate: "2026-12-20" });
  });

  it("menolak: uuid rusak, tanggal tidak ada di kalender, format salah, tahun di luar jangkauan, string kosong", () => {
    for (const bad of [{ receivingCashAccountId: "x" }, { receivingCashAccountId: "" }, { goLiveDate: "2026-02-30" }, { goLiveDate: "20/12/2026" }, { goLiveDate: "1999-12-31" }, { goLiveDate: "2101-01-01" }, { goLiveDate: "" }]) {
      expect(apiClientUpdateSchema.safeParse(bad).success, JSON.stringify(bad)).toBe(false);
    }
  });

  it("[R7-C6] invoiceTermDays: undefined = tidak berubah, null = hapus (ikut bawaan perusahaan), 0 dan 365 sah; bukan coerce (null tidak menjadi 0)", () => {
    expect(Object.keys(apiClientUpdateSchema.parse({ name: "Nama baru" }))).not.toContain("invoiceTermDays");
    expect(apiClientUpdateSchema.parse({ invoiceTermDays: null })).toEqual({ invoiceTermDays: null });
    expect(apiClientUpdateSchema.parse({ invoiceTermDays: 0 })).toEqual({ invoiceTermDays: 0 });
    expect(apiClientUpdateSchema.parse({ invoiceTermDays: 365 })).toEqual({ invoiceTermDays: 365 });
    for (const bad of [-1, 366, 1.5, "5", "", Number.NaN, Number.POSITIVE_INFINITY, true, [], {}]) {
      expect(apiClientUpdateSchema.safeParse({ invoiceTermDays: bad }).success, String(bad)).toBe(false);
    }
  });

  it("scope di luar katalog ditolak; scope baru (baca pembayaran peserta) diterima dan duplikat dibuang", () => {
    expect(apiClientUpdateSchema.safeParse({ scopes: ["admin:*"] }).success).toBe(false);
    expect(apiClientUpdateSchema.parse({ scopes: ["participant-payments:read", "participant-payments:read"] }).scopes).toEqual(["participant-payments:read"]);
    for (const id of SCOPE_IDS) expect(apiClientUpdateSchema.safeParse({ scopes: [id] }).success).toBe(true);
  });
});

describe("apiClientCreateSchema", () => {
  it("nilai bawaan tetap berlaku saat membuat: IP kosong, 120/menit; akun & go-live undefined (dianggap kosong)", () => {
    const r = apiClientCreateSchema.parse({ name: "Klien", scopes: [] });
    expect(r).toMatchObject({ name: "Klien", scopes: [], allowedIps: [], rateLimitPerMinute: 120, description: null });
    expect(r.receivingCashAccountId).toBeUndefined();
    expect(r.goLiveDate).toBeUndefined();
    expect(r.invoiceTermDays).toBeUndefined(); // R7-C6: tidak diisi = ikut bawaan Pengaturan perusahaan (bukan 0)
  });

  it("aturan field tetap: nama ≥ 3, IP valid, batas laju 10–6000", () => {
    for (const bad of [{ name: "ab" }, { allowedIps: ["bukan-ip"] }, { rateLimitPerMinute: 9 }, { rateLimitPerMinute: 6001 }]) {
      expect(apiClientCreateSchema.safeParse({ name: "Klien", scopes: [], ...bad }).success, JSON.stringify(bad)).toBe(false);
    }
    expect(apiClientCreateSchema.parse({ name: "Klien", scopes: [], allowedIps: ["10.0.0.1", "::1", "10.0.0.1"] }).allowedIps).toEqual(["10.0.0.1", "::1"]);
  });
});
