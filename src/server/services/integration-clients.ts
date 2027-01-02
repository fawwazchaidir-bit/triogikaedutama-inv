import "server-only";
import { z } from "zod";
import type { Prisma } from "@prisma/client";
import { prisma, transaction, type Tx } from "../db";
import { env } from "../env";
import { Errors } from "../errors";
import { parseInput } from "../validate";
import { assertCan, type Actor } from "../actor";
import { writeAudit, diffFields } from "../audit";
import { dateToIso, isoToDate } from "../json";
import { deriveSecret, integrationEnabled, newKeyId, requireMasterKey } from "../integration/secrets";
import { INTEGRATION_SCOPES, SCOPE_IDS, type IntegrationScope } from "@/lib/integration/scopes";
import { apiClientCreateSchema, apiClientUpdateSchema } from "@/lib/integration/client-schema";
import { ensureSystemUserTx } from "./integration-system-user";
import { shareLockCashAccount } from "./cash-accounts";
import { getBooksLock } from "./books-lock";
import { loadSettingsRow } from "./settings";
import { NOT_CLEARING_FIELD_ERROR, isClearingAccount, notClearingMessage } from "./integration-clearing-accounts";

/** Manajemen kredensial integrasi (hanya Administrator). Rahasia hanya dikembalikan SEKALI: saat dibuat atau dirotasi. */

export { apiClientCreateSchema, apiClientUpdateSchema };
export const rotateSchema = z.object({ graceMinutes: z.coerce.number().int().min(0).max(1440).default(0) });
export const revokeSchema = z.object({ reason: z.string().trim().min(5, "Alasan minimal 5 karakter").max(300) });

export interface ApiClientDto {
  id: string;
  keyId: string;
  name: string;
  description: string | null;
  scopes: IntegrationScope[];
  allowedIps: string[];
  rateLimitPerMinute: number;
  /** Akun kas/bank tempat pembayaran integrasi ini dicatat (mis. "Midtrans (dalam penyelesaian)"); null = belum diatur. */
  receivingCashAccountId: string | null;
  receivingCashAccountName: string | null;
  /** Pembayaran sebelum tanggal ini (00:00 WIB) tidak dibuatkan invoice (YYYY-MM-DD); null = belum diatur. */
  goLiveDate: string | null;
  /** Termin pembayaran invoice yang dibuat otomatis (hari kalender, 0–365); null = ikut bawaan Pengaturan perusahaan saat invoice dibuat (R7-C6). */
  invoiceTermDays: number | null;
  secretVersion: number;
  graceUntil: string | null;
  isActive: boolean;
  revokedAt: string | null;
  revokeReason: string | null;
  createdAt: string;
  lastUsedAt: string | null;
  lastUsedIp: string | null;
}

const clientInclude = { receivingCashAccount: { select: { name: true } } } satisfies Prisma.ApiClientInclude;
type Row = Prisma.ApiClientGetPayload<{ include: typeof clientInclude }>;
const toDto = (c: Row): ApiClientDto => ({
  id: c.id, keyId: c.keyId, name: c.name, description: c.description,
  scopes: c.scopes.filter((s): s is IntegrationScope => s in INTEGRATION_SCOPES),
  allowedIps: c.allowedIps, rateLimitPerMinute: c.rateLimitPerMinute,
  receivingCashAccountId: c.receivingCashAccountId, receivingCashAccountName: c.receivingCashAccount?.name ?? null,
  goLiveDate: c.goLiveDate ? dateToIso(c.goLiveDate) : null,
  invoiceTermDays: c.invoiceTermDays,
  secretVersion: c.secretVersion,
  graceUntil: c.prevValidUntil && c.prevValidUntil.getTime() > Date.now() ? c.prevValidUntil.toISOString() : null,
  isActive: c.isActive, revokedAt: c.revokedAt?.toISOString() ?? null, revokeReason: c.revokeReason,
  createdAt: c.createdAt.toISOString(), lastUsedAt: c.lastUsedAt?.toISOString() ?? null, lastUsedIp: c.lastUsedIp,
});

export interface IntegrationStatus { enabled: boolean; baseUrl: string; scopes: { id: IntegrationScope; label: string }[] }

