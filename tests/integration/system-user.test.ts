import { beforeEach, describe, expect, it } from "vitest";
import { createHash, randomBytes } from "node:crypto";
import { prisma, transaction } from "@/server/db";
import { resetDb, seedFixtures, TEST_PASSWORD, type Fixtures } from "../helpers/db";
import { hashPassword } from "@/server/auth/password";
import { hashToken, validateSession } from "@/server/auth/session";
import { login, verifyLoginChallenge } from "@/server/services/auth";
import { listUsers, resetUserPassword, updateUser } from "@/server/services/users";
import { resetUserTwoFactor } from "@/server/services/two-factor";
import { createApiClient, revokeApiClient, updateApiClient } from "@/server/services/integration-clients";
import { actorForSystemUser, ensureSystemUserTx, SYSTEM_USER_PASSWORD_HASH } from "@/server/services/integration-system-user";
import { newKeyId } from "@/server/integration/secrets";
import { AppError } from "@/server/errors";

/**
 * Pengguna SISTEM (satu per kredensial integrasi; non-login): dibuat bersama kredensial, disaring dari SEMUA tempat yang mendaftar/memakai pengguna manusia.
 * Tiap tes sengaja memakai pengguna sistem dengan data yang "sah" (password asli, peran ADMIN, 2FA) agar yang diuji adalah FILTER isSystem-nya,
 * bukan kebetulan hash `!` atau peran FINANCE.
 */
let fx: Fixtures;
const meta = { ip: "10.0.0.9", userAgent: "vitest" };
const rejects = async (p: Promise<unknown>) => (await p.then(() => null, (e: unknown) => e)) as AppError;
const sha256 = (v: string) => createHash("sha256").update(v).digest("hex");

beforeEach(async () => {
  await resetDb();
  fx = await seedFixtures({ finance: true });
});

async function mkClient(name = "Web utama — pembayaran peserta") {
  const { client } = await createApiClient(fx.admin, { name, scopes: ["participant-payments:write"] });
  return prisma.apiClient.findUniqueOrThrow({ where: { id: client.id } });
}
/** Kredensial "lama" (dibuat sebelum fitur ini): tanpa pengguna sistem. */
const legacyClient = (over: Record<string, unknown> = {}) =>
  prisma.apiClient.create({ data: { keyId: newKeyId(), name: "Klien lama", scopes: ["participant-payments:write"], createdById: fx.admin.userId, ...over } });
/** Pengguna sistem "berbahaya": password asli, peran ADMIN, aktif — hanya penanda isSystem yang menghalangi. */
const armedSystemUser = async (over: Record<string, unknown> = {}) =>
  prisma.user.create({ data: { email: "api:fmsk_0123456789abcdef0123", name: "Integrasi: Uji", role: "ADMIN", passwordHash: await hashPassword(TEST_PASSWORD), isSystem: true, ...over } });

