import { z } from "zod";
import { readJson, route } from "@/server/http";
import { getTestDataStatus, markPaymentAsTestData } from "@/server/services/test-data-review";

/** GET: keadaan penandaan "data uji" + syarat kelayakan SAAT INI (dibaca langsung dari data). */
export const GET = route<{ id: string }>(({ actor, params }) => getTestDataStatus(actor, params.id));

/** POST `{ reason, confirmed: true, requestKey? }`: tandai sebagai data uji yang sudah diperiksa (Finance Manager / Administrator). Hanya menutup pemeriksaan; pembukuan tidak berubah. */
export const POST = route<{ id: string }>(async ({ req, actor, params }) => markPaymentAsTestData(actor, params.id, await readJson(req, z.unknown())));
