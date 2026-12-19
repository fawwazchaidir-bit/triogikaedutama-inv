import { machineRoute } from "@/server/integration/machine-route";
import { ApiResult, created } from "@/server/http";
import { participantPaymentSchema, receiveParticipantPayment } from "@/server/services/participant-payments";

/**
 * POST /api/integration/v1/participant-payments — web utama melaporkan SATU pembayaran peserta (Midtrans) yang sudah terverifikasi.
 * Satu transaksi: pelanggan + produk + invoice terbit + pembayaran. 201 = pembayaran baru dicatat; 200 = ID pembayaran sama sudah tercatat (tidak ganda).
 * Wajib Idempotency-Key (perilaku lapisan mesin). Kontrak: docs/INTEGRASI-WEB-UTAMA.md.
 */
export const POST = machineRoute({ scope: "participant-payments:write" }, async ({ principal, rawBody, json }) => {
  const result = await receiveParticipantPayment(principal, { rawBody, parse: () => json(participantPaymentSchema) });
  return result.status === 201 ? created(result.data) : new ApiResult(result.data, 200);
});