describe("pembuatan & sinkronisasi", () => {
  it("createApiClient membuat satu pengguna sistem: email api:<keyId>, FINANCE, tanpa login, tertaut ke kredensial, diaudit", async () => {
    const c = await mkClient();
    expect(c.systemUserId).toBeTruthy();
    const u = await prisma.user.findUniqueOrThrow({ where: { id: c.systemUserId! } });
    expect(u).toMatchObject({
      email: `api:${c.keyId}`, name: "Integrasi: Web utama — pembayaran peserta", role: "FINANCE", isSystem: true, isActive: true,
      passwordHash: SYSTEM_USER_PASSWORD_HASH, mustChangePassword: false, twoFactorEnabled: false,
    });
    const audit = await prisma.auditLog.findMany({ where: { action: "integration.system_user.create", entityId: u.id } });
    expect(audit).toHaveLength(1);
    expect(audit[0]!.summary).toContain(u.email);
    // pengguna biasa tidak ditandai sistem
    expect((await prisma.user.findUniqueOrThrow({ where: { id: fx.finance.userId } })).isSystem).toBe(false);
  });

  it("ensureSystemUserTx idempoten: dipanggil berulang → pengguna yang sama, satu baris, satu audit pembuatan", async () => {
    const c = await legacyClient();
    const a = await transaction((tx) => ensureSystemUserTx(tx, c));
    const b = await transaction((tx) => ensureSystemUserTx(tx, c)); // argumen `c` basi (systemUserId masih null) — tetap aman
    expect(b.id).toBe(a.id);
    expect(await prisma.user.count({ where: { isSystem: true } })).toBe(1);
    expect(await prisma.auditLog.count({ where: { action: "integration.system_user.create" } })).toBe(1);
    expect((await prisma.apiClient.findUniqueOrThrow({ where: { id: c.id } })).systemUserId).toBe(a.id);
  });

  it("kredensial lama (tanpa pengguna sistem) dibuatkan secara malas; 6 pemanggil SERENTAK tetap menghasilkan satu pengguna", async () => {
    const c = await legacyClient();
    const users = await Promise.all(Array.from({ length: 6 }, () => transaction((tx) => ensureSystemUserTx(tx, c))));
    expect(new Set(users.map((u) => u.id)).size).toBe(1);
    expect(await prisma.user.count({ where: { isSystem: true } })).toBe(1);
  });

  it("dua transaksi yang bertumpuk (satu menunggu kunci) tidak membuat dua pengguna: yang kedua memakai hasil yang pertama", async () => {
    const c = await legacyClient();
    let release!: () => void;
    const gate = new Promise<void>((r) => { release = r; });
    const pause = (ms: number) => new Promise((r) => setTimeout(r, ms));
    // T1 membuat pengguna lalu MENAHAN commit; T2 mulai saat T1 belum commit dan harus menunggu kunci per kredensial.
    const t1 = transaction(async (tx) => { const u = await ensureSystemUserTx(tx, c); await gate; return u; });
    await pause(250);
    const t2 = transaction((tx) => ensureSystemUserTx(tx, c));
    await pause(250);
    release();
    const [u1, u2] = await Promise.all([t1, t2]);
    expect(u2.id).toBe(u1.id);
    expect(await prisma.user.count({ where: { isSystem: true } })).toBe(1);
  });

  it("nama pengguna sistem mengikuti nama kredensial; kredensial dicabut → pengguna nonaktif (riwayatnya tetap ada)", async () => {
    const c = await mkClient("Klien Awal");
    await updateApiClient(fx.admin, c.id, { name: "Klien Baru" });
    let u = await prisma.user.findUniqueOrThrow({ where: { id: c.systemUserId! } });
    expect(u.name).toBe("Integrasi: Klien Baru");
    expect(u.isActive).toBe(true);

    await revokeApiClient(fx.admin, c.id, { reason: "Rahasia bocor (uji)" });
    u = await prisma.user.findUniqueOrThrow({ where: { id: c.systemUserId! } });
    expect(u.isActive).toBe(false);
    expect(u.name).toBe("Integrasi: Klien Baru");
    // ensure ulang pada kredensial yang sudah dicabut tidak menghidupkannya kembali
    await transaction(async (tx) => { await ensureSystemUserTx(tx, await tx.apiClient.findUniqueOrThrow({ where: { id: c.id } })); });
    expect((await prisma.user.findUniqueOrThrow({ where: { id: c.systemUserId! } })).isActive).toBe(false);
  });

  it("mengubah selain nama (mis. batas laju) tidak menyentuh pengguna sistem; mencabut kredensial tanpa pengguna sistem tidak membuatnya", async () => {
    const c = await mkClient();
    const before = await prisma.user.findUniqueOrThrow({ where: { id: c.systemUserId! } });
    await updateApiClient(fx.admin, c.id, { rateLimitPerMinute: 60 });
    expect((await prisma.user.findUniqueOrThrow({ where: { id: c.systemUserId! } })).updatedAt).toEqual(before.updatedAt);

    const old = await legacyClient({ name: "Klien lama dua" });
    await revokeApiClient(fx.admin, old.id, { reason: "Tidak dipakai lagi" });
    expect(await prisma.user.count({ where: { isSystem: true } })).toBe(1); // hanya milik `c`
  });

  it("kredensial lama yang SUDAH dicabut: pengguna sistem yang dibuat malas langsung nonaktif", async () => {
    const c = await legacyClient({ isActive: false, revokedAt: new Date(), revokeReason: "lama" });
    const u = await transaction((tx) => ensureSystemUserTx(tx, c));
    expect(u.isActive).toBe(false);
  });

  it("satu pengguna sistem per kredensial (unik) dan tidak dapat dihapus selama dipakai kredensial (RESTRICT)", async () => {
    const a = await mkClient("A Klien");
    const b = await mkClient("B Klien");
    await expect(prisma.apiClient.update({ where: { id: b.id }, data: { systemUserId: a.systemUserId } })).rejects.toThrow();
    await expect(prisma.user.delete({ where: { id: a.systemUserId! } })).rejects.toThrow();
    expect(await prisma.user.count({ where: { isSystem: true } })).toBe(2);
  });

  it("actorForSystemUser menghasilkan Actor FINANCE dengan identitas pengguna sistem (ip/userAgent opsional)", async () => {
    const c = await mkClient();
    const u = await prisma.user.findUniqueOrThrow({ where: { id: c.systemUserId! } });
    expect(actorForSystemUser(u)).toEqual({ userId: u.id, email: `api:${c.keyId}`, name: u.name, role: "FINANCE", ip: null, userAgent: null });
    expect(actorForSystemUser(u, { ip: "1.2.3.4", userAgent: "ua" })).toMatchObject({ ip: "1.2.3.4", userAgent: "ua" });
  });
});

