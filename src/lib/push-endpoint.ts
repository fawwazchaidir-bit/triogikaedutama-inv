/**
 * Endpoint push yang diterima server HARUS milik layanan push resmi peramban. Tanpa pagar ini, pengguna yang sudah masuk dapat mendaftarkan alamat internal
 * sehingga server kita mengirim POST ke jaringan dalam (SSRF). Aturan: skema https, tanpa kredensial/port aneh, dan host berakhiran salah satu layanan di bawah.
 */
export const PUSH_SERVICE_SUFFIXES = [
  "fcm.googleapis.com",          // Chrome, Edge (Chromium), Brave, Opera
  "push.services.mozilla.com",   // Firefox
  "notify.windows.com",          // Edge/Windows (WNS)
  "push.apple.com",              // Safari (macOS/iOS)
] as const;

export function isAllowedPushEndpoint(endpoint: string, extraSuffixes: readonly string[] = []): boolean {
  if (typeof endpoint !== "string" || endpoint.length > 2048) return false;
  let u: URL;
  try { u = new URL(endpoint); } catch { return false; }
  if (u.protocol !== "https:" || u.username || u.password) return false;
  if (u.port && u.port !== "443") return false;
  const host = u.hostname.toLowerCase();
  return [...PUSH_SERVICE_SUFFIXES, ...extraSuffixes].some((s) => host === s || host.endsWith(`.${s}`));
}

/** Label perangkat yang ramah dibaca dari User-Agent ("Chrome di Windows"); hanya untuk tampilan, tidak untuk keputusan keamanan. */
export function deviceLabel(userAgent: string | null | undefined): string {
  const ua = userAgent ?? "";
  const browser = /Edg\//.test(ua) ? "Edge" : /OPR\//.test(ua) ? "Opera" : /Firefox\//.test(ua) ? "Firefox" : /Chrome\//.test(ua) ? "Chrome" : /Safari\//.test(ua) ? "Safari" : "Peramban";
  const os = /Windows/.test(ua) ? "Windows" : /Android/.test(ua) ? "Android" : /iPhone|iPad|iOS/.test(ua) ? "iOS" : /Mac OS X|Macintosh/.test(ua) ? "macOS" : /Linux|X11/.test(ua) ? "Linux" : "";
  return os ? `${browser} di ${os}` : browser;
}
