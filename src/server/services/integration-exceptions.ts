import "server-only";
import { randomUUID } from "node:crypto";
import { z } from "zod";
import { Prisma } from "@prisma/client";
import { prisma, transaction, type Tx } from "../db";
import { AppError, Errors } from "../errors";
import { assertCan, type Actor } from "../actor";
import { parseInput } from "../validate";
import { writeAudit } from "../audit";
import type { MachinePrincipal } from "../integration/machine-route";
import { PAYMENT_WRITE_SCOPE, participantPaymentSchema, processParticipantPayment, scopeMissingError } from "./participant-payments";
import { describeExceptionReason } from "@/lib/integration/exception-reasons";
import { LMS_RAW_REASONS, describeLmsExceptionReason } from "@/lib/integration/lms-exception-reasons";
import { LMS_SALES_SCOPE, lmsSaleSchema } from "@/lib/integration/lms-sales";
import { lmsExternalId, processLmsSale } from "./lms-sales";
import { isScope } from "@/lib/integration/scopes";
import { requiredText, uuid } from "@/lib/validation/common";
import type {
  IntegrationExceptionDto, IntegrationExceptionPage, IntegrationExceptionStatus, IntegrationReprocessResultDto,
} from "@/lib/finance-types";

/**
 * ═══════════ KOTAK MASUK PENGECUALIAN INTEGRASI — SISI MANUSIA (Finance Manager & Administrator) ═══════════
 * Pembayaran peserta dari web utama yang ditolak aturan pembukuan (lihat `integration-events.ts` untuk sisi tulis otomatis) ditangani di sini:
 *   • daftar/detail (nama peserta, email, program, nominal, alasan, pesan, percobaan, waktu — tanpa telepon/instansi/kode promo),
 *   • PROSES ULANG: menjalankan service pemrosesan yang SAMA dengan endpoint mesin, memakai badan permintaan lengkap yang tersimpan dan kredensial
 *     (akun penerima, go-live, pengguna sistem) milik baris itu. Sukses → RESOLVED/PROCESSED atas nama manusia; gagal → tetap OPEN, percobaan + 1, pesan baru,
 *     galat dilempar ulang agar layar menampilkan alasannya;
 *   • TANDAI SELESAI: Finance memutuskan menanganinya di luar jalur otomatis (alasan ≥ 5 karakter) → DISMISSED.
 * `assertCan` selalu dijalankan SEBELUM pencarian apa pun: peran tanpa izin tidak dapat membedakan "ada" dari "tidak ada".
 */

const PERMISSION = "integration:exceptions" as const;

// ───────────────────────────── Skema masukan ─────────────────────────────

/** Parameter URL kosong ("?status=") diperlakukan sebagai tidak diisi. */
const optional = <T extends z.ZodType>(schema: T) => z.preprocess((v) => (v === "" || v === null ? undefined : v), schema.optional());

export const exceptionListSchema = z.object({
  status: optional(z.enum(["OPEN", "RESOLVED", "DISMISSED"], { error: "Status harus OPEN, RESOLVED, atau DISMISSED" })),
  reason: optional(z.string().trim().max(60, "Alasan maksimal 60 karakter")),
  q: optional(z.string().trim().max(100, "Kata kunci maksimal 100 karakter")),
  page: optional(z.coerce.number({ error: "Halaman harus berupa angka" }).int().min(1)),
  pageSize: optional(z.coerce.number({ error: "Ukuran halaman harus berupa angka" }).int().min(1).max(100)),
});
export type ExceptionListQuery = z.input<typeof exceptionListSchema>;

const idSchema = z.object({ id: uuid });
/** ID permintaan dari layar (UUID baru per dialog): menjadi jejak penelusuran di audit & log; tidak menggantikan penjagaan status di server. */
const requestId = optional(uuid);
export const reprocessExceptionSchema = z.object({ requestId });
export const resolveExceptionSchema = z.object({ reason: requiredText(5, 400, "Alasan"), requestId });

// ───────────────────────────── DTO ─────────────────────────────

