import { z } from "zod";
import { ApiResult, readJson, route } from "@/server/http";
import { commitOpeningImport } from "@/server/services/accrual-opening";

/** Terapkan impor CSV (semua baris atau tidak sama sekali). ID permintaan WAJIB; kirim ulang dengan isi sama → 200 hasil pertama. */
export const POST = route(async ({ req, actor }) => {
  const r = await commitOpeningImport(actor, await readJson(req, z.unknown(), 2_500_000));
  return new ApiResult(r, r.replayed ? 200 : 201);
});
