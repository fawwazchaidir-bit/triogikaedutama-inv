import { ROLE_PERMISSIONS, type Permission, type Role } from "./permissions";

/**
 * Katalog notifikasi desktop (push). Penerima ditentukan oleh IZIN (bukan nama peran): siapa pun yang memegang izin kategori itu dapat memilih menerimanya.
 *  • Finance Manager dan Administrator → antrean persetujuan (invoice diajukan, pengeluaran/penerimaan menunggu, nota kredit diajukan — B-12,
 *    tagihan pemasok menunggu — WP-11).
 *  • Staf Administrasi Keuangan → hasil keputusan atas pekerjaannya (invoice dikembalikan/terbit, pengajuan disetujui/ditolak).
 *  • Administrator → peringatan keamanan (akun terkunci).
 *  • Finance Manager dan Administrator → pengecualian integrasi (pembayaran peserta dari web utama yang ditolak aturan pembukuan).
 *  • Administrator (pelaksana) dan Finance Manager (cadangan) → ringkasan harian pencocokan settlement Midtrans: pembayaran web belum dicocokkan > 2 hari dan selisih settlement
 *    (keputusan #113, #117; ditentukan IZIN `integration:settlement`, bukan nama orang).
 *  • Semua peran yang boleh melihat invoice & pembayaran → ringkasan jatuh tempo harian.
 * Isi push sengaja ringkas (tanpa data keuangan rinci); rincian dibuka lewat tautan setelah masuk.
 */
export const NOTIFICATION_CATEGORIES = [
  { id: "invoice.submitted", label: "Invoice menunggu verifikasi", description: "Staf mengajukan invoice yang perlu Anda periksa dan terbitkan.", permission: "invoice:approve" },
  { id: "creditnote.submitted", label: "Nota kredit menunggu persetujuan", description: "Nota kredit diajukan dan perlu Anda setujui/terbitkan; ajuan yang tertunda memblokir tutup buku. Push tidak dikirim ke pengajunya sendiri, tetapi lonceng tetap menghitung ajuan Anda sendiri (keputusan #87).", permission: "creditnote:approve" },
  { id: "bill.pending", label: "Tagihan pemasok menunggu persetujuan", description: "Staf mencatat tagihan pemasok yang perlu Anda setujui atau tolak; tagihan yang Anda catat sendiri tidak dikirim.", permission: "bill:approve" },
  { id: "entry.pending", label: "Pengeluaran / penerimaan menunggu persetujuan", description: "Staf mengajukan pengeluaran, penerimaan lain, atau entri dari mutasi bank.", permission: "expense:approve" },
  { id: "invoice.returned", label: "Invoice Anda dikembalikan", description: "Finance Manager mengembalikan invoice yang Anda ajukan beserta catatannya.", permission: "invoice:submit" },
  { id: "invoice.issued", label: "Invoice Anda diterbitkan", description: "Invoice yang Anda ajukan sudah disetujui dan bernomor.", permission: "invoice:submit" },
  { id: "entry.decided", label: "Pengajuan Anda diputuskan", description: "Pengeluaran / penerimaan yang Anda ajukan disetujui atau ditolak.", permission: "expense:record" },
  { id: "security.lockout", label: "Akun terkunci (keamanan)", description: "Seorang pengguna terkunci sementara karena percobaan masuk yang gagal berulang.", permission: "user:manage" },
  { id: "integration.exception", label: "Pengecualian integrasi baru", description: "Pembayaran peserta dari web utama ditolak oleh aturan pembukuan (mis. buku ditutup, penomoran belum dikonfirmasi) dan perlu ditangani.", permission: "integration:exceptions" },
  { id: "integration.settlement", label: "Pencocokan settlement Midtrans (ringkasan harian)", description: "Satu notifikasi pada hari kerja bila ada pembayaran web yang belum dicocokkan dengan laporan settlement Midtrans lebih dari 2 hari, atau ada selisih settlement yang belum ditinjau.", permission: "integration:settlement" },
  { id: "overdue.digest", label: "Ringkasan invoice jatuh tempo (harian)", description: "Satu notifikasi pada hari kerja bila ada invoice jatuh tempo yang belum lunas.", permission: "payment:view" },
] as const satisfies readonly { id: string; label: string; description: string; permission: Permission }[];

export type NotificationCategory = (typeof NOTIFICATION_CATEGORIES)[number]["id"];
/** Kategori khusus uji kirim: selalu sampai ke perangkat pengguna itu sendiri, tidak dapat dimatikan, dan tidak tampil di daftar pilihan. */
export const TEST_CATEGORY = "test" as const;

export const categoryById = (id: string) => NOTIFICATION_CATEGORIES.find((c) => c.id === id);

/** Kategori yang boleh dipilih sebuah peran (menurut izin). */
export const categoriesForRole = (role: Role) => NOTIFICATION_CATEGORIES.filter((c) => ROLE_PERMISSIONS[role].has(c.permission));

/** Peran yang memegang sebuah izin (untuk menentukan penerima). */
export const rolesWithPermission = (permission: Permission): Role[] =>
  (Object.keys(ROLE_PERMISSIONS) as Role[]).filter((r) => ROLE_PERMISSIONS[r].has(permission));