const include = {
  client: { select: { name: true, isActive: true, revokedAt: true, scopes: true } },
  resolvedBy: { select: { name: true } },
  invoice: { select: { number: true } },
} satisfies Prisma.IntegrationEventInclude;
type Row = Prisma.IntegrationEventGetPayload<{ include: typeof include }>;

const rec = (v: unknown): Record<string, unknown> | null => (typeof v === "object" && v !== null && !Array.isArray(v) ? (v as Record<string, unknown>) : null);
const str = (v: unknown): string | null => (typeof v === "string" ? v : null);
const num = (v: unknown): number | null => (typeof v === "number" && Number.isFinite(v) ? v : null);

/** [LMS-F2] Baris dari penjualan checkout LMS (badan berformat kontrak LMS, `source = lms_checkout`). */
const isLmsBody = (body: unknown): boolean => rec(body)?.source === "lms_checkout" || rec(body)?._lms === true;

/** Ringkasan badan permintaan yang tersimpan — pembaca TOLERAN (baris lama/aneh tidak boleh merusak daftar) dan hanya mengambil field yang boleh tampil. */
function summarizeBody(body: unknown) {
  if (isLmsBody(body)) {
    // Penjualan LMS: pembeli, judul item (digabung), nominal ditagih = lunas.
    const b = rec(body)!;
    const buyer = rec(b.buyer);
    const titles = Array.isArray(b.items) ? b.items.map((i) => str(rec(i)?.title)).filter((t): t is string => !!t) : [];
    const gross = num(b.gross_amount);
    return {
      participantName: str(buyer?.name), participantEmail: str(buyer?.email), programTitle: titles.length ? titles.join(" + ") : null,
      totalBill: gross, kind: "lms", amount: gross, paidAt: str(b.paid_at),
    };
  }
  const reg = rec(rec(body)?.registration);
  const pay = rec(rec(body)?.payment);
  const participant = rec(reg?.participant);
  return {
    participantName: str(participant?.name), participantEmail: str(participant?.email), programTitle: str(rec(reg?.program)?.title),
    totalBill: num(rec(reg?.pricing)?.totalBill), kind: str(pay?.kind), amount: num(pay?.amount), paidAt: str(pay?.paidAt),
  };
}

function toDto(r: Row): IntegrationExceptionDto {
  const lms = isLmsBody(r.requestBody);
  const info = lms ? describeLmsExceptionReason(r.reason) : describeExceptionReason(r.reason);
  const clientRevoked = !r.client.isActive || r.client.revokedAt !== null;
  const clientScopeMissing = !r.client.scopes.includes(lms ? LMS_SALES_SCOPE : PAYMENT_WRITE_SCOPE);
  return {
    id: r.id, status: r.status, reason: r.reason, reasonLabel: info.label, cause: info.cause, fix: info.fix, fixableInFms: info.fixableInFms, message: r.message,
    orderId: r.orderId, externalId: r.externalId, clientId: r.clientId, clientName: r.client.name, clientRevoked, clientScopeMissing,
    ...summarizeBody(r.requestBody),
    attempts: r.attempts, firstSeenAt: r.firstSeenAt.toISOString(), lastSeenAt: r.lastSeenAt.toISOString(),
    resolvedAt: r.resolvedAt?.toISOString() ?? null, resolvedByName: r.resolvedBy?.name ?? null,
    resolution: r.resolution === "PROCESSED" || r.resolution === "DISMISSED" ? r.resolution : null, resolutionNote: r.resolutionNote,
    invoiceId: r.invoiceId, invoiceNumber: r.invoice?.number ?? null,
    canReprocess: r.status === "OPEN" && !clientRevoked && !clientScopeMissing,
    // [LMS-R2] penolakan badan mentah LMS tidak dapat diproses ulang (baris di atas dipertahankan apa adanya untuk mutan R7-C7a-dto)
    ...(lms && LMS_RAW_REASONS.has(r.reason) ? { canReprocess: false } : {}),
  };
}

async function loadDto(id: string): Promise<IntegrationExceptionDto> {
  const row = await prisma.integrationEvent.findUnique({ where: { id }, include });
  if (!row) throw Errors.notFound("Pengecualian integrasi");
  return toDto(row);
}

