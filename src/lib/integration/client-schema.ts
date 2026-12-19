import { isIP } from "node:net";
import { z } from "zod";
import { SCOPE_IDS } from "./scopes";
import { isValidIsoDate } from "@/lib/finance/due-date";
import { isoDate, uuid } from "@/lib/validation/common";

/**
 * Skema masukan kredensial integrasi (murni, tanpa akses DB/server agar mudah diuji unit). Dipakai `integration-clients.ts` (diekspor ulang dari sana).
 */

const scopesSchema = z.array(z.enum(SCOPE_IDS)).max(SCOPE_IDS.length).transform((a) => [...new Set(a)]);
const ipsSchema = z.array(z.string().trim().refine((v) => isIP(v) !== 0, "Alamat IP tidak valid")).max(20).transform((a) => [...new Set(a)]);

const rateLimitSchema = z.coerce.number().int().min(10, "Minimal 10 per menit").max(6000);
/** Pengaturan penerimaan pembayaran: `undefined` = tidak berubah, `null` = hapus. SENGAJA tanpa `.default()` (lihat catatan di `apiClientUpdateSchema`). */
const receivingAccountSchema = uuid.nullable().optional();
const goLiveSchema = isoDate
  .refine(isValidIsoDate, "Tanggal go-live tidak valid")
  .refine((d) => d >= "2000-01-01" && d <= "2100-12-31", "Tahun di luar jangkauan")
  .nullable()
  .optional();

/** Bentuk dasar TANPA nilai bawaan: dipakai apa adanya oleh pembaruan parsial. */
const clientShape = {
  name: z.string().trim().min(3, "Nama minimal 3 karakter").max(80),
  description: z.string().trim().max(300).optional().nullable().transform((v) => v || null),
  scopes: scopesSchema,
  allowedIps: ipsSchema,
  rateLimitPerMinute: rateLimitSchema,
  receivingCashAccountId: receivingAccountSchema,
  goLiveDate: goLiveSchema,
};

export const apiClientCreateSchema = z.object({
  ...clientShape,
  allowedIps: ipsSchema.default([]),
  rateLimitPerMinute: rateLimitSchema.default(120),
});
/**
 * Pembaruan PARSIAL: hanya field yang dikirim yang berubah. Dibangun dari bentuk dasar tanpa `.default()`, karena di zod `.partial()` pada
 * field ber-`.default()` tetap menerapkan nilai bawaannya — PATCH `{ name }` dulu diam-diam mengosongkan daftar IP dan mengembalikan batas laju ke 120.
 */
export const apiClientUpdateSchema = z.object(clientShape).partial();
