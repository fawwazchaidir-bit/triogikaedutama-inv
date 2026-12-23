import { machineCall, type MachineCreds, type MachineReqOpts } from "./machine";
import { D, merge, type Json } from "./participant-payload";
import { POST } from "@/app/api/integration/v1/lms-sales/route";

/**
 * Pembantu tes penerima penjualan checkout LMS (LMS-F1…F8). Badan PERSIS bentuk kontrak final LMS (`SalePayloadBuilder.php`, urutan kunci sama), tanggal relatif
 * terhadap hari ini agar tes tidak membusuk: dibayar D(2) 14:03:22 WIB, akses 365 hari mulai saat bayar.
 */
export const LMS_PATH = "/api/integration/v1/lms-sales";

/** Tanggal ISO WIB `n` hari setelah tanggal `iso` (YYYY-MM-DD). */
const shift = (iso: string, n: number) => new Date(Date.parse(`${iso}T00:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);
export const PAID_DATE = D(2);
export const PAID_AT = `${PAID_DATE}T14:03:22+07:00`;
export const ACCESS_END = `${shift(PAID_DATE, 365)}T14:03:22+07:00`;
/** Hari terakhir masa akses = tanggal akhir − 1 (programEnd). */
export const PROGRAM_END = shift(PAID_DATE, 364);

let seq = 4_000;
export const nextTxId = () => ++seq;

export function lmsItem(over: Json = {}): Json {
  return merge({
    product_code: "EL-PTOT-L4", lms_course_id: 123, title: "E-Learning Professional Trainer ToT Level 4", list_price: 299_000, discount: 0, net_amount: 299_000,
    access_start: PAID_AT, access_end: ACCESS_END,
  }, over);
}

/** Penjualan satu kursus Rp299.000 (contoh kontrak LMS §3). `items` mengganti seluruh daftar bila diberikan. */
export function lmsSale(over: Json = {}, id: number = nextTxId()): Json {
  const { items, ...rest } = over;
  const base: Json = {
    event: "sale.paid", source: "lms_checkout", lms_transaction_id: id, order_id: `LMS-TRX-${id}`, midtrans_transaction_id: `mt-${id}-abcd`,
    paid_at: PAID_AT, payment_method: "qris", gross_amount: 299_000, voucher_code: null,
    buyer: { name: "Nama Pembeli", email: "pembeli@contoh.id" }, company: null,
    items: items ?? [lmsItem()],
  };
  return merge(base, rest);
}
export const txIdOf = (p: Json) => p.lms_transaction_id as number;
export const keyOf = (p: Json, r?: number) => `lms-tx:${txIdOf(p)}${r ? `:r${r}` : ""}`;

export function makeLmsCaller(getCreds: () => MachineCreds) {
  return (p: Json, o: Partial<MachineReqOpts> = {}, c: MachineCreds = getCreds()) => machineCall(POST, c, { path: LMS_PATH, json: p, idem: keyOf(p), ...o });
}
