# Rencana Pengerjaan — Buku Basis Akrual (berjalan bersama Basis Kas)

> Status: **rencana / belum diimplementasikan**. Dokumen ini disusun dari pembacaan seluruh repository FMS
> (`docs/ARCHITECTURE.md`, `docs/BUSINESS-DECISIONS.md` #26, #35, #41, `prisma/schema.prisma`, `src/lib/accounting/*`,
> `src/server/services/*`) dan tiga repository terkait (HRIS, LMS, website).

## 0. Tujuan & batasan

**Tujuan:** FMS menghasilkan **dua buku dari satu data**:

| Buku | Pengakuan pendapatan | Pengakuan beban | Pemakai utama |
|---|---|---|---|
| **Basis kas** (sudah ada, **tidak diubah**) | saat uang diterima | saat uang keluar | operasional harian, kontrol kas, pajak (seperti sekarang) |
| **Basis akrual** (baru) | saat invoice terbit / saat program dilaksanakan | saat tagihan diterima / saat beban terjadi | laporan manajemen, bank, mitra, tender, investor |

**Batasan keras — basis kas tidak boleh bergeser satu rupiah pun:**

1. Fungsi `deriveLines` (`src/lib/accounting/ledger.ts`) **tidak diubah**. Buku akrual memakai fungsi **baru** `deriveAccrualLines`.
2. Tidak ada tabel yang ada sekarang yang diubah perilakunya. Data baru (tagihan pemasok, jadwal pengakuan, jurnal penyesuaian akrual)
   disimpan di **tabel baru** atau kolom baru bernilai bawaan yang netral terhadap buku kas.
3. Semua laporan yang ada tetap basis kas sebagai **bawaan**; akrual dipilih eksplisit lewat parameter `basis=accrual`.
4. Bukti otomatis (wajib lulus di CI setiap tahap):
   - seluruh test yang ada lulus **tanpa diubah**;
   - **foto + hash neraca saldo semua periode tertutup tetap cocok** (mekanisme `accounting_periods.snapshotHash` yang sudah ada = pagar regresi gratis);
   - test emas baru: buku kas sebelum vs sesudah fitur akrual identik baris per baris pada data fuzz;
   - `npm run db:reconcile` bersih.

## 1. Kenapa ini cocok dengan arsitektur yang ada

