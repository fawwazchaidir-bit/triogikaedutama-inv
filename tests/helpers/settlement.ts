import { prisma } from "@/server/db";
import { seedFixtures, type Fixtures } from "./db";
import { markClearing } from "./clearing";
import type { MachineCreds } from "./machine";
import { GO_LIVE, OPENING, extIdOf, makeCallers, merge, orderOf, payloadAhead as payload, type Json } from "./participant-payload";
import { createApiClient } from "@/server/services/integration-clients";
import { importSettlementCsv } from "@/server/services/integration-settlement";

/**
 * Dunia uji pencocokan settlement (R7-C2 bagian 2): fixture + akun penampung Midtrans + kredensial web, pembayaran web NYATA lewat route mesin bertanda tangan,
 * dan pembantu untuk mengatur umur (`paidAt` pada baris pencocokan) serta mengimpor laporan CSV sintetis. Dipakai tes halaman dan tes lonceng/ringkasan harian.
 * Tidak ada berkas Midtrans nyata di sini: CSV dirakit dari baris sintetis.
 */
export interface Web { paymentId: string; invoiceId: string; orderId: string; externalId: string; midtransOrderId: string }
export interface SettlementWorld {
  fx: Fixtures;
  creds: MachineCreds & { id: string; systemUserId: string | null };
  /** Pembayaran web NYATA (DP Rp1.000.000, bruto Rp1.004.440 secara bawaan). `mid` = order id Midtrans yang dikirim web. */
  web: (mid: string, over?: Json, trx?: string) => Promise<Web>;
}

export async function settlementWorld(): Promise<SettlementWorld> {
  const fx = await seedFixtures({ finance: true, openingDate: OPENING });
  const coa = await prisma.coaAccount.create({ data: { code: "1-1210", name: "Midtrans (dalam penyelesaian)", type: "ASET", manualEntry: false } });
  const acct = await prisma.cashAccount.create({
    data: { name: "Midtrans (dalam penyelesaian)", kind: "BANK", coaAccountId: coa.id, openingBalance: 0n, openingDate: new Date(`${OPENING}T00:00:00.000Z`) },
  });
  await markClearing(fx.admin, acct.id);
  const { client, secret } = await createApiClient(fx.admin, { name: "Web utama — pembayaran peserta", scopes: ["participant-payments:write", "participant-payments:read"], receivingCashAccountId: acct.id, goLiveDate: GO_LIVE });
  const row = await prisma.apiClient.findUniqueOrThrow({ where: { id: client.id } });
  const creds = { keyId: client.keyId, secret, id: client.id, systemUserId: row.systemUserId };
  const { post } = makeCallers(() => creds);
  const web: SettlementWorld["web"] = async (mid, over = {}, trx = `${mid.toLowerCase()}-trx`) => {
    const p = payload(merge({ payment: { midtrans: { orderId: mid, transactionId: trx } } }, over));
    const r = await post(p);
    if (r.status !== 201) throw new Error(`pembayaran web ${mid} gagal (${r.status}): ${JSON.stringify(r.body)}`);
    const data = r.body.data as { payment: { id: string }; invoice: { id: string } };
    return { paymentId: data.payment.id, invoiceId: data.invoice.id, orderId: orderOf(p), externalId: extIdOf(p), midtransOrderId: mid };
  };
  return { fx, creds, web };
}

/** Atur waktu bayar (dasar umur "belum dicocokkan") pada baris pencocokan; `null` = tidak diketahui. Hanya mengubah baris pencocokan, bukan pembayarannya. */
export async function setPaidAt(midtransOrderId: string, iso: string | null): Promise<void> {
  const r = await prisma.integrationSettlementMatch.updateMany({ where: { midtransOrderId }, data: { paidAt: iso === null ? null : new Date(iso) } });
  if (r.count !== 1) throw new Error(`baris pencocokan ${midtransOrderId} tidak ditemukan`);
}

/** Baris CSV sintetis (urutan kolom tetap): Order ID, Transaction ID, Payment Type, Settlement Time, Gross Amount, Status. */
export const csvLine = (orderId: string, trx: string, gross: string, status = "settlement"): string => `${orderId},${trx},bank_transfer,2027-02-02 03:00:00,${gross},${status}`;
export const csv = (...rows: string[]): string => ["Order ID,Transaction ID,Payment Type,Settlement Time,Gross Amount,Status", ...rows].join("\n");
let fileSeq = 0;
/** Impor CSV sintetis sebagai `actor`; nama berkas dibuat unik (isi tetap menentukan idempotensi). */
export const importCsv = (actor: Fixtures["admin"], text: string, fileName = `settlement-${++fileSeq}.csv`) => importSettlementCsv(actor, { fileName, text });
