import "dotenv/config";
import { defineConfig } from "@playwright/test";
import webpush from "web-push";

const PORT = Number(process.env.E2E_PORT ?? 3100);
const BASE = `http://127.0.0.1:${PORT}`;
// Kunci VAPID sekali pakai untuk server uji (notifikasi desktop aktif; tidak ada rahasia yang disimpan).
const VAPID = webpush.generateVAPIDKeys();
const TEST_DB = process.env.TEST_DATABASE_URL;
if (!TEST_DB) throw new Error("TEST_DATABASE_URL wajib diisi untuk E2E (database terpisah — isinya akan DIKOSONGKAN).");

const PROD_CONFIG_IGNORE = [
  "**/accrual-*.spec.ts",
  "**/credit-notes.spec.ts",
  "**/prepaid.spec.ts",
  "**/vendor-bills.spec.ts",
];

export default defineConfig({
  testDir: "tests/e2e",
  // B-18 (P1): mode konfigurasi produksi (E2E_ACCRUAL_START, `npm run test:e2e:prod-config`) menjalankan spesifikasi LAMA dengan S aktif.
  // Spesifikasi buku akrual di bawah mengatur S sendiri (termasuk keadaan S kosong) sehingga dijalankan di mode biasa saja.
  testIgnore: process.env.E2E_ACCRUAL_START ? PROD_CONFIG_IGNORE : undefined,
  outputDir: "tests/e2e/.artifacts",
  fullyParallel: false,
  workers: 1,
  retries: 0,
  timeout: 90_000,
  expect: { timeout: 10_000 },
  reporter: [["list"]],
  globalSetup: "./tests/e2e/global-setup.ts",
  use: {
    baseURL: BASE,
    trace: "retain-on-failure",
    screenshot: "only-on-failure",
    locale: "id-ID",
    timezoneId: "Asia/Jakarta",
    // Di CI: `npx playwright install chromium`. Di sandbox ini: PW_CHROMIUM_PATH=/opt/pw-browsers/chromium
    launchOptions: { executablePath: process.env.PW_CHROMIUM_PATH || undefined },
  },
  // Build produksi sungguhan (sekaligus memverifikasi `next build`) dengan database TEST.
  webServer: {
    command: `npm run build && npx next start -H 127.0.0.1 -p ${PORT}`,
    url: `${BASE}/login`,
    timeout: 300_000,
    reuseExistingServer: !process.env.CI,
    env: { DATABASE_URL: TEST_DB, APP_URL: BASE, NODE_ENV: "production", APP_TIMEZONE: "Asia/Jakarta", TRUST_PROXY: "false", INTEGRATION_MASTER_KEY: "e2e-integration-master-key-0123456789abcdef", DATA_ENCRYPTION_KEY: "e2e-data-encryption-key-0123456789abcdef-xyz", VAPID_PUBLIC_KEY: VAPID.publicKey, VAPID_PRIVATE_KEY: VAPID.privateKey, VAPID_SUBJECT: "mailto:e2e@trilogika.test" },
  },
});
