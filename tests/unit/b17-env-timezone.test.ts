import { afterEach, describe, expect, it, vi } from "vitest";

/**
 * B-17 (P1): APP_TIMEZONE wajib "Asia/Jakarta" (atau kosong = bawaan) — trigger buku akrual menghitung tanggal batal invoice dengan zona itu.
 * Zona lain ditolak saat konfigurasi dibaca dan saat server menyala (instrumentation).
 */
const base = { DATABASE_URL: "postgresql://x@localhost/db" };
async function load(extra: Record<string, string | undefined>) {
  vi.resetModules();
  const saved = { ...process.env };
  for (const k of Object.keys(process.env)) if (k.startsWith("APP_") || k === "DATABASE_URL") delete process.env[k];
  Object.assign(process.env, base, extra);
  try { const { env } = await import("@/server/env"); return env(); }
  finally { process.env = saved; }
}
afterEach(() => vi.resetModules());

describe("B-17 APP_TIMEZONE", () => {
  it("kosong atau tidak diisi → Asia/Jakarta; Asia/Jakarta diterima", async () => {
    expect((await load({})).APP_TIMEZONE).toBe("Asia/Jakarta");
    expect((await load({ APP_TIMEZONE: "" })).APP_TIMEZONE).toBe("Asia/Jakarta");
    expect((await load({ APP_TIMEZONE: " Asia/Jakarta " })).APP_TIMEZONE).toBe("Asia/Jakarta");
  });
  it("zona lain ditolak dengan pesan yang menjelaskan alasannya", async () => {
    for (const tz of ["UTC", "Asia/Makassar", "asia/jakarta", "+07:00"]) {
      await expect(load({ APP_TIMEZONE: tz }), tz).rejects.toThrow(/APP_TIMEZONE harus "Asia\/Jakarta".*B-17/);
    }
  });
  it("server menolak menyala dengan zona lain (instrumentation)", async () => {
    const saved = { ...process.env };
    try {
      Object.assign(process.env, { NEXT_RUNTIME: "nodejs", APP_TIMEZONE: "UTC" });
      const { register } = await import("@/instrumentation");
      await expect(register()).rejects.toThrow(/APP_TIMEZONE harus "Asia\/Jakarta".*bukan "UTC"/);
    } finally { process.env = saved; }
  });
});