/** Sinkron SENGAJA (dipanggil sinkron oleh tes & route); data yang butuh DB (kesiapan, opsi akun) dikirim terpisah — lihat `getIntegrationReadiness`. */
export function getIntegrationStatus(actor: Actor): IntegrationStatus {
  assertCan(actor, "integration:manage");
  return {
    enabled: integrationEnabled(),
    baseUrl: `${env().APP_URL.replace(/\/$/, "")}/api/integration/v1`,
    scopes: SCOPE_IDS.map((id) => ({ id, label: INTEGRATION_SCOPES[id] })),
  };
}

export async function listApiClients(actor: Actor): Promise<ApiClientDto[]> {
  assertCan(actor, "integration:manage");
  return (await prisma.apiClient.findMany({ include: clientInclude, orderBy: [{ isActive: "desc" }, { createdAt: "desc" }] })).map(toDto);
}

// ───────────────────────────── Kesiapan (checklist go-live) ─────────────────────────────

export interface IntegrationReadinessItem {
  id: "account" | "clearing" | "goLive" | "numbering" | "books";
  label: string;
  ok: boolean;
  /** Penjelasan singkat keadaan saat ini / yang perlu dilakukan. */
  detail: string;
}

/**
 * Checklist kesiapan penerimaan pembayaran peserta per kredensial AKTIF yang ber-scope `participant-payments:write`
 * (kunci = id kredensial): akun penerima terpilih (aktif, saldo awal sebelum go-live) · akun penerima = akun penampung payment gateway (#108) · tanggal go-live terisi ·
 * penomoran invoice terkonfirmasi · buku belum ditutup sejak go-live. Dihitung di server; hanya menyarankan — penegakan sebenarnya ada pada pemrosesan pembayaran.
 */
export async function getIntegrationReadiness(actor: Actor, clients: ApiClientDto[]): Promise<Record<string, IntegrationReadinessItem[]>> {
  assertCan(actor, "integration:manage");
  // [LMS-F1] Kredensial checkout LMS (`lms-sales:write`) memakai syarat penerimaan yang sama (akun penampung #108/#130, go-live, penomoran, buku).
  const targets = clients.filter((c) => c.isActive && (c.scopes.includes("participant-payments:write") || c.scopes.includes("lms-sales:write")));
  if (targets.length === 0) return {};
  const accountIds = [...new Set(targets.map((c) => c.receivingCashAccountId).filter((v): v is string => !!v))];
  const [accounts, settings, lockedThrough, clearing] = await Promise.all([
    prisma.cashAccount.findMany({ where: { id: { in: accountIds } }, select: { id: true, name: true, isActive: true, openingDate: true } }),
    loadSettingsRow(),
    getBooksLock(),
    prisma.integrationClearingAccount.findMany({ where: { cashAccountId: { in: accountIds } }, select: { cashAccountId: true } }),
  ]);
  const byId = new Map(accounts.map((a) => [a.id, a]));
  const clearingIds = new Set(clearing.map((r) => r.cashAccountId));
  const numberingOk = !!settings.invoiceNumberConfirmedAt;

  return Object.fromEntries(targets.map((c) => {
    const acct = c.receivingCashAccountId ? byId.get(c.receivingCashAccountId) : undefined;
    const opening = acct ? dateToIso(acct.openingDate) : null;
    const accountItem: IntegrationReadinessItem = !acct
      ? { id: "account", label: "Akun penerima pembayaran dipilih", ok: false, detail: "Belum dipilih. Pembayaran peserta ditolak (ACCOUNT_NOT_CONFIGURED) sampai akun diatur." }
      : !acct.isActive
        ? { id: "account", label: "Akun penerima pembayaran dipilih", ok: false, detail: `Akun "${acct.name}" tidak aktif. Pilih akun aktif.` }
        : c.goLiveDate && opening! >= c.goLiveDate
          ? { id: "account", label: "Akun penerima pembayaran dipilih", ok: false, detail: `Saldo awal akun "${acct.name}" (${opening}) harus SEBELUM tanggal go-live (${c.goLiveDate}).` }
          : { id: "account", label: "Akun penerima pembayaran dipilih", ok: true, detail: `${acct.name} (saldo awal ${opening}).` };
    const clearingLabel = "Akun penerima = akun penampung payment gateway";
    const clearingItem: IntegrationReadinessItem = !acct
      ? { id: "clearing", label: clearingLabel, ok: false, detail: "Pilih akun penerima lebih dulu." }
      : clearingIds.has(acct.id)
        ? { id: "clearing", label: clearingLabel, ok: true, detail: `"${acct.name}" ditetapkan Administrator sebagai akun penampung (keputusan CEO #108).` }
        : { id: "clearing", label: clearingLabel, ok: false, detail: `"${acct.name}" bukan akun penampung payment gateway. Pembayaran ditolak (ACCOUNT_NOT_CONFIGURED) sampai akun penampung dipilih (atau akun ini ditetapkan sebagai akun penampung di bagian Akun penampung payment gateway di bawah).` };
    const goLiveItem: IntegrationReadinessItem = c.goLiveDate
      ? { id: "goLive", label: "Tanggal go-live terisi", ok: true, detail: c.goLiveDate }
      : { id: "goLive", label: "Tanggal go-live terisi", ok: false, detail: "Belum diisi. Tanpa go-live, filter pembayaran lama tidak berlaku." };
    const numberingItem: IntegrationReadinessItem = numberingOk
      ? { id: "numbering", label: "Penomoran invoice terkonfirmasi", ok: true, detail: "Sudah dikonfirmasi Administrator." }
      : { id: "numbering", label: "Penomoran invoice terkonfirmasi", ok: false, detail: "Belum. Konfirmasi di Pengaturan → Penomoran; tanpa itu pembayaran ditolak (NUMBERING_NOT_CONFIRMED)." };
    const booksItem: IntegrationReadinessItem = !c.goLiveDate
      ? { id: "books", label: "Buku belum ditutup sejak go-live", ok: false, detail: "Isi tanggal go-live lebih dulu." }
      : lockedThrough && lockedThrough >= c.goLiveDate
        ? { id: "books", label: "Buku belum ditutup sejak go-live", ok: false, detail: `Buku sudah ditutup sampai ${lockedThrough} (go-live ${c.goLiveDate}). Pembayaran bertanggal sampai ${lockedThrough} ditolak (BOOKS_CLOSED).` }
        : { id: "books", label: "Buku belum ditutup sejak go-live", ok: true, detail: lockedThrough ? `Buku ditutup sampai ${lockedThrough}, sebelum go-live.` : "Belum ada periode yang ditutup." };
    return [c.id, [accountItem, clearingItem, goLiveItem, numberingItem, booksItem]];
  }));
}

