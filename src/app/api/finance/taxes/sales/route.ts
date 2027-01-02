import { route } from "@/server/http";
import { getSalesReport } from "@/server/services/pkp-status";

/** Laporan Penjualan bulanan (dasar pajak) + Pendapatan Diakui + indikator omzet vs Rp4,8 M (#129). `?year=YYYY` (bawaan: tahun berjalan). */
export const GET = route(({ req, actor }) => getSalesReport(actor, { year: new URL(req.url).searchParams.get("year") ?? undefined }));
