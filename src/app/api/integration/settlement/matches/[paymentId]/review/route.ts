import { created, readJson, route } from "@/server/http";
import { reviewSettlementMatch } from "@/server/services/integration-settlement-review";
import { z } from "zod";

/**
 * Catatan tinjauan settlement (R7-E8; keputusan #121) atas SATU pembayaran web yang SELISIH atau BELUM_DICOCOKKAN: `{ "reason": "≥ 5 karakter", "reasonAtReview": "<keadaan yang dilihat>" }`.
 * `201` bila catatan baru ditulis; `200` bila permintaan identik dengan catatan terbaru yang masih berlaku (tidak menggandakan). Izin `integration:settlement` (Administrator & Finance Manager).
 * Tidak ada endpoint ubah/hapus: catatan append-only.
 */
export const POST = route<{ paymentId: string }>(async ({ req, actor, params }) => {
  const r = await reviewSettlementMatch(actor, params.paymentId, await readJson(req, z.unknown()));
  return r.created ? created(r) : r;
});