// ───────────────────────────── Daftar & detail ─────────────────────────────

/** id baris yang cocok dengan kata kunci: ID pesanan/pembayaran, nama/email peserta, atau judul program (tanpa membedakan huruf besar/kecil; tanpa karakter khusus LIKE). */
async function idsMatching(q: string): Promise<string[]> {
  const rows = await prisma.$queryRaw<{ id: string }[]>`
    SELECT "id" FROM integration_events
     WHERE position(lower(${q}::text) in lower("orderId")) > 0
        OR position(lower(${q}::text) in lower("externalId")) > 0
        OR position(lower(${q}::text) in lower(coalesce("requestBody" #>> '{registration,participant,name}', ''))) > 0
        OR position(lower(${q}::text) in lower(coalesce("requestBody" #>> '{registration,participant,email}', ''))) > 0
        OR position(lower(${q}::text) in lower(coalesce("requestBody" #>> '{registration,program,title}', ''))) > 0
        OR position(lower(${q}::text) in lower(coalesce("requestBody" #>> '{buyer,name}', ''))) > 0
        OR position(lower(${q}::text) in lower(coalesce("requestBody" #>> '{buyer,email}', ''))) > 0
     LIMIT 5000`;
  return rows.map((r) => r.id);
}

/** Daftar pengecualian (terbaru dilihat dulu) dengan filter status/alasan/kata kunci, paginasi, dan hitungan per status untuk tab. */
export async function listIntegrationExceptions(actor: Actor, raw: unknown = {}): Promise<IntegrationExceptionPage> {
  assertCan(actor, PERMISSION);
  const f = parseInput(exceptionListSchema, raw ?? {});
  const page = f.page ?? 1;
  const pageSize = f.pageSize ?? 25;
  const where: Prisma.IntegrationEventWhereInput = {
    ...(f.status ? { status: f.status } : {}),
    ...(f.reason ? { reason: f.reason } : {}),
    ...(f.q ? { id: { in: await idsMatching(f.q) } } : {}),
  };
  const [total, rows, grouped] = await Promise.all([
    prisma.integrationEvent.count({ where }),
    prisma.integrationEvent.findMany({ where, include, orderBy: [{ lastSeenAt: "desc" }, { id: "asc" }], skip: (page - 1) * pageSize, take: pageSize }),
    prisma.integrationEvent.groupBy({ by: ["status"], _count: { _all: true } }),
  ]);
  const counts: Record<IntegrationExceptionStatus, number> = { OPEN: 0, RESOLVED: 0, DISMISSED: 0 };
  for (const g of grouped) counts[g.status] = g._count._all;
  return { items: rows.map(toDto), total, page, pageSize, pageCount: Math.max(Math.ceil(total / pageSize), 1), counts };
}

export async function getIntegrationException(actor: Actor, idRaw: string): Promise<IntegrationExceptionDto> {
  assertCan(actor, PERMISSION);
  const { id } = parseInput(idSchema, { id: idRaw });
  return loadDto(id);
}

// ───────────────────────────── Proses ulang ─────────────────────────────

const notOpen = (status: string) =>
  Errors.conflict(`Pengecualian ini sudah ${status === "DISMISSED" ? "ditandai selesai" : "diproses"}; tidak ada yang perlu dilakukan lagi. Muat ulang daftar untuk melihat keadaan terbaru.`, { reason: "EXCEPTION_NOT_OPEN" });

/** Percobaan proses ulang yang ditolak: percobaan + 1, waktu & pesan terbaru (dan kode alasan bila ada), tetap OPEN. TIDAK PERNAH melempar (galat aslinya yang dilempar ulang pemanggil). */
async function noteFailedAttempt(ev: Row, e: AppError, actor: Actor, requestId: string): Promise<void> {
  try {
    const code = typeof e.extra?.reason === "string" ? e.extra.reason : null;
    const r = await prisma.integrationEvent.updateMany({
      where: { id: ev.id, status: "OPEN" },
      data: { attempts: { increment: 1 }, lastSeenAt: new Date(), message: e.message, lastRequestId: requestId, ...(code ? { reason: code.slice(0, 60) } : {}) },
    });
    await writeAudit(prisma, actor, {
      action: "integration.exception.reprocess_failed", entityType: "IntegrationEvent", entityId: ev.id,
      summary: `Proses ulang pengecualian ${ev.externalId} (pesanan ${ev.orderId}) ditolak lagi: ${code ?? e.code}`,
      before: { reason: ev.reason, attempts: ev.attempts },
      after: { requestId, reason: code ?? e.code, message: e.message, attempts: ev.attempts + r.count, externalId: ev.externalId, orderId: ev.orderId, clientId: ev.clientId },
    });
  } catch (err) {
    console.error("[integration] gagal mencatat percobaan proses ulang yang ditolak:", err);
  }
}

