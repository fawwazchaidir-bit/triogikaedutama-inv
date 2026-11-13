<!--roles:STAFF,FINANCE-->
# Bab 9 — Jurnal

<!--role:STAFF-->
> **Peran:** Staf Administrasi Keuangan ✔ lihat · Mencatat dan membalikkan jurnal manual: **Finance Manager**
<!--/role-->
<!--role:FINANCE-->
> **Peran:** Finance Manager ✔ lihat, **catat jurnal manual**, balikkan
<!--/role-->

Buku jurnal seluruh transaksi. Jurnal dari pembayaran, entri kas, dan transfer dibuat **otomatis** (tidak mungkin berselisih). Jurnal manual dipakai hanya untuk **penyesuaian** (mis. penyusutan) dan **saldo awal akun non-kas** (aset tetap, utang, modal).

## 9.1 Daftar jurnal

<!--role:STAFF-->
{{fig:jrn-list-staff}}
<!--/role-->
<!--role:FINANCE-->
{{fig:jrn-list-fm}}
<!--/role-->

<!--role:FINANCE-->
## 9.2 Mencatat jurnal manual (Finance Manager)

1. Klik **Catat jurnal**.
2. Pilih **Jenis**: *Penyesuaian/koreksi* atau *Saldo awal*.
3. Isi tanggal, keterangan (wajib), referensi (opsional).
4. Isi minimal dua baris: pilih akun, lalu **debit atau kredit** (satu baris tidak boleh keduanya).
5. Pastikan **total debit = total kredit**; tombol **Simpan jurnal** baru aktif bila seimbang.

Akun kas/bank tidak dapat dipilih di sini; gunakan modul Kas & Bank agar saldo kas selalu cocok.

{{fig:jrn-new}}

{{fig:jrn-saved}}

### Perlindungan dari jurnal ganda

- **Kirim ulang aman.** Setiap pengiriman membawa ID permintaan. Bila Anda menekan Simpan dua kali, atau koneksi terputus lalu Anda mengirim ulang, jurnal yang sudah tercatat dikembalikan — **tidak** dibuat dua kali. Bila ragu setelah koneksi terputus, klik **Periksa status**.
- **Jurnal serupa ditahan.** Bila sudah ada jurnal dengan isi baris yang sama persis (±7 hari), atau nomor referensi dan nilai yang sama, muncul peringatan dengan nomor jurnal sebelumnya. Periksa dulu; bila memang terpisah, pilih **Tetap catat sebagai jurnal terpisah** dan tulis alasan (tercatat di audit log).
- **Saldo awal akun yang sama** tidak boleh dijurnal dua kali tanpa alasan, karena saldonya akan terhitung ganda.
- Jurnal yang **sudah dibalik** tidak dihitung sebagai pembanding, sehingga mencatat ulang setelah koreksi tidak ditahan.
- Dua orang yang menyimpan hampir bersamaan tidak akan sama-sama lolos: yang kedua selalu mendapat peringatan.

{{fig:jrn-dup-warn}}

## 9.3 Membalikkan jurnal manual

{{fig:jrn-reverse}}

{{fig:jrn-reversed}}
<!--/role-->

## Tips

- Jurnal saldo awal bertanggal tepat pada tanggal mulai pembukuan dan harus seimbang.
- Tulis keterangan yang bisa dipahami auditor enam bulan lagi.
- Jurnal pada bulan yang sudah ditutup ditolak (Bab {{ref:14}}).
