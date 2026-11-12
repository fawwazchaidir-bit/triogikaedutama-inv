/**
 * Penyimpanan pengiriman yang BELUM terkonfirmasi (koneksi putus / halaman dimuat ulang) untuk dialog yang memakai ID permintaan (anti-ganda).
 * Hanya konvensi kecil di atas localStorage; semua akses dibungkus try/catch (mode privat / penyimpanan diblokir → pemulihan dinonaktifkan).
 */
const TTL_MS = 24 * 3_600_000;
export interface PendingBase { key: string; savedAt: number }

export function loadPending<T extends PendingBase>(storageKey: string): T | null {
  try {
    const raw = localStorage.getItem(storageKey);
    if (!raw) return null;
    const p = JSON.parse(raw) as T;
    if (!p?.key || Date.now() - p.savedAt > TTL_MS) { localStorage.removeItem(storageKey); return null; }
    return p;
  } catch { return null; }
}
export function savePending<T extends PendingBase>(storageKey: string, p: T): void {
  try { localStorage.setItem(storageKey, JSON.stringify(p)); } catch { /* penyimpanan tidak tersedia */ }
}
export function clearPending(storageKey: string): void {
  try { localStorage.removeItem(storageKey); } catch { /* abaikan */ }
}
