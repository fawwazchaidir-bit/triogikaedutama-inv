import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { resetDb, seedFixtures, demiChefInput, type Fixtures } from "../helpers/db";
import { createDraft, issueInvoice } from "@/server/services/invoices";
import { getDashboard } from "@/server/services/dashboard";

/**
 * Dashboard: "Nilai invoice bulan berjalan / tahun berjalan" = awal bulan/tahun kalender SAMPAI HARI INI (batas awal DAN akhir).
 * Invoice bertanggal masa depan (bulan/tahun depan, atau lebih akhir di bulan ini) tidak ikut sampai tanggalnya tiba. Zona waktu Asia/Jakarta: pergantian hari 17:00 UTC.
 */
let fx: Fixtures;
const JT14 = 14_000_000; // nilai satu invoice dari demiChefInput
const DATES = ["2025-12-31", "2026-10-31", "2026-11-01", "2026-11-15", "2026-11-30", "2026-12-01", "2027-01-01"];
beforeAll(async () => {
  await resetDb();
  fx = await seedFixtures({ finance: true });
  for (const invoiceDate of DATES) await issueInvoice(fx.finance, (await createDraft(fx.finance, demiChefInput(fx, { invoiceDate, paymentTermDays: 30 }))).id);
});
afterEach(() => { vi.useRealTimers(); });

/** Menjalankan dashboard pada waktu semu (hanya `Date` yang dipalsukan; timer & jaringan tetap nyata). */
const at = async (utcIso: string) => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date(utcIso));
  const d = await getDashboard(fx.finance, {});
  vi.useRealTimers();
  return d;
};

describe("dashboard — bulan/tahun berjalan dibatasi sampai hari ini", () => {
  it("pertengahan bulan: invoice bertanggal lebih akhir di bulan ini, bulan depan, dan tahun depan TIDAK ikut", async () => {
    const d = await at("2026-11-15T05:00:00Z"); // 15 Nov 2026 12:00 WIB
    expect(d.today).toBe("2026-11-15");
    expect(d.monthInvoiced).toBe(2 * JT14); // 1 Nov + 15 Nov (30 Nov belum tiba)
    expect(d.yearInvoiced).toBe(3 * JT14); // 31 Okt + 1 Nov + 15 Nov
  });

  it("hari terakhir bulan: tanggal hari ini ikut; 1 Des / 1 Jan depan tidak", async () => {
    const d = await at("2026-11-30T05:00:00Z"); // 30 Nov 2026 WIB
    expect(d.monthInvoiced).toBe(3 * JT14); // 1, 15, 30 Nov
    expect(d.yearInvoiced).toBe(4 * JT14); // + 31 Okt
  });

  it("pergantian BULAN (00:30 WIB = 17:30 UTC hari sebelumnya): bulan berjalan mulai dari 0, tahun berjalan menambah hari baru", async () => {
    const before = await at("2026-11-30T16:59:00Z"); // 23:59 WIB, masih 30 Nov
    const after = await at("2026-11-30T17:01:00Z"); // 00:01 WIB, sudah 1 Des
    expect(before.today).toBe("2026-11-30");
    expect(after.today).toBe("2026-12-01");
    expect(before.monthInvoiced).toBe(3 * JT14);
    expect(after.monthInvoiced).toBe(JT14); // hanya 1 Des; invoice November keluar dari bulan berjalan
    expect(after.yearInvoiced).toBe(5 * JT14); // 31 Okt, 1/15/30 Nov, 1 Des (1 Jan 2027 belum)
  });

  it("pergantian TAHUN: tahun berjalan hanya memuat tanggal tahun baru; 31 Des tahun lama tidak lagi ikut", async () => {
    const before = await at("2026-12-31T16:59:00Z"); // 23:59 WIB 31 Des 2026
    const after = await at("2026-12-31T17:01:00Z"); // 00:01 WIB 1 Jan 2027
    expect(before.today).toBe("2026-12-31");
    expect(after.today).toBe("2027-01-01");
    expect(before.yearInvoiced).toBe(5 * JT14); // seluruh 2026 yang sudah ada (31 Okt … 1 Des); 2025-12-31 sudah tahun lalu
    expect(before.monthInvoiced).toBe(JT14); // Desember: 1 Des
    expect(after.yearInvoiced).toBe(JT14); // hanya 1 Jan 2027
    expect(after.monthInvoiced).toBe(JT14);
  });

  it("awal tahun lalu (31 Des 2025) hanya terlihat saat tanggalnya tiba; tanggal tahun depan tidak bocor ke tahun ini", async () => {
    const d = await at("2025-12-31T05:00:00Z"); // 31 Des 2025 WIB
    expect(d.yearInvoiced).toBe(JT14); // hanya 31 Des 2025
    expect(d.monthInvoiced).toBe(JT14);
  });

  it("angka lain pada periode bawaan tidak berubah: jumlah/nilai periode (1 Jan s.d. hari ini) konsisten dengan tahun berjalan", async () => {
    const d = await at("2026-11-15T05:00:00Z");
    expect(d.invoicedAmount).toBe(d.yearInvoiced); // periode bawaan = awal tahun s.d. hari ini → sama dengan "tahun berjalan"
    expect(d.issuedCount).toBe(3);
  });
});
