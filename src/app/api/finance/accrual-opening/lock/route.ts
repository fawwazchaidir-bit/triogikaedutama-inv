import { z } from "zod";
import { readJson, route } from "@/server/http";
import { lockAccrualOpening } from "@/server/services/accrual-opening";

/** Kunci saldo awal akrual (`accrual:open`): pemeriksaan WAJIB + pernyataan FM; 409 bila syarat belum terpenuhi / angka berubah sejak dibuka. */
export const POST = route(async ({ req, actor }) => lockAccrualOpening(actor, await readJson(req, z.unknown())));
