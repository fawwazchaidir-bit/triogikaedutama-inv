// Integration test SELALU memakai TEST_DATABASE_URL — tidak pernah DATABASE_URL (development/production).
import "dotenv/config";
import { vi } from "vitest";

const testUrl = process.env.TEST_DATABASE_URL;
if (!testUrl) throw new Error("TEST_DATABASE_URL belum diatur (lihat .env.example)");
if (/prod/i.test(testUrl)) throw new Error("TEST_DATABASE_URL tampak seperti database produksi — dibatalkan");
process.env.DATABASE_URL = testUrl;

// Kunci induk integrasi mesin-ke-mesin (hanya untuk tes).
process.env.INTEGRATION_MASTER_KEY ??= "integration-test-master-key-0123456789abcdef";

// Kunci enkripsi data (rahasia TOTP) — hanya untuk tes.
process.env.DATA_ENCRYPTION_KEY ??= "test-data-encryption-key-0123456789abcdef-xyz";

// R6-B1 (U-4, mode ketiga job konfigurasi produksi): bila tanggal kalender sudah melewati S, "hari ini" uji digeser ke TEST_FAKE_TODAY agar mode
// "S di masa depan" tetap bermakna. Yang digeser hanya Date, per hari utuh (jam-dalam-hari tetap) dan jam tetap berjalan (shouldAdvanceTime).
// Tanpa variabel: tidak berlaku. Keterbatasan: CURRENT_DATE/now() di basis data dan proses anak (db:reconcile) tetap memakai jam nyata.
if (process.env.TEST_FAKE_TODAY) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(process.env.TEST_FAKE_TODAY)) throw new Error("TEST_FAKE_TODAY harus YYYY-MM-DD");
  const now = Date.now();
  const jktToday = new Date(now + 7 * 3600_000).toISOString().slice(0, 10);
  const shift = Date.parse(`${process.env.TEST_FAKE_TODAY}T00:00:00Z`) - Date.parse(`${jktToday}T00:00:00Z`);
  vi.useFakeTimers({ toFake: ["Date"], shouldAdvanceTime: true });
  vi.setSystemTime(new Date(now + shift));
}
