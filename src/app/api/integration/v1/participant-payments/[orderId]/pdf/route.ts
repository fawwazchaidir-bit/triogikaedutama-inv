import { machineRoute } from "@/server/integration/machine-route";
import { prisma } from "@/server/db";
import { getParticipantPaymentPdf } from "@/server/services/participant-payments";

/**
 * GET /api/integration/v1/participant-payments/{orderId}/pdf — PDF TERKINI pesanan: INVOICE (belum lunas) atau KWITANSI + LUNAS (lunas),
 * sebagai JSON base64 (lapisan mesin hanya menjawab JSON). Ambil ulang setelah setiap pembayaran baru.
 */
export const GET = machineRoute<{ orderId: string }>({ scope: "participant-payments:read" }, async ({ params }) =>
  getParticipantPaymentPdf(prisma, params.orderId),
);