// ───────────────────────────── Pengaturan penerimaan pembayaran ─────────────────────────────

interface ReceivingState { receivingCashAccountId: string | null; goLiveDate: string | null }
const sameOrAbsent = <T,>(next: T | undefined, cur: T): boolean => next === undefined || next === cur;

/**
 * Validasi pengaturan akun penerima & go-live (di dalam transaksi). `next` memakai arti PATCH: undefined = tidak berubah, null = hapus.
 *  • akun yang baru dipilih harus ada dan aktif (dikunci FOR SHARE agar tidak dinonaktifkan bersamaan);
 *  • [#108] akun penerima WAJIB akun penampung payment gateway (bertanda di `integration_clearing_accounts`); rekening bank/kas biasa ditolak. Diperiksa tiap kali
 *    pengaturan penerimaan berubah (akun atau go-live), termasuk untuk kredensial lama yang akunnya belum bertanda;
 *  • tanggal saldo awal akun harus SEBELUM tanggal go-live (ketat — tanggal sama memicu konfirmasi saldo awal yang tak mungkin dijawab mesin).
 * Tanpa perubahan pada kedua field, tidak ada yang diperiksa (menyunting batas laju tidak boleh gagal karena akun yang kemudian dinonaktifkan).
 */
async function validateReceiving(tx: Tx, cur: ReceivingState, next: { receivingCashAccountId?: string | null; goLiveDate?: string | null }): Promise<void> {
  const accountChanged = !sameOrAbsent(next.receivingCashAccountId, cur.receivingCashAccountId);
  const goLiveChanged = !sameOrAbsent(next.goLiveDate, cur.goLiveDate);
  if (!accountChanged && !goLiveChanged) return;
  const accountId = next.receivingCashAccountId !== undefined ? next.receivingCashAccountId : cur.receivingCashAccountId;
  const goLive = next.goLiveDate !== undefined ? next.goLiveDate : cur.goLiveDate;
  if (!accountId) return;
  const notFound = () => Errors.validation("Akun kas/bank tidak ditemukan.", { receivingCashAccountId: "Pilih akun yang tersedia" });
  if (accountChanged) {
    if (!(await tx.cashAccount.findUnique({ where: { id: accountId }, select: { id: true } }))) throw notFound();
    await shareLockCashAccount(tx, accountId); // sesudah kunci, status aktif dibaca ulang di bawah
  }
  const a = await tx.cashAccount.findUnique({ where: { id: accountId }, select: { name: true, isActive: true, openingDate: true } });
  if (!a) throw notFound();
  if (accountChanged && !a.isActive) throw Errors.validation("Akun kas/bank tidak aktif.", { receivingCashAccountId: "Pilih akun aktif" });
  if (!(await isClearingAccount(tx, accountId))) throw Errors.validation(notClearingMessage(a.name, "save"), { receivingCashAccountId: NOT_CLEARING_FIELD_ERROR });
  const opening = dateToIso(a.openingDate);
  if (goLive && opening >= goLive) {
    const msg = `Tanggal saldo awal akun "${a.name}" (${opening}) harus SEBELUM tanggal go-live (${goLive}). Pilih akun yang saldo awalnya lebih awal, atau majukan tanggal go-live.`;
    throw Errors.validation(msg, { goLiveDate: `Harus setelah saldo awal akun (${opening})`, receivingCashAccountId: `Saldo awal akun (${opening}) harus sebelum go-live` });
  }
}

