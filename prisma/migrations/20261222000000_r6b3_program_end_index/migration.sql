-- R6-B3 (audit PR #6 A-10): lonceng "program berakhir" (WP-11, #95) dan saringan daftar invoice programEndFrom/To membaca rencana pengakuan
-- bertipe PROGRAM menurut tanggal selesai program. Indeks parsial — aditif, hanya baris PROGRAM. Tidak ada data yang berubah.
-- (Dibuat di SQL migrasi karena Prisma schema tidak dapat menyatakan indeks parsial; lihat komentar di model RevenueRecognitionPlan.)
CREATE INDEX IF NOT EXISTS "revenue_recognition_plans_program_end_idx"
  ON "revenue_recognition_plans" ("programEnd")
  WHERE "recognition" = 'PROGRAM';
