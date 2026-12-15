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
    // B-18 (P1): cakupan mesin buku akrual (`npm run test:coverage`). Ambang = baseline terukur (penjaga regresi); target WP-02 cabang ≥ 95%
    // belum tercapai — lihat docs/ARCHITECTURE.md "Pengujian konfigurasi produksi & cakupan".
    coverage: {
      provider: "v8",
      include: ["src/lib/accounting/accrual/**"],
      reporter: ["text-summary", "text"],
      thresholds: { statements: 95, branches: 89, functions: 95, lines: 97 },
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
