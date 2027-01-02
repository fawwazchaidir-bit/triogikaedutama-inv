/**
 * Kode produk asal WEB UTAMA (R7-C7(b), audit P7-6). Murni (tanpa DB/server) agar dipakai layanan integrasi, layanan Produk, dan layar Produk.
 *
 * Integrasi membuat dan memperbarui produk `WEB-<id program>` sendiri (`participant-payments.ts`: `upsertWebProduct`), dan invoice web, tiket pengecualian, serta
 * pengaman periode program (`PROGRAM_PERIOD_REQUIRED`) mencarinya lewat KODE itu. Karena itu:
 *   • awalan `WEB-` DICADANGKAN: staf tidak dapat membuat produk berawalan itu atau mengganti kode produk menjadi berawalan itu (layanan Produk menolak) — kalau tidak,
 *     produk buatan manusia bernama `WEB-17` akan "diambil alih" integrasi (nama dan harga default ditimpa) atau, sebaliknya, produk web dapat dipalsukan;
 *   • kode produk asal web (`WEB-<angka>`) tidak dapat diganti oleh manusia (kode = identitas pemetaan program web ↔ produk);
 *   • atribut lain produk web TETAP dapat diubah Administrator/Finance Manager sesuai izinnya — terutama cara pengakuan pendapatan "diakui saat terbit" (WI-1, #115).
 * Penanda sistem = kode berpola `WEB-<angka>` itu sendiri (hanya dapat lahir dari jalur integrasi; jejak pembuatnya = audit `product.create` atas nama pengguna sistem
 * kredensial). Tidak ada kolom baru di tabel `products`.
 */
export const WEB_PRODUCT_PREFIX = "WEB-";

/** Kode produk untuk program web `programId` (satu produk per program). */
export const webProductCode = (programId: number): string => `${WEB_PRODUCT_PREFIX}${programId}`;

/** Awalan dicadangkan? Tanpa membedakan huruf besar/kecil dan spasi di tepi (kode produk biasa disimpan huruf besar). */
export const isReservedProductCode = (code: string): boolean => code.trim().toUpperCase().startsWith(WEB_PRODUCT_PREFIX);

/** Produk asal web: kode persis `WEB-<bilangan bulat positif>` (bentuk yang dibuat integrasi). */
export const isWebOriginProductCode = (code: string): boolean => /^WEB-[1-9][0-9]*$/.test(code);

export const RESERVED_CODE_MESSAGE =
  `Awalan kode "${WEB_PRODUCT_PREFIX}" dicadangkan untuk produk yang dibuat otomatis oleh integrasi web utama. Pilih awalan kode lain.`;
export const WEB_CODE_LOCKED_MESSAGE =
  "Kode produk ini dibuat otomatis oleh integrasi web utama (satu produk per program web) dan tidak dapat diubah; produk dan invoice pesanan web mengenalinya lewat kode itu. Atribut lain (mis. Pengakuan pendapatan) tetap dapat diubah.";
