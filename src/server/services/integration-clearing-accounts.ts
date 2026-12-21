import "server-only";
import { z } from "zod";
import { prisma, transaction, type Tx } from "../db";
import { Errors } from "../errors";
import { parseInput } from "../validate";
import { assertCan, type Actor } from "../actor";
import { writeAudit } from "../audit";
import { dateToIso } from "../json";
import { uuid } from "@/lib/validation/common";

/**
 * ═══════════ AKUN PENAMPUNG PAYMENT GATEWAY (keputusan CEO #108) ═══════════
 * Pembayaran peserta dari website WAJIB dicatat ke akun penampung "Midtrans (dalam penyelesaian)", bukan ke rekening bank biasa: uang Midtrans baru masuk
 * ke bank pada hari pencairan (T+n), dan pencairan itu dicatat Finance sebagai Transfer. Karena itu hanya akun yang DITETAPKAN Administrator sebagai
 * "akun penampung payment gateway" yang boleh menjadi akun penerima kredensial integrasi.
 *
 * Penanda disimpan di tabel INTEGRASI `integration_clearing_accounts` (kunci utama = akunnya), BUKAN kolom di `cash_accounts` — tabel kas lama tidak disentuh.
 * Pagar ada di dua tempat: (1) saat kredensial disimpan (`validateReceiving` di integration-clients.ts) dan (2) saat pembayaran diproses
 * (`precheckAccount` di participant-payments.ts; kredensial lama yang akunnya belum/tidak lagi bertanda ditolak ACCOUNT_NOT_CONFIGURED → kotak Pengecualian).
 * Penanda tidak dapat dicabut selama kredensial AKTIF masih memakai akunnya. Hanya Administrator (`integration:manage`); setiap tetapan/pencabutan diaudit.
 *
 * Penguncian (READ COMMITTED): tetapkan/cabut mengunci baris akun FOR UPDATE; menyimpan kredensial & memproses pembayaran mengunci akun FOR SHARE sebelum membaca
 * penanda. Jadi pencabutan yang berbarengan dengan penyimpanan kredensial berujung salah satu ditolak (kredensial baru melihat penanda hilang, atau pencabutan
 * melihat kredensial yang baru tersimpan) — tidak pernah kedua-duanya lolos.
 */

export const clearingDesignateSchema = z.object({ cashAccountId: uuid });
export const clearingRevokeSchema = z.object({ reason: z.string().trim().min(5, "Alasan minimal 5 karakter").max(300) });

export interface ClearingAccountDto {
  cashAccountId: string;
  name: string;
  kind: "KAS" | "BANK";
  isActive: boolean;
  /** Tanggal saldo awal akun (YYYY-MM-DD). */
  openingDate: string;
  designatedAt: string;
  designatedByName: string | null;
  /** Kredensial AKTIF yang memakai akun ini sebagai akun penerima; selama tidak kosong penanda tidak dapat dicabut. */
  usedBy: { id: string; name: string }[];
}

/** Pesan baku (Indonesia) untuk akun yang bukan akun penampung — dipakai saat menyimpan kredensial (422) dan memproses pembayaran (409). */
export const NOT_CLEARING_FIELD_ERROR = "Bukan akun penampung payment gateway";
export function notClearingMessage(accountName: string, when: "save" | "process"): string {
  const base = `Akun "${accountName}" bukan akun penampung payment gateway. Pembayaran website wajib masuk ke akun penampung (mis. "Midtrans (dalam penyelesaian)"); rekening bank biasa ditolak (keputusan CEO #108).`;
  return when === "save"
    ? `${base} Pilih akun penampung yang tersedia, atau minta Administrator menetapkan akun ini lebih dulu di Pengaturan → Integrasi → Akun penampung payment gateway.`
    : `${base} Administrator perlu menetapkannya sebagai akun penampung atau memilih akun penampung di Pengaturan → Integrasi; setelah itu Finance menekan Proses ulang.`;
}

/** Apakah akun ini bertanda akun penampung? (Panggil SETELAH mengunci akun FOR SHARE bila hasilnya menentukan penulisan.) */
export async function isClearingAccount(db: Tx | typeof prisma, cashAccountId: string): Promise<boolean> {
  return !!(await db.integrationClearingAccount.findUnique({ where: { cashAccountId }, select: { cashAccountId: true } }));
}

/** Kunci eksklusif baris akun: serial dengan penyimpanan kredensial/pemrosesan pembayaran (FOR SHARE) dan dengan ubah/nonaktifkan akun. */
async function exclusiveLockAccount(tx: Tx, id: string): Promise<void> {
  const r = await tx.$queryRaw<{ id: string }[]>`SELECT id FROM cash_accounts WHERE id = ${id}::uuid FOR UPDATE`;
  if (r.length === 0) throw Errors.validation("Akun kas/bank tidak ditemukan.", { cashAccountId: "Pilih akun yang tersedia" });
}

