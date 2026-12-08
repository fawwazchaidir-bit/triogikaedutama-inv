import { z } from "zod";
import { readJson, route } from "@/server/http";
import { freezeAccrualPeriod } from "@/server/services/accrual-periods";

/** Bekukan buku akrual satu bulan yang buku kasnya sudah ditutup (WP-10; Finance Manager/Admin, berurutan, alasan wajib). */
export const POST = route(async ({ req, actor }) => freezeAccrualPeriod(actor, await readJson(req, z.unknown())));