/** Isi `before`/`after` audit untuk pengaturan penerimaan: tanggal sebagai teks ISO (bukan Date) dan nama akun ikut dicatat agar terbaca tanpa mencari id. */
const receivingView = (c: Pick<Row, "receivingCashAccountId" | "goLiveDate">) => ({
  receivingCashAccountId: c.receivingCashAccountId, goLiveDate: c.goLiveDate ? dateToIso(c.goLiveDate) : null,
});

export async function createApiClient(actor: Actor, raw: unknown): Promise<{ client: ApiClientDto; secret: string }> {
  assertCan(actor, "integration:manage");
  requireMasterKey();
  const input = parseInput(apiClientCreateSchema, raw);
  if (await prisma.apiClient.findFirst({ where: { name: { equals: input.name, mode: "insensitive" }, isActive: true } })) {
    throw Errors.conflict("Sudah ada kredensial aktif dengan nama itu.");
  }
  const receivingCashAccountId = input.receivingCashAccountId ?? null;
  const goLiveDate = input.goLiveDate ?? null;
  const invoiceTermDays = input.invoiceTermDays ?? null;
  const row = await transaction(async (tx) => {
    await validateReceiving(tx, { receivingCashAccountId: null, goLiveDate: null }, { receivingCashAccountId, goLiveDate });
    const c = await tx.apiClient.create({
      data: {
        keyId: newKeyId(), name: input.name, description: input.description, scopes: input.scopes, allowedIps: input.allowedIps, rateLimitPerMinute: input.rateLimitPerMinute,
        receivingCashAccountId, goLiveDate: goLiveDate ? isoToDate(goLiveDate) : null, invoiceTermDays, createdById: actor.userId,
      },
      include: clientInclude,
    });
    await writeAudit(tx, actor, {
      action: "integration.client.create", entityType: "ApiClient", entityId: c.id, summary: `Kredensial integrasi "${c.name}" dibuat (${c.keyId})`,
      after: { name: c.name, keyId: c.keyId, scopes: c.scopes, allowedIps: c.allowedIps, rateLimitPerMinute: c.rateLimitPerMinute, ...receivingView(c), receivingCashAccountName: c.receivingCashAccount?.name ?? null, invoiceTermDays: c.invoiceTermDays },
    });
    // Pengguna sistem (pelaku invoice/pembayaran/audit hasil integrasi) dibuat bersama kredensialnya, dalam transaksi yang sama.
    await ensureSystemUserTx(tx, c);
    return c;
  });
  return { client: toDto(row), secret: deriveSecret(row.id, row.secretVersion) };
}

async function loadActive(id: string) {
  const c = await prisma.apiClient.findUnique({ where: { id }, include: clientInclude });
  if (!c) throw Errors.notFound("Kredensial");
  if (!c.isActive) throw Errors.conflict("Kredensial sudah dicabut dan tidak dapat diubah.");
  return c;
}

