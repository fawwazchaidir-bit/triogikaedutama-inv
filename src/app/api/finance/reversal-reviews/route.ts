import { route } from "@/server/http";
import { listReversalReviews } from "@/server/services/reversal-review";

/** Pembalikan atas pembayaran yang dilewati buku (sebelum saldo awal): daftar + bukti + dampak. `?status=PENDING|DECIDED|ALL`. */
export const GET = route(({ req, actor }) => listReversalReviews(actor, { status: new URL(req.url).searchParams.get("status") ?? undefined }));
