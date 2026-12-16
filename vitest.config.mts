import { defineConfig } from "vitest/config";
import path from "node:path";

const alias = {
  "@": path.resolve(import.meta.dirname, "src"),
  // `server-only` melempar error bila diimpor di luar bundler Next; di test cukup modul kosong.
  "server-only": path.resolve(import.meta.dirname, "tests/helpers/empty-module.ts"),
};

export default defineConfig({
  resolve: { alias },
  test: {
    // B-18 (P1): cakupan mesin buku akrual (`npm run test:coverage`, unit + integrasi). Terukur 16 Des 2026: stmt 99,9 / cabang 99,7 / fungsi 99,7 —
    // target WP-02 cabang ≥ 95% tercapai; ambang di bawah ini = penjaga regresi (3 cabang sisa = kode defensif tak terjangkau, lihat ARCHITECTURE 10m-2).
    coverage: {
      provider: "v8",
      include: ["src/lib/accounting/accrual/**"],
      reporter: ["text-summary", "text"],
      thresholds: { statements: 99, branches: 98, functions: 99, lines: 99 },
    },
    projects: [
      {
        resolve: { alias },
        test: {
          name: "unit",
          include: ["tests/unit/**/*.test.ts"],
          environment: "node",
        },
      },
      {
        resolve: { alias },
        test: {
          name: "integration",
          include: ["tests/integration/**/*.test.ts"],
          environment: "node",
          // Semua file integrasi berbagi satu DB test → jangan paralel antar-file.
          fileParallelism: false,
          testTimeout: 30_000,
          hookTimeout: 60_000,
          setupFiles: ["tests/helpers/integration-env.ts"],
        },
      },
    ],
  },
});
