import { randomUUID } from "node:crypto";
import { todayIso } from "@/lib/format";
import { machineCall, type MachineCreds, type MachineReqOpts } from "./machine";
import { POST } from "@/app/api/integration/v1/participant-payments/route";
import { GET as GET_STATUS } from "@/app/api/integration/v1/participant-payments/[orderId]/route";
import { GET as GET_PDF } from "@/app/api/integration/v1/participant-payments/[orderId]/pdf/route";

/**
 * Pembantu bersama tes pembayaran peserta (web utama → FMS): tanggal relatif (bukan contoh 2027 di dokumen agar tes tidak membusuk), payload sah, dan pemanggil
 * route mesin bertanda tangan. Dipakai `participant-payments.test.ts` (era-agnostik) dan `participant-payments-eras.test.ts` (dua era).
 */
export const TODAY = todayIso("Asia/Jakarta");
export const addDays = (iso: string, n: number) => new Date(Date.parse(`${iso}T00:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);
/** `n` hari sebelum hari ini (WIB). */
export const D = (n: number) => addDays(TODAY, -n);
export const OPENING = D(60);
export const GO_LIVE = D(30);

/** Hari pertama bulan kalender `k` bulan dari bulan `iso` (k boleh negatif). */
const monthStart = (iso: string, k: number): string => new Date(Date.UTC(Number(iso.slice(0, 4)), Number(iso.slice(5, 7)) - 1 + k, 1)).toISOString().slice(0, 10);
/**
 * Jadwal program contoh yang TIDAK MEMBUSUK: selalu di bulan kalender kedua sesudah bulan ini, sehingga SELALU di depan hari ini maupun S = besok (program menyentuh S,
 * invoice hari ini tidak mengakui hari program mana pun). Tanggal 15–19 satu bulan = satu segmen pengakuan. Pada 20 Des 2026 hasilnya Februari 2027 (contoh kontrak §10);
 * pada tanggal lain bulan/tahunnya bergeser, angka hitung tangan tidak.
 */
export const PROG_MONTH = monthStart(TODAY, 2).slice(0, 7);
export const PROG_START = `${PROG_MONTH}-15`;
export const PROG_END = `${PROG_MONTH}-19`;
/** Sehari sebelum program selesai (saldo pengakuan belum berubah). */
export const PROG_BEFORE_END = `${PROG_MONTH}-18`;
/** Akhir bulan program, dan program lintas bulan 4 hari: hari terakhir bulan itu + tanggal 1–3 bulan berikutnya (1 hari di bulan pertama, 3 hari di bulan kedua; tanpa bergantung panjang bulan). */
export const PROG_MONTH_END = addDays(monthStart(TODAY, 3), -1);
export const CROSS_START = PROG_MONTH_END;
export const CROSS_END = `${monthStart(TODAY, 3).slice(0, 7)}-03`;
export const CROSS_MONTH_END = addDays(monthStart(TODAY, 4), -1);

export const BASE = "/api/integration/v1/participant-payments";

export type Json = Record<string, unknown>;
export const isObj = (v: unknown): v is Json => typeof v === "object" && v !== null && !Array.isArray(v);
export function merge<T>(base: T, over: unknown): T {
  if (!isObj(base) || !isObj(over)) return (over === undefined ? base : over) as T;
  const out: Json = { ...base };
  for (const [k, v] of Object.entries(over)) out[k] = v === undefined ? undefined : merge(out[k], v);
  return out as T;
}

/** Payload sah: DP Rp1.000.000 dari total Rp3.250.000 (harga 3.500.000 − diskon 250.000), dibayar D(2) 14:03 WIB; jadwal program 15–19 Feb 2027 (TEKS saja bagi tes era kas; tes era akrual memakai `payloadAhead` agar tidak membusuk). */
export function payload(over: Json = {}, orderId: string = randomUUID()): Json {
  const base: Json = {
    registration: {
      orderId, registeredAt: `${D(2)}T13:58:41+07:00`,
      participant: { name: "Budi Santoso", email: "budi@example.com", phone: "08123456789", institution: "PT Maju Jaya" },
      program: { id: 17, title: "Training of Trainers BNSP", scheduleId: 42, scheduleStart: "2027-02-15", scheduleEnd: "2027-02-19" },
      pricing: { programPrice: 3_500_000, discountAmount: 250_000, promoCode: "ALUMNI25", totalBill: 3_250_000 },
    },
    payment: {
      externalId: `midtrans:${orderId}`, kind: "dp", amount: 1_000_000, serviceFee: 4_440, grossAmount: 1_004_440, method: "bank_transfer",
      paidAt: `${D(2)}T14:03:22+07:00`, source: "midtrans", midtrans: { orderId, transactionId: `trx-${orderId.slice(0, 8)}`, transactionStatus: "settlement" },
    },
  };
  return merge(base, over);
}
/** `payload()` dengan jadwal program RELATIF (PROG_START..PROG_END): untuk tes era akrual yang angkanya bergantung pada tanggal program terhadap hari ini dan S. */
export const payloadAhead = (over: Json = {}, orderId: string = randomUUID()): Json =>
  payload(merge({ registration: { program: { scheduleStart: PROG_START, scheduleEnd: PROG_END } } }, over), orderId);
export const orderOf = (p: Json) => (p.registration as { orderId: string }).orderId;
export const extIdOf = (p: Json) => (p.payment as { externalId: string }).externalId;
/** Payload event BERIKUTNYA untuk pesanan yang sama: ID pembayaran & transaksi baru. */
export const next = (p: Json, over: Json = {}): Json => {
  const id = randomUUID();
  return merge(merge(p, { payment: { externalId: `midtrans:${id}`, midtrans: { transactionId: `trx-${id.slice(0, 8)}` } } }), over);
};

/** Pemanggil route mesin bertanda tangan; kredensial dibaca saat dipanggil (`getCreds`) agar dapat diganti per tes. */
export function makeCallers(getCreds: () => MachineCreds) {
  return {
    post: (p: unknown, o: Partial<MachineReqOpts> = {}, c: MachineCreds = getCreds()) => machineCall(POST, c, { path: BASE, json: p, ...o }),
    getStatus: (orderId: string, c: MachineCreds = getCreds()) => machineCall(GET_STATUS, c, { method: "GET", path: `${BASE}/${orderId}` }, { params: Promise.resolve({ orderId }) }),
    getPdf: (orderId: string, c: MachineCreds = getCreds()) => machineCall(GET_PDF, c, { method: "GET", path: `${BASE}/${orderId}/pdf` }, { params: Promise.resolve({ orderId }) }),
  };
}
