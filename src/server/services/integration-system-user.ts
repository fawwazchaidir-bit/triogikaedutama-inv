import "server-only";
import type { ApiClient, User } from "@prisma/client";
import type { Tx } from "../db";
import type { Actor } from "../actor";
import { writeAudit } from "../audit";

/**
 * Pengguna SISTEM untuk kredensial integrasi: satu per kredensial, non-login. Menjadi pelaku (`createdBy`, `issuedBy`, `recordedBy`, audit)
 * atas invoice/pembayaran yang dibuat integrasi, sehingga FK ke `users`, pembatasan peran, dan jejak audit tetap utuh.
 *
 *  - email `api:<keyId>` (bukan format email → tidak mungkin bentrok dengan pengguna manusia; sama dengan `actorEmail` pada audit mesin),
 *  - nama `Integrasi: <nama kredensial>`, peran FINANCE (bukan ADMIN: tidak menambah hitungan Administrator),
 *  - `passwordHash = "!"` (bukan hash sah → `verifyPassword` selalu gagal), tanpa 2FA, `isSystem = true`,
 *  - `isActive` mengikuti kredensial: nonaktif begitu kredensial dicabut.
 * Pengguna sistem disaring dari daftar Pengguna, hitungan Administrator, login, sesi, reset, dan notifikasi (lihat `isSystem` di layanan terkait).
 */

/** Bukan hash yang sah (tidak punya 6 bagian "$"), sehingga tidak ada password yang pernah cocok. */
export const SYSTEM_USER_PASSWORD_HASH = "!";

export const systemUserEmail = (keyId: string): string => `api:${keyId}`;
export const systemUserName = (clientName: string): string => `Integrasi: ${clientName}`;

type ClientRef = Pick<ApiClient, "id" | "keyId" | "name" | "isActive">;

/**
 * Pastikan kredensial punya pengguna sistem dan datanya sinkron. IDEMPOTEN dan aman dipanggil serentak:
 *  - belum ada → dibuat (email, nama, FINANCE, tanpa login) dan ditautkan ke `ApiClient.systemUserId`;
 *  - sudah ada → nama mengikuti nama kredensial dan `isActive` mengikuti status kredensial (dicabut → nonaktif).
 * Memegang kunci penasihat per kredensial lalu membaca ulang barisnya, sehingga dua pemanggil bersamaan tidak membuat dua pengguna.
 */
export async function ensureSystemUserTx(tx: Tx, client: ClientRef): Promise<User> {
  await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${`system-user:${client.id}`}, 0))`;
  // Baca ulang di bawah kunci: argumen `client` bisa basi (mis. dibaca sebelum pemanggil lain sempat membuat pengguna).
  const fresh = await tx.apiClient.findUniqueOrThrow({ where: { id: client.id }, select: { id: true, keyId: true, name: true, isActive: true, systemUserId: true } });
  const wantName = systemUserName(fresh.name);

  if (fresh.systemUserId) {
    const existing = await tx.user.findUniqueOrThrow({ where: { id: fresh.systemUserId } });
    if (existing.name === wantName && existing.isActive === fresh.isActive) return existing;
    return tx.user.update({ where: { id: existing.id }, data: { name: wantName, isActive: fresh.isActive } });
  }

  const user = await tx.user.create({
    data: {
      email: systemUserEmail(fresh.keyId), name: wantName, role: "FINANCE", passwordHash: SYSTEM_USER_PASSWORD_HASH,
      isActive: fresh.isActive, isSystem: true, mustChangePassword: false,
    },
  });
  await tx.apiClient.update({ where: { id: fresh.id }, data: { systemUserId: user.id } });
  await writeAudit(tx, null, {
    action: "integration.system_user.create", entityType: "User", entityId: user.id,
    summary: `Pengguna sistem ${user.email} dibuat untuk kredensial "${fresh.name}"`,
    after: { email: user.email, name: user.name, role: user.role, apiClientId: fresh.id },
  });
  return user;
}

/**
 * Pengguna sistem untuk BERTINDAK (jalur panas pemrosesan pembayaran): bila sudah ada dan datanya sinkron dengan kredensial (nama & status aktif),
 * dipakai langsung TANPA kunci. `ensureSystemUserTx` memegang kunci penasihat per kredensial sampai transaksi selesai — dipanggil di tiap pembayaran, kunci itu akan
 * menyerialkan SEMUA pemrosesan satu kredensial dan membuat kunci per-pesanan/pelanggan/produk tak bermakna. Belum ada / tidak sinkron → jalur `ensureSystemUserTx`.
 */
export async function systemUserForActingTx(tx: Tx, client: ClientRef & { systemUserId: string | null }): Promise<User> {
  if (client.systemUserId) {
    const u = await tx.user.findUnique({ where: { id: client.systemUserId } });
    if (u && u.name === systemUserName(client.name) && u.isActive === client.isActive) return u;
  }
  return ensureSystemUserTx(tx, client);
}

/** Actor untuk memanggil layanan keuangan atas nama pengguna sistem (izin = izin peran FINANCE; audit mencatat pengguna sistem sebagai pelaku). */
export function actorForSystemUser(
  user: Pick<User, "id" | "email" | "name" | "role">,
  meta: { ip?: string | null; userAgent?: string | null } = {},
): Actor {
  return { userId: user.id, email: user.email, name: user.name, role: user.role, ip: meta.ip ?? null, userAgent: meta.userAgent ?? null };
}
