-- INTEGRASI WEB UTAMA → FMS: AKUN PENAMPUNG PAYMENT GATEWAY (keputusan CEO #108; temuan audit P7-4). Hanya MENAMBAH struktur;
-- tabel lama (cash_accounts, invoices, payments, ...) TIDAK disentuh dan tidak ada INSERT data.
--  integration_clearing_accounts: penanda "akun penampung payment gateway" pada akun kas/bank. Disimpan di tabel INTEGRASI baru (bukan kolom di cash_accounts).
--  Satu baris per akun (kunci utama = akunnya); dibuat/dicabut Administrator lewat Pengaturan → Integrasi (dengan audit log). Hanya akun bertanda yang
--  boleh menjadi akun penerima kredensial integrasi; pagar itu dijaga layanan (saat kredensial disimpan dan saat pembayaran diproses), bukan trigger.

-- CreateTable
CREATE TABLE "integration_clearing_accounts" (
    "cashAccountId" UUID NOT NULL,
    "designatedById" UUID NOT NULL,
    "designatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "integration_clearing_accounts_pkey" PRIMARY KEY ("cashAccountId")
);

-- AddForeignKey (RESTRICT: akun/pengguna yang dirujuk penanda tidak dapat dihapus; tidak ada penghapusan beruntun)
ALTER TABLE "integration_clearing_accounts" ADD CONSTRAINT "integration_clearing_accounts_cashAccountId_fkey" FOREIGN KEY ("cashAccountId") REFERENCES "cash_accounts"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "integration_clearing_accounts" ADD CONSTRAINT "integration_clearing_accounts_designatedById_fkey" FOREIGN KEY ("designatedById") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
