/** Dijalankan Next.js sekali saat server menyala. Memulai pengirim notifikasi desktop (hanya runtime Node; tanpa kunci VAPID tidak melakukan apa pun). */
export async function register(): Promise<void> {
  if (process.env.NEXT_RUNTIME !== "nodejs") return;
  // B-17 (P1): gagal saat start (bukan di permintaan pertama) bila zona waktu tidak sama dengan yang dipakai aturan buku akrual di database.
  const tz = process.env.APP_TIMEZONE?.trim();
  if (tz && tz !== "Asia/Jakarta") throw new Error(`APP_TIMEZONE harus "Asia/Jakarta" (atau dikosongkan), bukan "${tz}": aturan buku akrual di database memakai zona itu (B-17).`);
  const { startPushDispatcher } = await import("./server/push-dispatcher");
  startPushDispatcher();
}