export async function updateApiClient(actor: Actor, id: string, raw: unknown): Promise<ApiClientDto> {
  assertCan(actor, "integration:manage");
  const input = parseInput(apiClientUpdateSchema, raw);
  const before = await loadActive(id);
  const patch = {
    ...(input.name !== undefined ? { name: input.name } : {}),
    ...(input.description !== undefined ? { description: input.description } : {}),
    ...(input.scopes !== undefined ? { scopes: input.scopes } : {}),
    ...(input.allowedIps !== undefined ? { allowedIps: input.allowedIps } : {}),
    ...(input.rateLimitPerMinute !== undefined ? { rateLimitPerMinute: input.rateLimitPerMinute } : {}),
    // undefined = tidak berubah; null = hapus pengaturan.
    ...(input.receivingCashAccountId !== undefined ? { receivingCashAccountId: input.receivingCashAccountId } : {}),
    ...(input.goLiveDate !== undefined ? { goLiveDate: input.goLiveDate } : {}),
    ...(input.invoiceTermDays !== undefined ? { invoiceTermDays: input.invoiceTermDays } : {}),
  };
  const d = diffFields({
    name: before.name, description: before.description, scopes: before.scopes, allowedIps: before.allowedIps, rateLimitPerMinute: before.rateLimitPerMinute,
    ...receivingView(before), invoiceTermDays: before.invoiceTermDays,
  }, patch);
  if (d.changed.length === 0) return toDto(before);
  return transaction(async (tx) => {
    await validateReceiving(tx, receivingView(before), patch);
    const { goLiveDate, ...rest } = patch;
    const c = await tx.apiClient.update({
      where: { id },
      data: { ...rest, ...(goLiveDate !== undefined ? { goLiveDate: goLiveDate ? isoToDate(goLiveDate) : null } : {}) },
      include: clientInclude,
    });
    // Pengguna sistem: nama mengikuti nama kredensial (tampil sebagai "Dibuat oleh"/"Dicatat oleh"); kredensial lama yang belum punya dibuatkan secara malas.
    if (!before.systemUserId || patch.name !== undefined) await ensureSystemUserTx(tx, c);
    if (d.changed.includes("receivingCashAccountId")) { d.before.receivingCashAccountName = before.receivingCashAccount?.name ?? null; d.after.receivingCashAccountName = c.receivingCashAccount?.name ?? null; }
    await writeAudit(tx, actor, { action: "integration.client.update", entityType: "ApiClient", entityId: id, summary: `Kredensial "${c.name}" diubah: ${d.changed.join(", ")}`, before: d.before, after: d.after });
    return toDto(c);
  });
}

/** Rotasi rahasia: versi naik. `graceMinutes` > 0 = versi lama tetap sah selama itu (rotasi tanpa henti layanan). */
export async function rotateApiClientSecret(actor: Actor, id: string, raw: unknown): Promise<{ client: ApiClientDto; secret: string }> {
  assertCan(actor, "integration:manage");
  requireMasterKey();
  const { graceMinutes } = parseInput(rotateSchema, raw ?? {});
  const before = await loadActive(id);
  const row = await transaction(async (tx) => {
    const c = await tx.apiClient.update({
      where: { id },
      data: {
        secretVersion: before.secretVersion + 1,
        prevSecretVersion: graceMinutes > 0 ? before.secretVersion : null,
        prevValidUntil: graceMinutes > 0 ? new Date(Date.now() + graceMinutes * 60_000) : null,
      },
      include: clientInclude,
    });
    await writeAudit(tx, actor, { action: "integration.client.rotate", entityType: "ApiClient", entityId: id, summary: `Rahasia "${c.name}" dirotasi ke versi ${c.secretVersion}${graceMinutes > 0 ? ` (versi lama berlaku ${graceMinutes} menit lagi)` : " (versi lama langsung tidak berlaku)"}`, before: { secretVersion: before.secretVersion }, after: { secretVersion: c.secretVersion, graceMinutes } });
    return c;
  });
  return { client: toDto(row), secret: deriveSecret(row.id, row.secretVersion) };
}

export async function revokeApiClient(actor: Actor, id: string, raw: unknown): Promise<ApiClientDto> {
  assertCan(actor, "integration:manage");
  const { reason } = parseInput(revokeSchema, raw);
  await loadActive(id);
  return transaction(async (tx) => {
    const c = await tx.apiClient.update({ where: { id }, data: { isActive: false, revokedAt: new Date(), revokedById: actor.userId, revokeReason: reason, prevSecretVersion: null, prevValidUntil: null }, include: clientInclude });
    // Pengguna sistem ikut nonaktif; riwayat yang dibuatnya (invoice/pembayaran/audit) tetap utuh. Kredensial yang belum punya pengguna sistem tidak perlu dibuatkan.
    if (c.systemUserId) await ensureSystemUserTx(tx, c);
    await writeAudit(tx, actor, { action: "integration.client.revoke", entityType: "ApiClient", entityId: id, summary: `Kredensial "${c.name}" dicabut`, reason });
    return toDto(c);
  });
}