FMS **tidak menyimpan jurnal kejadian kas** — semuanya *diturunkan* dari tabel sumber oleh fungsi murni setiap kali laporan dibuat
(keputusan #35). Konsekuensinya sangat menguntungkan:

- Buku akrual cukup berupa **fungsi turunan kedua** atas data yang sama → **tidak perlu backfill/migrasi data**.
- Riwayat akrual sejak tanggal mulai pembukuan langsung tersedia (invoice, pembayaran, pembatalan sudah tercatat lengkap dengan tanggal).
- Fungsi laporan yang ada (`trialBalance`, `generalLedger`, `glIncome`, `balanceSheet`, `compare.ts`, `ReportPdf`) bekerja di atas
  `GlLine[]` dan **tidak peduli basisnya** → dipakai ulang apa adanya.

```
                 ┌──────────────── deriveLines (TIDAK DIUBAH) ─────────► Buku KAS
 tabel sumber ───┤
 (invoice, bayar,└──────────────── deriveAccrualLines (BARU) ──────────► Buku AKRUAL
  kas, transfer,                     + tabel akrual baru
  jurnal, …)                         (jadwal pengakuan, tagihan pemasok, jurnal penyesuaian)
```

**Invarian yang dijadikan test (bukti kedua buku konsisten):**

| # | Invarian |
|---|---|
| I-1 | Saldo setiap akun kas/bank **identik** di buku kas dan buku akrual pada tanggal mana pun |
| I-2 | Neraca saldo akrual seimbang; Aset = Liabilitas + Ekuitas |
| I-3 | Saldo 1-1300 Piutang Usaha (akrual) = Σ sisa tagihan invoice terbit per tanggal (= laporan *Daftar Piutang*) |
| I-4 | Untuk invoice yang sudah lunas & seluruh jadwalnya selesai: pendapatan kumulatif akrual = pendapatan kumulatif kas |
| I-5 | Laba akrual − laba kas = Δpiutang − Δpendapatan diterima di muka − Δutang usaha − Δbeban akrual + Δbeban dibayar di muka − Δakumulasi penyusutan (rekonsiliasi kas↔akrual selalu nol selisih) |

## 2. Pemetaan kejadian → jurnal akrual

| Kejadian (sumber) | Buku kas (tetap) | Buku akrual (baru) |
|---|---|---|
| Invoice **terbit** (tanggal invoice) | — | Dr 1-1300 Piutang (total) / Cr 4-1100 Pendapatan (total − PPN) / Cr 2-1210 PPN |
| …bila programnya belum dilaksanakan (ada jadwal pengakuan) | — | Cr **2-1300 Pendapatan Diterima di Muka** (bukan 4-1100), lalu diakui per jadwal: Dr 2-1300 / Cr 4-1100 |
| Pembayaran / DP | Dr Kas (+1-1400) / Cr 4-1100 (+2-1210) | Dr Kas + Dr 1-1400 PPh / Cr 1-1300 Piutang |
| Pembayaran bertanggal **sebelum** tanggal invoice | sama | Cr **2-1310 Uang Muka Pelanggan**, direklas ke 1-1300 pada tanggal invoice |
| Pembalikan pembayaran | kebalikan | kebalikan |
| Invoice **dibatalkan** (tanggal pembatalan) | — | kebalikan jurnal terbit |
| Refund | Dr 4-1100 / Cr Kas | Dr 1-1300 / Cr Kas (piutang terbuka lagi) — **perlu keputusan K-5** |
| Pembayaran tanpa akun (1-1450) / pra-saldo-awal | aturan lama | aturan sama persis (memakai `classifyPaymentForBook` & `loadExcludedReversalIds` yang ada) |
| Piutang dari invoice terbit **sebelum** tanggal mulai pembukuan | — | saldo awal: Dr 1-1300 / Cr 2-1210 (PPN belum dibayar) / Cr 3-2100 |
| Entri kas, transfer, saldo awal kas | aturan lama | **identik** dengan buku kas |
| Entri kas yang ditautkan ke **tagihan pemasok** | Dr Beban / Cr Kas (tidak berubah) | Dr 2-1100 Utang Usaha / Cr Kas (beban sudah diakui saat tagihan) |
| **Tagihan pemasok** diterima | — | Dr Beban (+ Dr 1-1410 PPN Masukan) / Cr 2-1100 Utang Usaha |
| Entri kas dengan **jadwal amortisasi** (sewa/lisensi dibayar di muka) | Dr Beban / Cr Kas | Dr 1-15xx Beban Dibayar di Muka / Cr Kas, lalu per bulan Dr Beban / Cr 1-15xx |
| **Jurnal penyesuaian akrual** (gaji/honor/listrik terutang) | — (tidak masuk) | sebagaimana dicatat; otomatis dibalik tanggal 1 bulan berikutnya |
| Jurnal manual yang ada | masuk | masuk (bawaan `BOTH`) — kecuali ditandai `CASH_ONLY` setelah ditinjau (lihat P0-4) |

Kunci desain tagihan pemasok & prabayar: **entri kas tetap memakai akun beban sebagai akun lawan**, sehingga buku kas otomatis
tidak berubah. Hanya `deriveAccrualLines` yang "membelokkan" sisi beban ke 2-1100 / 1-15xx.

## 3. Prioritas pengerjaan

Urutan disusun berdasarkan: **nilai bisnis ÷ beban input tambahan bagi staf**. Tahap P1 memberi ±70% nilai akrual **tanpa input baru
apa pun** dari staf, karena seluruh datanya (invoice terbit, pembayaran, pembatalan) sudah ada.

### P0 — Fondasi & keputusan (wajib sebelum kode fitur) · ±1 minggu

| # | Pekerjaan | Hasil |
|---|---|---|
| P0-1 | Sesi keputusan dengan akuntan/konsultan pajak (daftar K-1 … K-8 di §5) | `BUSINESS-DECISIONS.md` diperbarui |
| P0-2 | Tambah akun bagan (usulan): 2-1300 Pendapatan Diterima di Muka, 2-1310 Uang Muka Pelanggan, 2-1400 Beban Masih Harus Dibayar, 1-1500 Beban Dibayar di Muka, 1-1350 Penyisihan Piutang (kontra), 6-2100 Beban Kerugian Piutang. Semua `isSystem` | migrasi + `coa-seed.ts` (penambahan saja; akun lama tak disentuh) |
| P0-3 | Kerangka `src/lib/accounting/ledger-accrual.ts` (fungsi murni) + `loadAccrualGl` di service; tipe `Basis = "CASH" \| "ACCRUAL"` | belum tampil di UI |
| P0-4 | Tabel append-only `journal_basis_reviews` (pola sama dengan `payment_reversal_reviews`): Finance Manager menandai jurnal manual lama yang sudah memuat piutang/utang manual sebagai `CASH_ONLY` agar tidak dobel di buku akrual. Laporan baca-saja jurnal manual yang menyentuh 1-1300/2-1100 | daftar tinjauan |
| P0-5 | Test emas "buku kas tidak berubah" + test invarian I-1…I-5 sebagai kerangka (fuzz berbasis model, pola `ledger-round3-fuzz`) | CI menjaga batasan sejak hari pertama |

### P1 — Piutang & pendapatan akrual dari invoice (tanpa input baru) · ±2 minggu  ⭐ prioritas tertinggi

| # | Pekerjaan |
|---|---|
| P1-1 | `deriveAccrualLines`: jurnal terbit, pembayaran → piutang, pembatalan, refund, uang muka pelanggan, saldo awal piutang pra-pembukuan, PPN saat terbit |
| P1-2 | Parameter `basis=cash\|accrual` pada `/api/finance/statements/:type` dan halaman `/statements` (neraca saldo, laba rugi, neraca, buku besar, buku jurnal). Bawaan tetap `cash`. Label & penafian di layar/CSV/Excel/PDF menyebut basisnya |
| P1-3 | **Pemeriksaan silang piutang** (I-3): baris "Saldo 1-1300 = Daftar Piutang" di neraca akrual, seperti "Pemeriksaan silang kas" yang ada |
| P1-4 | Laporan **Rekonsiliasi Laba Kas ↔ Akrual** (I-5): menjelaskan kenapa laba kedua buku berbeda, per komponen |
| P1-5 | Arus kas: tetap satu (arus kas memang basis kas). Tambahan opsional nanti: metode tidak langsung dari buku akrual |
| P1-6 | Test: hitung-tangan, adversarial (SQL langsung, invoice batal, refund, pembayaran pra-saldo-awal, kasus 01151 & 00434), fuzz 3 pembanding (model bayangan, oracle SQL, mesin), uji mutasi |

**Hasil bisnis:** laba rugi & neraca akrual yang menunjukkan **omzet yang benar-benar dihasilkan** per bulan (bukan sekadar uang masuk)
dan posisi piutang di neraca — inilah yang diminta bank, mitra, dan tender.

### P2 — Pendapatan diterima di muka (jadwal pengakuan per program) · ±2 minggu

Bisnis pelatihan sangat sering menagih/menerima DP **sebelum** program dilaksanakan (terlihat juga di website: `harga_dp`, `start_date`/`end_date`
program). Tanpa P2, buku akrual mengakui pendapatan terlalu cepat.

| # | Pekerjaan |
|---|---|
| P2-1 | Tabel append-only `revenue_recognition_plans` (per invoice; yang berlaku = `seq` terbaru): metode `AT_ISSUE` (bawaan), `ON_DATE` (tanggal pelaksanaan), `STRAIGHT_LINE` (mulai–selesai, per hari/bulan). Tidak menyentuh baris invoice yang dibekukan trigger |
| P2-2 | Isian opsional "periode pelaksanaan program" di draft invoice → menjadi rencana bawaan saat terbit; produk dapat membawa metode bawaan |
| P2-3 | Pagar: perubahan rencana tidak boleh menggeser angka periode akrual yang sudah ditutup (pola `trg_freeze_guard`) |
| P2-4 | Laporan **Pendapatan Diterima di Muka** (per invoice: nilai, sudah diakui, sisa, jadwal) |

### P3 — Utang usaha, beban akrual, beban dibayar di muka · ±3 minggu

| # | Pekerjaan |
|---|---|
| P3-1 | Modul **Tagihan Pemasok** (`vendor_bills`): pemasok, tanggal tagihan, jatuh tempo, akun beban, nominal, PPN masukan, bukti; alur maker-checker sama dengan pengeluaran (staf mengajukan → Finance Manager menyetujui) |
| P3-2 | Pembayaran tagihan = entri kas biasa + kolom `billId` (akun lawan tetap akun beban ⇒ buku kas tidak berubah). Status tagihan: belum/sebagian/lunas; **Daftar & umur utang** |
| P3-3 | **Jurnal penyesuaian akrual**: kolom `basis` pada `journal_entries` (bawaan `BOTH` untuk semua jurnal lama ⇒ buku kas identik; nilai baru `ACCRUAL_ONLY`) + `autoReverseOn` (pembalik otomatis tanggal 1 bulan berikut). Loader buku kas hanya menambah filter `basis <> 'ACCRUAL_ONLY'` |
| P3-4 | **Jadwal amortisasi** untuk entri kas prabayar (`prepaid_schedules`, ditautkan ke entri kas) |
| P3-5 | Daftar periksa beban akrual bulanan (gaji, honor instruktur/asesor, sewa, utilitas) agar tidak terlupa saat tutup buku |

### P4 — Tutup buku akrual & dashboard · ±1,5 minggu

| # | Pekerjaan |
|---|---|
| P4-1 | Tabel `accounting_period_accrual_snapshots` (foto + hash neraca saldo akrual) — tabel `accounting_periods` dan fotonya **tidak disentuh** |
| P4-2 | Aktivasi akrual: Finance Manager meninjau lalu membekukan foto akrual untuk bulan-bulan yang sudah tertutup (sekali, beralasan, diaudit) |
| P4-3 | Daftar periksa tutup buku tambahan: I-3 cocok; jadwal pengakuan terkini; jurnal penyesuaian bulan itu sudah dicatat; tidak ada tagihan pemasok menunggu persetujuan |
| P4-4 | Dashboard: tile **Pendapatan diakui (akrual)** di samping *Penerimaan kas* dan *Piutang*; tren dua garis |

### P5 — Lanjutan (setelah P1–P4 dipakai minimal 1 siklus tutup buku)

| # | Pekerjaan |
|---|---|
| P5-1 | Register aset tetap + penyusutan bulanan otomatis (sekarang lewat jurnal manual) |
| P5-2 | Penyisihan & penghapusan piutang tak tertagih (hanya buku akrual) |
| P5-3 | Nota kredit (pengurangan pendapatan resmi, bukan sekadar refund) |
| P5-4 | **Integrasi HRIS → FMS**: payroll `APPROVED` dikirim lewat API mesin-ke-mesin yang sudah ada (`/api/integration/v1`, HMAC) sebagai jurnal beban gaji akrual (gaji, BPJS pemberi kerja, utang PPh 21), lunas saat dibayar dari Kas & Bank |
| P5-5 | **Integrasi LMS & website → FMS**: transaksi Midtrans yang `paid` dicatat sebagai pembayaran + pendapatan diterima di muka, diakui saat program/kelas dilaksanakan atau selesai |

**Total P0–P4: ±9–10 minggu kerja satu developer** (perkiraan kasar; standar pengujian repo ini — fuzz + oracle SQL + uji mutasi —
memakan ±40% waktu dan itu sengaja dipertahankan).

## 4. Temuan dari repository lain (relevan untuk P5)

| Repo | Fakta | Dampak akrual |
|---|---|---|
| **HRIS** (Next.js + Prisma + PostgreSQL) | Payroll lengkap (`PayrollRun` → `PayrollItem`, BigInt Rupiah, status DRAFT→APPROVED→ISSUED), BPJS & PPh 21 (`src/lib/statutory.ts`), pesangon/final settlement (`paidOn`), uang harian surat tugas (`DailyAllowanceReceipt.paidDate`). **Tidak ada tanggal bayar payroll** dan **belum ada integrasi** ke FMS | Gaji diakui per periode payroll (akrual) dan dibayar kemudian → kandidat utama jurnal beban akrual otomatis. Perlu tanggal bayar dari FMS (Kas & Bank) |
| **LMS** (Laravel 11 + Midtrans) | Transaksi dibayar di depan via Midtrans webhook, enrollment langsung aktif, selesai saat sertifikat. Tidak ada refund. Tidak ada panggilan ke FMS | Uang kursus = pendapatan diterima di muka sampai kelas selesai / periode akses |
| **Website** (Laravel 10 + Midtrans) | Pemesanan program dengan **DP** (`harga_dp`) atau penuh, program ber-`start_date`/`end_date`; status bayar hanya dari callback browser (tanpa webhook server) | DP = uang muka pelanggan; sisa = piutang; pendapatan diakui saat program berjalan. Catatan: status bayar tanpa webhook server rawan tidak sinkron — perlu dibenahi sebelum diintegrasikan ke FMS |

## 5. Keputusan yang dibutuhkan dari Pimpinan / akuntan (P0-1)

| # | Pertanyaan | Rekomendasi awal |
|---|---|---|
| K-1 | Tanggal mulai buku akrual | **Sama dengan tanggal mulai pembukuan** (riwayat akrual lengkap tanpa input, karena diturunkan) |
| K-2 | Buku mana yang menjadi laporan resmi ke pihak luar (bank, mitra, tender)? | **Akrual.** SAK EMKM menyusun laporan dengan dasar akrual — minta akuntan mengonfirmasi; buku kas tetap untuk operasional |
| K-3 | Kapan pendapatan pelatihan diakui: saat invoice terbit, saat pelaksanaan, atau merata selama program? | Bawaan saat terbit; jadwal pelaksanaan untuk program yang belum berjalan (P2) |
| K-4 | Transport & administrasi pada invoice: pendapatan atau penggantian biaya? | Pendapatan (sama dengan buku kas sekarang) kecuali akuntan menetapkan lain |
| K-5 | Refund: membuka piutang kembali, mengurangi pendapatan, atau menjadi nota kredit? | Sementara buka piutang; nota kredit di P5-3 |
| K-6 | PPN keluaran: diakui saat faktur/invoice (akrual) — jadwal setor tetap menurut konsultan pajak | Ya untuk buku akrual; rekap PPN dua sisi yang ada tetap |
| K-7 | Batas materialitas beban akrual (mis. di bawah Rp500 rb cukup basis kas) | Tetapkan angka bersama akuntan |
| K-8 | Siapa yang boleh mencatat jurnal penyesuaian akrual & tagihan pemasok? | Staf mengajukan, Finance Manager menyetujui (maker-checker), sama dengan pengeluaran |

## 6. Risiko & mitigasi

| Risiko | Mitigasi |
|---|---|
| Buku kas ikut berubah tanpa sengaja | Fungsi & loader kas tidak disentuh (kecuali satu filter `basis` di P3-3); test emas; hash periode tertutup; `db:reconcile` |
| Piutang dobel karena jurnal manual lama sudah memuat piutang | Tinjauan `CASH_ONLY` di P0-4 + peringatan otomatis bila jurnal baru menyentuh 1-1300/2-1100 |
| Pengguna bingung dua angka laba | Label basis di setiap laporan + laporan Rekonsiliasi Laba Kas ↔ Akrual (P1-4) + bab panduan baru |
| Perubahan jadwal/tagihan menggeser periode akrual tertutup | Pagar beku periode (service + trigger) seperti `trg_freeze_guard` |
| Beban input staf bertambah | P1 tanpa input baru; P2/P3 opsional per transaksi, bawaan mengikuti perilaku kas |

## 7. Langkah berikutnya

1. Jadwalkan sesi K-1…K-8 dengan akuntan (±2 jam) → perbarui `BUSINESS-DECISIONS.md`.
2. Mulai P0-2 s.d. P0-5 (tidak bergantung keputusan kecuali nama/kode akun).
3. P1 dikirim ke staging dan diuji paralel satu bulan tertutup (bandingkan dengan perhitungan manual akuntan) sebelum dipakai resmi.