describe("tersaring dari login & sesi", () => {
  it("login pengguna sistem selalu gagal dengan pesan generik — tanpa jejak 'login gagal' untuk akun itu", async () => {
    const c = await mkClient();
    const u = await prisma.user.findUniqueOrThrow({ where: { id: c.systemUserId! } });
    for (const password of ["!", "x", TEST_PASSWORD]) {
      const e = await rejects(login({ email: u.email, password }, meta));
      expect(e.code).toBe("UNAUTHENTICATED");
      expect(e.message).toBe("Email atau password salah.");
    }
    expect(await prisma.auditLog.count({ where: { action: "auth.login_failed", entityId: u.id } })).toBe(0);
    expect(await prisma.auditLog.count({ where: { action: "auth.login", actorId: u.id } })).toBe(0);
    expect(await prisma.session.count({ where: { userId: u.id } })).toBe(0);
    // pembanding: pengguna biasa dengan password salah MENINGGALKAN jejak
    await rejects(login({ email: "finance@test.local", password: "salah-salah-salah" }, meta));
    expect(await prisma.auditLog.count({ where: { action: "auth.login_failed", entityId: fx.finance.userId } })).toBe(1);
  });

  it("walau pengguna sistem memiliki password SAH dan aktif, login tetap ditolak (yang menolak adalah filter, bukan hash)", async () => {
    const u = await armedSystemUser();
    const e = await rejects(login({ email: u.email, password: TEST_PASSWORD }, meta));
    expect(e.code).toBe("UNAUTHENTICATED");
    expect(await prisma.session.count({ where: { userId: u.id } })).toBe(0);
    // kontrol: pengguna yang sama TANPA penanda sistem dapat masuk → membuktikan tesnya peka terhadap filter
    await prisma.user.update({ where: { id: u.id }, data: { isSystem: false } });
    expect((await login({ email: u.email, password: TEST_PASSWORD }, meta)).user.id).toBe(u.id);
  });

  it("tantangan 2FA milik pengguna sistem ditolak (jalur langkah kedua tidak dapat dipakai)", async () => {
    const u = await armedSystemUser({ twoFactorEnabled: true, twoFactorSecretEnc: "bukan-rahasia-asli", twoFactorEnabledAt: new Date() });
    const challenge = randomBytes(32).toString("base64url");
    await prisma.loginChallenge.create({ data: { userId: u.id, tokenHash: sha256(challenge), expiresAt: new Date(Date.now() + 300_000), ip: meta.ip } });
    const e = await rejects(verifyLoginChallenge({ challenge, code: "123456" }, meta));
    expect(e.code).toBe("UNAUTHENTICATED");
    expect(e.message).toBe("Sesi verifikasi berakhir. Silakan masuk ulang."); // ditolak SEBELUM kode diperiksa
    expect(await prisma.auditLog.count({ where: { action: "auth.2fa_failed", entityId: u.id } })).toBe(0);
    expect(await prisma.session.count({ where: { userId: u.id } })).toBe(0);
  });

  it("validateSession → null untuk pengguna sistem, walau barisnya sesi aktif yang sah", async () => {
    const u = await armedSystemUser();
    const token = randomBytes(32).toString("base64url");
    await prisma.session.create({ data: { userId: u.id, tokenHash: hashToken(token), expiresAt: new Date(Date.now() + 3_600_000) } });
    expect(await validateSession(token)).toBeNull();
    // kontrol: sesi pengguna biasa dengan bentuk yang sama sah
    const token2 = randomBytes(32).toString("base64url");
    await prisma.session.create({ data: { userId: fx.finance.userId, tokenHash: hashToken(token2), expiresAt: new Date(Date.now() + 3_600_000) } });
    expect(await validateSession(token2)).toMatchObject({ userId: fx.finance.userId });
  });
});