/**
 * PROSES ULANG satu pengecualian OPEN dengan service pemrosesan yang sama seperti endpoint mesin (`processParticipantPayment`), atas nama pengguna-sistem
 * kredensial pengirimnya (akun penerima & go-live kredensial itu — tidak pernah milik kredensial lain) dan badan permintaan lengkap yang tersimpan.
 * Sukses (201, atau 200 bila ternyata sudah tercatat) → baris RESOLVED/PROCESSED, `resolvedById` = Finance yang menekan, audit tindakan manusia atomik dengan pembayarannya.
 * Galat bisnis → baris tetap OPEN (percobaan + 1, pesan baru) dan galat itu dilempar ulang apa adanya agar layar menampilkan alasannya.
 * Ditolak 409 bila kredensial sudah dicabut, bila kredensial sudah tidak berscope `participant-payments:write` (R7-C7(a): `CLIENT_SCOPE_MISSING`, tanpa efek samping),
 * atau bila baris sudah tidak OPEN.
 */
export async function reprocessIntegrationException(actor: Actor, idRaw: string, raw: unknown): Promise<IntegrationReprocessResultDto> {
  assertCan(actor, PERMISSION);
  const { id } = parseInput(idSchema, { id: idRaw });
  const body = parseInput(reprocessExceptionSchema, raw ?? {});

  const ev = await prisma.integrationEvent.findUnique({ where: { id }, include: { ...include, client: true } });
  if (!ev) throw Errors.notFound("Pengecualian integrasi");
  if (ev.status !== "OPEN") throw notOpen(ev.status);
  if (!ev.client.isActive || ev.client.revokedAt) {
    throw Errors.conflict(
      `Kredensial integrasi "${ev.client.name}" sudah dicabut, sehingga pembayaran ini tidak dapat diproses ulang atas namanya. Bila sudah ditangani di luar jalur otomatis, klik Tandai selesai beserta alasannya.`,
      { reason: "CLIENT_REVOKED" },
    );
  }
  // [R7-C7(a), audit P7-6] Hak kredensial diperiksa ulang SAAT Proses ulang: scope tulis yang sudah dicabut/dikurangi menolak lebih dulu, sebelum ada yang disentuh
  // (tanpa percobaan + 1, tanpa audit gagal, tanpa invoice/pembayaran). Akun penerima, go-live, akun penampung, dan buku diperiksa ulang oleh pemrosesan itu sendiri.
  if (isLmsBody(ev.requestBody)) return reprocessLms(actor, ev, body.requestId ?? randomUUID());
  if (!ev.client.scopes.includes(PAYMENT_WRITE_SCOPE)) throw scopeMissingError(ev.client.name);
  const parsed = participantPaymentSchema.safeParse(ev.requestBody);
  if (!parsed.success || parsed.data.payment.externalId !== ev.externalId || parsed.data.registration.orderId !== ev.orderId) {
    throw new AppError("VALIDATION", "Isi permintaan yang tersimpan tidak lagi dapat dibaca atau tidak sesuai dengan catatannya, sehingga tidak dapat diproses ulang. Minta web utama mengirim ulang pembayaran ini, atau klik Tandai selesai beserta alasannya.", undefined, { reason: "STORED_PAYLOAD_INVALID" });
  }

  const reqId = body.requestId ?? randomUUID();
  const principal: MachinePrincipal = {
    clientId: ev.client.id, keyId: ev.client.keyId, name: ev.client.name, scopes: ev.client.scopes.filter(isScope),
    ip: actor.ip ?? null, userAgent: actor.userAgent ?? null, requestId: reqId,
  };
  let audited = false;
  const auditHuman = async (tx: Tx | typeof prisma, status: 200 | 201, invoice: { id: string; number: string | null }) => {
    audited = true;
    await writeAudit(tx, actor, {
      action: "integration.exception.reprocess", entityType: "IntegrationEvent", entityId: ev.id,
      summary: `Pengecualian ${ev.externalId} (pesanan ${ev.orderId}) diproses ulang oleh ${actor.name}: ${status === 201 ? `pembayaran dicatat pada invoice ${invoice.number ?? ""}`.trim() : "pembayaran ternyata sudah tercatat sebelumnya"}`,
      before: { status: "OPEN", reason: ev.reason, attempts: ev.attempts },
      after: { requestId: reqId, status: "RESOLVED", resolution: "PROCESSED", alreadyRecorded: status === 200, invoiceId: invoice.id, invoiceNumber: invoice.number, externalId: ev.externalId, orderId: ev.orderId, clientId: ev.clientId },
    });
  };

  let result: Awaited<ReturnType<typeof processParticipantPayment>>;
  try {
    result = await processParticipantPayment(prisma, parsed.data, {
      principal, via: "reprocess", resolvedById: actor.userId,
      afterSuccess: (tx, r) => auditHuman(tx, r.status, r.data.invoice),
    });
  } catch (e) {
    if (e instanceof AppError) await noteFailedAttempt(ev, e, actor, reqId);
    throw e;
  }
  // Jalur balapan kunci unik menjawab di luar transaksi (tanpa kait): jejak tindakan manusia tetap ditulis.
  if (!audited) await auditHuman(prisma, result.status, result.data.invoice);
  return { exception: await loadDto(id), invoiceId: result.data.invoice.id, invoiceNumber: result.data.invoice.number, alreadyRecorded: result.status === 200 };
}

