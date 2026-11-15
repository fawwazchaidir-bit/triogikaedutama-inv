import { z } from "zod";
import { readJson, route } from "@/server/http";
import { reopenTestDataReview } from "@/server/services/test-data-review";

/** POST `{ reason, requestKey? }`: buka kembali penandaan data uji (alasan wajib). Keputusan lama tetap tersimpan sebagai riwayat. */
export const POST = route<{ id: string }>(async ({ req, actor, params }) => reopenTestDataReview(actor, params.id, await readJson(req, z.unknown())));