export async function listClearingAccounts(actor: Actor): Promise<ClearingAccountDto[]> {
  assertCan(actor, "integration:manage");
  const rows = await prisma.integrationClearingAccount.findMany({
    include: { cashAccount: { select: { name: true, kind: true, isActive: true, openingDate: true } }, designatedBy: { select: { name: true } } },
    orderBy: { designatedAt: "asc" },
  });
  const users = rows.length === 0 ? [] : await prisma.apiClient.findMany({
    where: { isActive: true, receivingCashAccountId: { in: rows.map((r) => r.cashAccountId) } }, select: { id: true, name: true, receivingCashAccountId: true }, orderBy: { name: "asc" },
  });
  return rows.map((r) => ({
    cashAccountId: r.cashAccountId, name: r.cashAccount.name, kind: r.cashAccount.kind, isActive: r.cashAccount.isActive, openingDate: dateToIso(r.cashAccount.openingDate),
    designatedAt: r.designatedAt.toISOString(), designatedByName: r.designatedBy.name,
    usedBy: users.filter((u) => u.receivingCashAccountId === r.cashAccountId).map((u) => ({ id: u.id, name: u.name })),
  }));
}

/** Tetapkan akun kas/bank AKTIF sebagai akun penampung payment gateway ("Tetapkan sebagai akun penampung gateway"). Hanya Administrator; diaudit. */
export async function designateClearingAccount(actor: Actor, raw: unknown): Promise<ClearingAccountDto> {
  assertCan(actor, "integration:manage");
  const { cashAccountId } = parseInput(clearingDesignateSchema, raw);
  await transaction(async (tx) => {
    await exclusiveLockAccount(tx, cashAccountId);
    const a = await tx.cashAccount.findUniqueOrThrow({ where: { id: cashAccountId }, select: { name: true, kind: true, isActive: true } });
    if (!a.isActive) throw Errors.validation("Akun kas/bank tidak aktif.", { cashAccountId: "Pilih akun aktif" });
    if (await isClearingAccount(tx, cashAccountId)) throw Errors.conflict(`Akun "${a.name}" sudah ditetapkan sebagai akun penampung payment gateway.`);
    await tx.integrationClearingAccount.create({ data: { cashAccountId, designatedById: actor.userId } });
    await writeAudit(tx, actor, {
      action: "integration.clearing-account.designate", entityType: "CashAccount", entityId: cashAccountId,
      summary: `Akun "${a.name}" ditetapkan sebagai akun penampung payment gateway`, after: { cashAccountId, name: a.name, kind: a.kind, clearingAccount: true },
    });
  });
  return (await listClearingAccounts(actor)).find((c) => c.cashAccountId === cashAccountId)!;
}

/**
 * Cabut penanda akun penampung. Ditolak selama kredensial AKTIF masih memakai akun itu sebagai akun penerima (ganti akun penerimanya atau cabut kredensialnya
 * lebih dulu). Alasan wajib (≥ 5 karakter) dan diaudit — mencabut penanda melonggarkan pagar #108.
 */
export async function revokeClearingAccount(actor: Actor, cashAccountId: string, raw: unknown): Promise<void> {
  assertCan(actor, "integration:manage");
  const id = uuid.parse(cashAccountId);
  const { reason } = parseInput(clearingRevokeSchema, raw);
  await transaction(async (tx) => {
    await exclusiveLockAccount(tx, id);
    const row = await tx.integrationClearingAccount.findUnique({ where: { cashAccountId: id }, include: { cashAccount: { select: { name: true } } } });
    if (!row) throw Errors.notFound("Penanda akun penampung");
    const used = await tx.apiClient.findMany({ where: { isActive: true, receivingCashAccountId: id }, select: { name: true }, orderBy: { name: "asc" } });
    if (used.length > 0) {
      throw Errors.conflict(
        `Akun "${row.cashAccount.name}" masih dipakai kredensial aktif sebagai akun penerima (${used.map((u) => u.name).join(", ")}). Ganti akun penerima kredensial itu atau cabut kredensialnya lebih dulu.`,
        { reason: "CLEARING_ACCOUNT_IN_USE", credentials: used.map((u) => u.name) },
      );
    }
    await tx.integrationClearingAccount.delete({ where: { cashAccountId: id } });
    await writeAudit(tx, actor, {
      action: "integration.clearing-account.revoke", entityType: "CashAccount", entityId: id,
      summary: `Penanda akun penampung payment gateway dicabut dari akun "${row.cashAccount.name}"`, before: { cashAccountId: id, name: row.cashAccount.name, clearingAccount: true }, reason,
    });
  });
}
