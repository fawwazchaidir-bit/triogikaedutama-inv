import { route } from "@/server/http";
import { parseQuery } from "@/server/query";
import { freezeMonthSchema, getAccrualFreezeChecklist } from "@/server/services/accrual-periods";

/** Daftar periksa "Bekukan buku akrual bulan …" (WP-10): bulan yang buku kasnya sudah ditutup sebelum saldo awal akrual dikunci. */
export const GET = route(({ req, actor }) => getAccrualFreezeChecklist(actor, parseQuery(req, freezeMonthSchema)));