/**
 * [LMS-F2, #136 L-6] Proses ulang penjualan checkout LMS: layanan yang SAMA dengan endpoint `lms-sales` (`processLmsSale`), atas nama kredensial pengirim, dengan badan
 * tersimpan. Aturan sama dengan web: scope `lms-sales:write` diperiksa ulang, gagal → tetap OPEN (percobaan + 1), sukses → RESOLVED/PROCESSED atas nama manusia.
 */
async function reprocessLms(actor: Actor, ev: Prisma.IntegrationEventGetPayload<{ include: typeof include & { client: true } }>, reqId: string): Promise<IntegrationReprocessResultDto> {
  if (LMS_RAW_REASONS.has(ev.reason)) {
    throw new AppError("CONFLICT", "Pengecualian ini berasal dari kiriman LMS yang tidak lolos bentuk/kunci/ukuran, sehingga tidak dapat diproses ulang. Catat penjualan manual bila sah, lalu klik Tandai selesai beserta alasannya.", undefined, { reason: "NOT_REPROCESSABLE" });
  }
  if (!ev.client.scopes.includes(LMS_SALES_SCOPE)) {
    throw new AppError("CONFLICT", `Kredensial integrasi "${ev.client.name}" sudah tidak memiliki izin (scope) ${LMS_SALES_SCOPE}, sehingga penjualan ini tidak dapat diproses ulang atas namanya. Administrator dapat mengembalikan izin itu di Pengaturan → Integrasi lalu Proses ulang; bila sudah ditangani di luar jalur otomatis, klik Tandai selesai beserta alasannya.`, undefined, { reason: "CLIENT_SCOPE_MISSING" });
  }
  const parsed = lmsSaleSchema.safeParse(ev.requestBody);
  if (!parsed.success || lmsExternalId(parsed.data) !== ev.externalId || parsed.data.order_id !== ev.orderId) {
    throw new AppError("VALIDATION", "Isi penjualan LMS yang tersimpan tidak lagi dapat dibaca atau tidak sesuai dengan catatannya, sehingga tidak dapat diproses ulang. Kirim ulang dari LMS, atau klik Tandai selesai beserta alasannya.", undefined, { reason: "STORED_PAYLOAD_INVALID" });
  }
  const principal: MachinePrincipal = {
    clientId: ev.client.id, keyId: ev.client.keyId, name: ev.client.name, scopes: ev.client.scopes.filter(isScope), ip: actor.ip ?? null, userAgent: actor.userAgent ?? null, requestId: reqId,
  };
  let audited = false;
  const auditHuman = async (tx: Tx | typeof prisma, status: 200 | 201, invoice: { id: string; number: string }) => {
    audited = true;
    await writeAudit(tx, actor, {
      action: "integration.exception.reprocess", entityType: "IntegrationEvent", entityId: ev.id,
      summary: `Pengecualian ${ev.externalId} (penjualan LMS, order ${ev.orderId}) diproses ulang oleh ${actor.name}: ${status === 201 ? `penjualan dicatat sebagai ${invoice.number}` : "penjualan ternyata sudah tercatat sebelumnya"}`,
      before: { status: "OPEN", reason: ev.reason, attempts: ev.attempts },
      after: { requestId: reqId, status: "RESOLVED", resolution: "PROCESSED", alreadyRecorded: status === 200, invoiceId: invoice.id, invoiceNumber: invoice.number, externalId: ev.externalId, orderId: ev.orderId, clientId: ev.clientId },
    });
  };
  let result: Awaited<ReturnType<typeof processLmsSale>>;
  try {
    result = await processLmsSale(prisma, parsed.data, { principal, via: "reprocess", resolvedById: actor.userId, afterSuccess: (tx, r) => auditHuman(tx, r.status, r.data.invoice) });
  } catch (e) {
    if (e instanceof AppError) await noteFailedAttempt(ev, e, actor, reqId);
    throw e;
  }
  if (!audited) await auditHuman(prisma, result.status, result.data.invoice);
  return { exception: await loadDto(ev.id), invoiceId: result.data.invoice.id, invoiceNumber: result.data.invoice.number, alreadyRecorded: result.status === 200 };
}

