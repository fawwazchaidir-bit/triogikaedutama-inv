import "server-only";
import { drainOutbox, enqueueOverdueDigest, enqueueSettlementDigest, pruneOutbox, pushConfig } from "./services/push";

/**
 * Pengirim latar belakang notifikasi desktop: satu putaran per 10 detik per proses (aman dijalankan di banyak proses — klaim memakai FOR UPDATE SKIP LOCKED).
 * Juga memicu ringkasan jatuh tempo harian dan ringkasan pencocokan settlement Midtrans harian (R7-C2; keduanya idempoten lewat kunci unik per hari) dan membuang riwayat lama. Dimulai dari instrumentation.ts saat server menyala;
 * tanpa kunci VAPID tidak ada yang berjalan.
 */
const G = globalThis as unknown as { __pushDispatcher?: ReturnType<typeof setInterval> };
const TICK_MS = 10_000;

export function startPushDispatcher(): void {
  if (G.__pushDispatcher) return;
  let enabled = false;
  try { enabled = pushConfig().enabled; } catch (e) { console.error("[push] konfigurasi tidak valid:", e instanceof Error ? e.message : e); return; }
  if (!enabled) return;
  let running = false;
  let lastDigest = 0;
  let lastPrune = 0;
  const tick = async () => {
    if (running) return;
    running = true;
    try {
      const now = Date.now();
      if (now - lastDigest > 5 * 60_000) {
        lastDigest = now;
        // Dua ringkasan berdiri sendiri: kegagalan salah satunya tidak menahan yang lain (dicoba lagi pada putaran lima menit berikutnya).
        for (const [nama, kerja] of [["jatuh tempo", enqueueOverdueDigest], ["settlement Midtrans", enqueueSettlementDigest]] as const) {
          try { await kerja(); } catch (e) { console.error(`[push] ringkasan ${nama} gagal:`, e instanceof Error ? e.message : e); }
        }
      }
      await drainOutbox();
      if (now - lastPrune > 3_600_000) { lastPrune = now; await pruneOutbox(); }
    } catch (e) {
      console.error("[push] putaran pengirim gagal:", e instanceof Error ? e.message : e);
    } finally { running = false; }
  };
  G.__pushDispatcher = setInterval(() => void tick(), TICK_MS);
  G.__pushDispatcher.unref?.();
  void tick();
  console.log("[push] pengirim notifikasi desktop aktif");
}