describe("tersaring dari manajemen pengguna", () => {
  it("listUsers tidak memuat pengguna sistem (aktif maupun nonaktif); hanya akun manusia", async () => {
    const c = await mkClient();
    await armedSystemUser({ isActive: false });
    const list = await listUsers(fx.admin);
    expect(list.map((u) => u.email).sort()).toEqual(["admin@test.local", "finance@test.local", "staff2@test.local", "staff@test.local"]);
    expect(list.some((u) => u.id === c.systemUserId)).toBe(false);
  });

  it("hitungan Administrator aktif mengabaikan pengguna sistem: Administrator terakhir tetap terlindungi", async () => {
    const sys = await armedSystemUser(); // peran ADMIN & aktif, tetapi sistem
    const asSystem = actorForSystemUser(sys);
    const e = await rejects(updateUser(asSystem, fx.admin.userId, { isActive: false }));
    expect(e.code).toBe("CONFLICT");
    expect(e.message).toMatch(/Administrator terakhir/);
    expect((await prisma.user.findUniqueOrThrow({ where: { id: fx.admin.userId } })).isActive).toBe(true);
  });

  it("updateUser / resetUserPassword / resetUserTwoFactor atas pengguna sistem → 404 dan tidak mengubah apa pun", async () => {
    const c = await mkClient();
    const id = c.systemUserId!;
    const before = await prisma.user.findUniqueOrThrow({ where: { id } });
    expect((await rejects(updateUser(fx.admin, id, { name: "Dibajak", role: "ADMIN", isActive: true }))).code).toBe("NOT_FOUND");
    expect((await rejects(resetUserPassword(fx.admin, id, { password: "Kopi-Hangat-9-Pagi" }))).code).toBe("NOT_FOUND");
    expect((await rejects(resetUserTwoFactor(fx.admin, id))).code).toBe("NOT_FOUND");
    const after = await prisma.user.findUniqueOrThrow({ where: { id } });
    expect(after).toEqual(before);
    expect(after.passwordHash).toBe(SYSTEM_USER_PASSWORD_HASH);
    // kontrol: pengguna biasa tetap dapat dikelola
    expect((await updateUser(fx.admin, fx.staff.userId, { name: "Staff Diubah" })).name).toBe("Staff Diubah");
  });
});
