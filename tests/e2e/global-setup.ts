import "dotenv/config";
import { execSync } from "node:child_process";
import { PrismaClient } from "@prisma/client";

export const E2E_PASSWORD = "Sandi-Uji-Lokal-2026!";

/**
 * B-18 (P1): tanggal mulai buku akrual untuk mode E2E konfigurasi produksi (E2E_ACCRUAL_START=YYYY-MM-DD atau "today" = hari ini WIB);
 * `null` = mode biasa (buku akrual belum diaktifkan).
 */
export function e2eAccrualStart(): string | null {
  const v = process.env.E2E_ACCRUAL_START?.trim();
  if (!v) return null;
  if (v === "today") return new Date(Date.now() + 7 * 3_600_000).toISOString().slice(0, 10);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(v)) throw new Error(`E2E_ACCRUAL_START tidak valid: ${v}`);
  return v;
}

/** Kosongkan DB test, migrasi, lalu isi dengan seed development (admin/finance/staff + data demo). */
export default async function globalSetup() {
  const url = process.env.TEST_DATABASE_URL!;
  if (/prod/i.test(url)) throw new Error("TEST_DATABASE_URL tampak seperti produksi — dibatalkan");
  const env = { ...process.env, DATABASE_URL: url, DEV_SEED_PASSWORD: E2E_PASSWORD, ADMIN_EMAIL: "", ADMIN_PASSWORD: "" };
  const run = (cmd: string) => execSync(cmd, { env, stdio: "pipe", encoding: "utf8" });
  run("npx prisma migrate deploy");
  // TRUNCATE tidak memicu trigger baris (audit_logs/payments tetap append-only di aplikasi).
  const prisma = new PrismaClient({ datasources: { db: { url } } });
  try {
    await prisma.$executeRawUnsafe(
      `TRUNCATE TABLE notification_outbox, notification_preferences, push_subscriptions, integration_clearing_accounts, integration_events, api_idempotency, api_nonces, api_clients, audit_logs, request_tombstones, payments, cash_entries, cash_transfers, bank_matches, bank_statement_lines, bank_statements, tax_year_inputs, accounting_periods, cash_accounts, coa_accounts, accounting_period_accrual_snapshots, accrual_openings, prepaid_schedules, vendor_bill_payments, vendor_bill_lines, vendor_bills, vendors, accrual_journal_lines, accrual_journals, accrual_templates, credit_notes, credit_note_number_sequences, invoice_items, invoices, invoice_number_sequences, products, tax_configurations,
       customers, bank_accounts, company_settings, stored_files, sessions, rate_limit_buckets, users RESTART IDENTITY CASCADE`,
    );
  } finally {
    await prisma.$disconnect();
  }
  // Seed DASAR lebih dulu (admin pertama + pengaturan perusahaan), lalu buku akrual dimatikan SEBELUM data demo dibuat. Seed dasar mengisi
  // accrualStartDate = 2027-01-01 (keputusan #68), sedangkan data demo seed-dev bertanggal RELATIF ke hari ini (invoice terbit sampai "hari ini − 2").
  // Sampai 2 Jan 2027 semuanya < S; sejak 3 Jan 2027 ada invoice demo ≥ S yang wajib berperiode program, sehingga seed-dev gagal dan seluruh E2E
  // tak dapat mulai ("Periode pelaksanaan program wajib diisi sebelum invoice diterbitkan"). Dengan S kosong data demo = riwayat kas, sama seperti
  // sebelum 2027; S mode produksi (e2eAccrualStart) dipasang sesudah seed (di bawah). seed-dev memanggil seed dasar lagi: idempoten (baris sudah ada).
  const base = execSync("npm run -s db:seed", { env: { ...env, ADMIN_EMAIL: "admin@trilogika.test", ADMIN_NAME: "Admin Demo", ADMIN_PASSWORD: E2E_PASSWORD }, stdio: "pipe", encoding: "utf8" });
  if (!base.includes("Seed produksi selesai")) throw new Error(`Seed dasar gagal:\n${base}`);
  const p1 = new PrismaClient({ datasources: { db: { url } } });
  try {
    await p1.companySettings.update({ where: { id: 1 }, data: { accrualStartDate: null } });
  } finally {
    await p1.$disconnect();
  }
  const out = run("npm run -s db:seed:dev");
  if (!out.includes("Seed development selesai")) throw new Error(`Seed dev gagal:\n${out}`);
  // Seed dev mengisi accrualStartDate = 2027-01-01 (meniru produksi). Spesifikasi E2E lama membuat invoice/jurnal bertanggal HARI INI, sehingga
  // mulai 1 Jan 2027 aturan buku akrual (periode program wajib, jurnal kas tak boleh menyentuh piutang/utang, dst.) akan aktif hanya karena
  // kalender berganti. Sama seperti fixture integration: bawaan E2E = buku akrual belum diaktifkan; spesifikasi akrual menyalakannya sendiri
  // (helpers.setAccrualStartDate).
  const p2 = new PrismaClient({ datasources: { db: { url } } });
  try {
    // B-18: mode konfigurasi produksi (npm run test:e2e:prod-config) — S aktif sejak awal; data demo seed menjadi riwayat pra-S.
    const s = e2eAccrualStart();
    await p2.companySettings.update({ where: { id: 1 }, data: { accrualStartDate: s ? new Date(`${s}T00:00:00.000Z`) : null } });
  } finally {
    await p2.$disconnect();
  }
}
