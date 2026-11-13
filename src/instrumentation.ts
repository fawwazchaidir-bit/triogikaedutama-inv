/** Dijalankan Next.js sekali saat server menyala. Memulai pengirim notifikasi desktop (hanya runtime Node; tanpa kunci VAPID tidak melakukan apa pun). */
export async function register(): Promise<void> {
  if (process.env.NEXT_RUNTIME !== "nodejs") return;
  const { startPushDispatcher } = await import("./server/push-dispatcher");
  startPushDispatcher();
}
