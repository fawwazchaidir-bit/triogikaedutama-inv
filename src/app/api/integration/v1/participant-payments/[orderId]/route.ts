import { machineRoute } from "@/server/integration/machine-route";
import { prisma } from "@/server/db";
import { getParticipantPaymentStatus } from "@/server/services/participant-payments";

/** GET /api/integration/v1/participant-payments/{orderId} — status ringkas invoice & pembayaran satu pesanan. 404 INVOICE_NOT_FOUND bila belum ada ATAU pesanan itu dibuat kredensial lain (pesanan terikat kredensial pembuatnya, R7-C5). */
export const GET = machineRoute<{ orderId: string }>({ scope: "participant-payments:read" }, async ({ params, principal }) =>
  getParticipantPaymentStatus(prisma, params.orderId, principal.clientId),
);
