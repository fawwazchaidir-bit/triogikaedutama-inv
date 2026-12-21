import "server-only";
import { assertCan, type Actor } from "../actor";
import { env } from "../env";
import { AppError } from "../errors";
import { parseInput } from "../validate";
import { dashboardQuerySchema } from "./dashboard";
import { getAccrualStartDate } from "./accrual-settings";
import { loadAccrualGl, reviewAlert } from "./accrual-ledger";
import { accrualDashboardFigures, type AccrualDashboardFigures } from "@/lib/accounting/accrual/dashboard";
import { todayIso } from "@/lib/format";

/**
 * Keputusan #94 (WP-11): bagian "Ringkasan buku akrual" di dashboard. Gerbang murah lebih dulu (tanpa memuat buku): buku akrual belum aktif,
 * rentang seluruhnya sebelum S, rentang di masa depan, atau filter pelanggan/nomor invoice aktif → tanpa angka. Selain itu satu `loadAccrualGl`
 * per tampilan (dimuat di dalam <Suspense>: tile lama tampil lebih dulu). Galat apa pun menjadi status "error" — dashboard lama tetap utuh.
 */
export type DashboardAccrual =
  | { status: "inactive" }
  | { status: "before-start"; startDate: string }
  | { status: "future" }
  | { status: "filtered" }
  | { status: "error"; message: string }
  | ({ status: "ok"; startDate: string; alert: string | null } & AccrualDashboardFigures);

export async function getDashboardAccrual(actor: Actor, raw: unknown, months: readonly string[]): Promise<DashboardAccrual> {
  // R6-B6 (audit PR #6 A-13): izin & isian juga di dalam try — galatnya menjadi status "error" pada section ini, tidak menjatuhkan dashboard.
  try {
    assertCan(actor, "dashboard:view");
    assertCan(actor, "finance:view");
    const f = parseInput(dashboardQuerySchema, raw);
    const today = todayIso(env().APP_TIMEZONE);
    const from = f.from ?? `${today.slice(0, 4)}-01-01`;
    const to = f.to ?? today;
    const asOf = to < today ? to : today;
    const S = await getAccrualStartDate();
    if (!S) return { status: "inactive" };
    if (from > today) return { status: "future" };
    if (asOf < S) return { status: "before-start", startDate: S };
    if (f.customerId || f.q) return { status: "filtered" }; // aturan sama dengan getDashboard (q tidak dipangkas)
    const gl = await loadAccrualGl(asOf);
    return { status: "ok", startDate: S, alert: reviewAlert(gl, asOf), ...accrualDashboardFigures(gl.lines, gl.coa, S, from, asOf, months) };
  } catch (e) {
    if (e instanceof AppError) return { status: "error", message: e.message };
    console.error("[dashboard-akrual]", e);
    return { status: "error", message: "Buku akrual tidak dapat dimuat; hubungi Administrator." };
  }
}