// ───────────────────────────── Tandai selesai ─────────────────────────────

/**
 * TANDAI SELESAI (abaikan): Finance memutuskan pengecualian ini ditangani di luar jalur otomatis (mis. dicatat manual, atau memang tidak perlu dibukukan).
 * Alasan ≥ 5 karakter wajib → DISMISSED, tercatat di audit. Tidak menghapus apa pun; kiriman web berikutnya dengan ID yang sama
 * (ditolak lagi) membuka kembali barisnya, sedangkan kiriman yang berhasil tidak mengubah baris yang sudah ditandai selesai.
 */
export async function resolveIntegrationException(actor: Actor, idRaw: string, raw: unknown): Promise<IntegrationExceptionDto> {
  assertCan(actor, PERMISSION);
  const { id } = parseInput(idSchema, { id: idRaw });
  const input = parseInput(resolveExceptionSchema, raw);
  await transaction(async (tx) => {
    const ev = await tx.integrationEvent.findUnique({ where: { id } });
    if (!ev) throw Errors.notFound("Pengecualian integrasi");
    if (ev.status !== "OPEN") throw notOpen(ev.status);
    const done = await tx.integrationEvent.updateMany({
      where: { id, status: "OPEN" },
      data: { status: "DISMISSED", resolvedAt: new Date(), resolvedById: actor.userId, resolution: "DISMISSED", resolutionNote: input.reason },
    });
    if (done.count !== 1) throw notOpen("RESOLVED"); // keduluan proses ulang/penutupan lain di sela pembacaan
    await writeAudit(tx, actor, {
      action: "integration.exception.dismiss", entityType: "IntegrationEvent", entityId: id,
      summary: `Pengecualian ${ev.externalId} (pesanan ${ev.orderId}, ${ev.reason}) ditandai selesai oleh ${actor.name}`,
      before: { status: "OPEN", reason: ev.reason, attempts: ev.attempts },
      after: { requestId: input.requestId ?? null, status: "DISMISSED", resolution: "DISMISSED", externalId: ev.externalId, orderId: ev.orderId, clientId: ev.clientId },
      reason: input.reason,
    });
  });
  return loadDto(id);
}
