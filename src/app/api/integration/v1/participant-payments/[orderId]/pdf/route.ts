import { machineRoute } from "@/server/integration/machine-route";
import { prisma } from "@/server/db";
import { getParticipantPaymentPdf } from "@/server/services/participant-payments";

/**
 * GET /api/integration/v1/participant-payments/{orderId}/pdf — PDF TERKINI pesanan: INVOICE (belum lunas) atau KWITANSI + LUNAS (lunas),
 * sebagai JSON base64 (lapisan mesin hanya menjawab JSON). Ambil ulang setelah setiap pembayaran baru.
 * Hanya untuk kredensial pembuat pesanan: pesanan kredensial lain dijawab 404 INVOICE_NOT_FOUND, sama dengan pesanan yang belum ada (R7-C5).
 */
export const GET = machineRoute<{ orderId: string }>({ scope: "participant-payments:read" }, async ({ params, principal }) =>
  getParticipantPaymentPdf(prisma, params.orderId, principal.clientId),
);
