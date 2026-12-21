import { defineConfig } from "vitest/config";
import path from "node:path";

/**
 * B-09 (P1): benchmark pemuat buku akrual & tutup buku pada volume 3 tahun. TIDAK ikut `npm test` (konfigurasi terpisah);
 * jalankan lewat `npm run bench:accrual` (lihat scripts/bench-accrual.sh). Memakai database KHUSUS benchmark (BENCH_DATABASE_URL).
 */
const alias = {
  "@": path.resolve(import.meta.dirname, "src"),
  "server-only": path.resolve(import.meta.dirname, "tests/helpers/empty-module.ts"),
};

export default defineConfig({
  resolve: { alias },
  test: {
    name: "bench",
    include: ["tests/bench/**/*.bench.test.ts"],
    environment: "node",
    fileParallelism: false,
    testTimeout: 3_600_000,
    hookTimeout: 3_600_000,
    setupFiles: ["tests/bench/bench-env.ts"],
  },
});
