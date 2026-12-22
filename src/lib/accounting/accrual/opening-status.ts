/**
 * P6-7 (audit 21 Des): teks status pratinjau wizard saldo awal akrual. Ajakan mengunci ("dapat dikunci", "Tombol kunci aktif…") hanya untuk
 * pengguna yang boleh mengunci (`canPrepare`); pengguna hanya-baca (Staf) melihat status syarat tanpa ajakan.
 */
export function openingPreviewStatus(failedChecks: number, canPrepare: boolean): string {
  if (canPrepare) return failedChecks === 0 ? "Semua syarat terpenuhi; saldo awal dapat dikunci." : `Tombol kunci aktif setelah ${failedChecks} syarat di bagian 9 terpenuhi.`;
  return failedChecks === 0 ? "Semua syarat di bagian 9 terpenuhi." : `${failedChecks} syarat di bagian 9 belum terpenuhi.`;
}
