import { expect, type APIRequestContext } from "@playwright/test";

/**
 * R7-F4 (temuan audit tahap 2 T2-4, keputusan CEO #108): akun penampung payment gateway wajib memakai akun bagan KHUSUS — `designateClearingAccount` menolak akun yang akun bagannya
 * dipakai akun kas/bank lain (mis. 1-1200 milik Bank Mandiri IDR; saldo Midtrans akan bercampur dengan saldo bank di buku besar dan neraca). Spesifikasi yang membuat akun penampung
 * karena itu membuat akun bagan aset lancar BARU lebih dulu, persis langkah Administrator di Pengaturan → Keuangan → Bagan akun: kode bebas berikutnya mulai 1-1210 (kode yang sudah
 * dipakai spesifikasi lain atau data demo dilewati), jenis Aset, bukan akun yang dapat dipilih pada entri kas manual. `request` harus milik Administrator (izin `finance:manage`).
 */
export async function createClearingCoa(request: APIRequestContext, name: string): Promise<string> {
  const used = new Set(((await (await request.get("/api/finance/coa")).json()).data as { code: string }[]).map((c) => c.code));
  for (let n = 1210; n <= 1299; n++) {
    const code = `1-${n}`;
    if (used.has(code)) continue;
    const r = await request.post("/api/finance/coa", { headers: { Origin: "http://127.0.0.1:3100" }, data: { code, name, type: "ASET", manualEntry: false } });
    expect(r.status(), await r.text()).toBe(201);
    return (await r.json()).data.id as string;
  }
  throw new Error("Kode akun bagan 1-1210…1-1299 sudah habis dipakai.");
}
