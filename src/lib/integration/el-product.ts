/**
 * Kode produk e-learning checkout LMS `EL-[program]-[level]` (keputusan #131; dicadangkan seperti `WEB-`, #133; kontrak LMS→FMS v2 F-3). Murni (tanpa DB/server).
 *
 * Bedanya dengan `WEB-` (lihat `web-product.ts`): produk `WEB-<id>` dibuat dan diperbarui OTOMATIS oleh integrasi web utama, sedangkan produk `EL-…` dibuat
 * MANUSIA (Finance) dari daftar final kursus LMS (#131) — integrasi LMS tidak pernah membuat atau mengubah produk; kode yang belum dibuat ditolak
 * `PRODUCT_CODE_UNKNOWN`. Karena kode `EL-` menentukan baris invoice dan pengakuan pendapatan penjualan LMS, awalan itu dicadangkan untuk pemegang izin
 * `integration:exceptions` (Administrator dan Finance Manager — yang juga membereskan pengecualian `PRODUCT_CODE_UNKNOWN`):
 *   • hanya mereka yang dapat MEMBUAT produk berawalan `EL-`, MENGGANTI kode produk menjadi berawalan `EL-`, atau MENGUBAH produk `EL-` (Staf ditolak);
 *   • kode produk `EL-` yang sudah dipakai baris invoice tidak dapat diganti siapa pun (kode = identitas pemetaan kursus LMS ↔ produk).
 * Tidak ada kolom baru di tabel `products`: penandanya adalah kode itu sendiri.
 */
export const EL_PRODUCT_PREFIX = "EL-";

/** Awalan `EL-`? Tanpa membedakan huruf besar/kecil dan spasi di tepi (kode produk disimpan huruf besar). */
export const isElProductCode = (code: string): boolean => code.trim().toUpperCase().startsWith(EL_PRODUCT_PREFIX);

/** Bentuk kode dari LMS dinormalkan seperti kode produk FMS (spasi tepi dibuang, huruf besar) agar `el-ptot-l4` = `EL-PTOT-L4`. */
export const normalizeElCode = (code: string): string => code.trim().toUpperCase();

export const EL_RESERVED_MESSAGE =
  `Awalan kode "${EL_PRODUCT_PREFIX}" dicadangkan untuk produk e-learning checkout LMS; hanya Administrator atau Finance Manager yang dapat membuat atau mengubahnya.`;
export const EL_CODE_LOCKED_MESSAGE =
  "Kode produk e-learning (EL-) ini sudah dipakai invoice penjualan dan tidak dapat diganti; penjualan LMS mengenali produk lewat kode itu. Atribut lain tetap dapat diubah Administrator/Finance Manager.";
