import { route } from "@/server/http";
import { getAccrualOpeningWizard } from "@/server/services/accrual-opening";

/** Data wizard saldo awal akrual (pratinjau; Staf hanya-baca). */
export const GET = route(({ actor }) => getAccrualOpeningWizard(actor));
