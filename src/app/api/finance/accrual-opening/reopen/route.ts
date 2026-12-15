import { z } from "zod";
import { readJson, route } from "@/server/http";
import { reopenAccrualOpening } from "@/server/services/accrual-opening";

/** Buka kembali kunci saldo awal akrual (`accrual:open`, alasan wajib, audit). */
export const POST = route(async ({ req, actor }) => reopenAccrualOpening(actor, await readJson(req, z.unknown())));
