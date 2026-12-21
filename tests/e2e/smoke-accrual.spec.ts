import { expect, test } from "@playwright/test";
import path from "node:path";
import { pathToFileURL } from "node:url";
import type { runSmoke as RunSmoke } from "../../scripts/smoke.mjs";
import { E2E_PASSWORD, e2eAccrualStart } from "./global-setup";
import { clearLoginRateLimits, setAccrualStartDate } from "./helpers";

/**
 * WP-12: pemeriksaan laporan buku akrual di smoke test pasca-deploy (scripts/smoke.mjs), terhadap server E2E sungguhan (build produksi).
 * P6-4 (audit 21 Des): dipisah dari spesifikasi lama `smoke.spec.ts` (dikembalikan apa adanya) agar test lama tidak berubah (RENCANA §2.4).
 */
const loadSmoke = async () =>
  (await (new Function("u", "return import(u)") as (u: string) => Promise<{ runSmoke: typeof RunSmoke }>)(pathToFileURL(path.resolve(__dirname, "../../scripts/smoke.mjs")).href)).runSmoke;

test.describe("smoke test pasca-deploy — buku akrual (WP-12)", () => {
  test("status 'Buku akrual aktif': belum diaktifkan (mode biasa) → INFO; mode konfigurasi produksi (S ≤ hari ini) → PASS", async () => {
    await clearLoginRateLimits();
    const runSmoke = await loadSmoke();
    const full = await runSmoke({ baseUrl: "http://127.0.0.1:3100", email: "finance@trilogika.test", password: E2E_PASSWORD });
    expect(full.checks.filter((c: { status: string }) => c.status === "FAIL")).toEqual([]);
    const S = e2eAccrualStart(), today = new Date(Date.now() + 7 * 3_600_000).toISOString().slice(0, 10);
    expect(full.checks.find((c: { name: string }) => c.name === "Buku akrual aktif")?.status).toBe(S && S <= today ? "PASS" : "INFO");
  });

  test.describe("laporan buku akrual (WP-12)", () => {
    type Check = { name: string; status: string; detail?: string };
    const wib = () => new Date(Date.now() + 7 * 3_600_000).toISOString().slice(0, 10);
    const status = (checks: Check[], name: string) => checks.find((c) => c.name === name)?.status;
    test.beforeEach(() => clearLoginRateLimits());
    test.afterEach(() => setAccrualStartDate(null));

    test("buku akrual aktif: laba rugi, neraca, neraca saldo → 200, seimbang, pemeriksaan silang cocok; hanya-baca", async () => {
      await setAccrualStartDate(`${wib().slice(0, 4)}-01-01`);
      const runSmoke = await loadSmoke();
      const r = await runSmoke({ baseUrl: "http://127.0.0.1:3100", email: "finance@trilogika.test", password: E2E_PASSWORD });
      const checks = r.checks as Check[];
      expect(checks.filter((c) => c.status === "FAIL"), JSON.stringify(checks.filter((c) => c.status === "FAIL"))).toEqual([]);
      for (const name of [
        "Buku akrual aktif",
        "Laporan akrual: Laba rugi → 200 + JSON",
        "Laporan akrual: Neraca → 200 + JSON",
        "Laporan akrual: Neraca saldo → 200 + JSON",
        "Neraca saldo akrual: Seimbang (debit = kredit)",
        "Neraca akrual: aset = liabilitas + ekuitas",
        "Neraca akrual: pemeriksaan silang ✓ cocok (kas, piutang, utang usaha, beban dibayar di muka, PPN keluaran, jurnal seimbang)",
      ]) expect(status(checks, name), name).toBe("PASS");
      for (const name of ["Laporan akrual: tanpa spanduk \"Data perlu ditinjau\"", "Laporan akrual: Neraca — waktu respons"]) expect(["PASS", "WARN"], name).toContain(status(checks, name));
      expect(r.ok).toBe(true);
    });

    test("hari ini sebelum tanggal mulai → INFO (dilewati), bukan GAGAL", async () => {
      await setAccrualStartDate(`${Number(wib().slice(0, 4)) + 1}-01-01`);
      const runSmoke = await loadSmoke();
      const r = await runSmoke({ baseUrl: "http://127.0.0.1:3100", email: "finance@trilogika.test", password: E2E_PASSWORD });
      const checks = r.checks as Check[];
      expect(checks.find((c) => c.name === "Buku akrual aktif")).toMatchObject({ status: "INFO", detail: expect.stringContaining("Buku akrual dimulai") });
      expect(checks.some((c) => c.name.startsWith("Laporan akrual:"))).toBe(false);
      expect(r.ok).toBe(true);
    });

    test("laporan lambat (melewati ambang) → PERINGATAN, bukan GAGAL", async () => {
      await setAccrualStartDate(`${wib().slice(0, 4)}-01-01`);
      const runSmoke = await loadSmoke();
      const r = await runSmoke({ baseUrl: "http://127.0.0.1:3100", email: "finance@trilogika.test", password: E2E_PASSWORD, accrualSlowMs: 0 });
      const slow = (r.checks as Check[]).filter((c) => c.name.endsWith("— waktu respons"));
      expect(slow.map((c) => c.status)).toEqual(["WARN", "WARN", "WARN"]);
      const fails = (r.checks as Check[]).filter((c) => c.status === "FAIL");
      expect(fails, JSON.stringify(fails)).toEqual([]);
      expect(r.ok).toBe(true);
    });
  });
});
