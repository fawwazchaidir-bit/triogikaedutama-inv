import "server-only";
import type { Prisma } from "@prisma/client";
import { prisma, transaction } from "../db";
import { env } from "../env";
import { Errors } from "../errors";
import { parseInput } from "../validate";
import { actorCan, assertCan, type Actor } from "../actor";
import { writeAudit } from "../audit";
import { dateToIso, isoToDate } from "../json";
import { lockInvoice } from "./invoice-lock";
import { getAccrualStartDate } from "./accrual-settings";
import { accrualOpenFrom, getAccrualLockedThrough, nextDay } from "./accrual-period-lock";
import { cancelDateOf } from "@/lib/accounting/accrual/derive";
import { programPeriodErrors } from "@/lib/accounting/accrual/program-period";
import { invoiceSchedule } from "@/lib/accounting/accrual/schedule";
import type { AccrualInvoice } from "@/lib/accounting/accrual/types";
import type { RecognitionPlan } from "@/lib/accounting/accrual/recognition";
import { formatDateShort, todayIso } from "@/lib/format";
import { rescheduleSchema } from "@/lib/validation/invoice";
import type { RevenuePlanDto, RevenueScheduleDto } from "@/lib/types";
import { loadAccrualCreditNotes } from "./credit-notes";

/**
 * Rencana pengakuan pendapatan per baris invoice (buku akrual, docs/RENCANA-AKRUAL.md WP-03).
 *  • seq 1 dibuat saat invoice diterbitkan (invoices.ts, transaksi yang sama).
 *  • Ubah jadwal (`revenue:reschedule`, Administrator/Finance Manager): baris seq berikutnya, alasan wajib, berlaku sejak hari setelah periode akrual
 *    tertutup terakhir — hanya mengatur SISA yang belum diakui (mesin akrual, recognition.ts). Rencana lama tidak pernah diubah (append-only).
 */

export const planInclude = { recognitionPlans: { orderBy: { seq: "asc" }, include: { createdBy: { select: { name: true } } } } } satisfies Prisma.InvoiceItemInclude;
type ItemWithPlans = Prisma.InvoiceItemGetPayload<{ include: typeof planInclude }>;
type InvoiceWithPlans = Prisma.InvoiceGetPayload<{ include: { items: { include: typeof planInclude } } }>;

/**
 * B-09: kolom yang dibaca pemuat buku akrual saja (tanpa snapshot JSON invoice/baris dan tanpa pembuat rencana) — muat ±3× lebih cepat pada volume 3 tahun.
 * Urutan (baris per lineNo, rencana per seq) sama dengan `planInclude`; `toAccrualInvoice` hanya membaca kolom-kolom ini.
 */
export const accrualInvoiceSelect = {
  id: true, number: true, invoiceDate: true, cancelledAt: true, totalAmount: true, taxAmount: true, extraDiscountAmount: true, customerNameSnapshot: true,
  items: {
    orderBy: { lineNo: "asc" },
    select: {
      id: true, lineNo: true, netAmount: true, description: true,
      recognitionPlans: { orderBy: { seq: "asc" }, select: { seq: true, recognition: true, programStart: true, programEnd: true, effectiveFrom: true } },
    },
  },
} satisfies Prisma.InvoiceSelect;

/** Bentuk minimal yang dibaca `toAccrualInvoice` (dipenuhi baik oleh `accrualInvoiceSelect` maupun `include: planInclude`). */
type PlanFields = Pick<ItemWithPlans["recognitionPlans"][number], "seq" | "recognition" | "programStart" | "programEnd" | "effectiveFrom">;
type AccrualInvoiceSource = Pick<InvoiceWithPlans, "id" | "number" | "invoiceDate" | "cancelledAt" | "totalAmount" | "taxAmount" | "extraDiscountAmount"> & {
  items: (Pick<ItemWithPlans, "id" | "lineNo" | "netAmount"> & { recognitionPlans: PlanFields[] })[];
};

const toPlan = (p: PlanFields): RecognitionPlan => ({
  seq: p.seq, recognition: p.recognition, programStart: p.programStart ? dateToIso(p.programStart) : null,
  programEnd: p.programEnd ? dateToIso(p.programEnd) : null, effectiveFrom: dateToIso(p.effectiveFrom),
});

const toPlanDto = (p: ItemWithPlans["recognitionPlans"][number]): RevenuePlanDto => ({
  ...toPlan(p), reason: p.reason, createdByName: p.createdBy.name, createdAt: p.createdAt.toISOString(),
});

/**
 * Invoice tersimpan → masukan mesin akrual (dipakai juga pemuat buku akrual WP-04). `upTo` (P2 C-12): pembatalan SETELAH tanggal laporan tidak
 * terlihat (sama dengan sumber lain yang disaring ≤ upTo), sehingga laporan "per tanggal" dapat direproduksi persis kemudian.
 */
export function toAccrualInvoice(i: AccrualInvoiceSource, timeZone: string, upTo?: string): AccrualInvoice {
  const cancel = i.cancelledAt ? cancelDateOf(i.cancelledAt, timeZone) : null;
  return {
    id: i.id, label: i.number ?? i.id, invoiceDate: dateToIso(i.invoiceDate), cancelDate: cancel !== null && (upTo === undefined || cancel <= upTo) ? cancel : null,
    total: Number(i.totalAmount), tax: Number(i.taxAmount), extraDiscount: Number(i.extraDiscountAmount),
    items: i.items.map((it) => ({ id: it.id, lineNo: it.lineNo, netAmount: Number(it.netAmount), plans: it.recognitionPlans.map(toPlan) })),
  };
}

/**
 * Ubah jadwal berlaku sejak: hari setelah periode AKRUAL tertutup terakhir (`accrualLockedThrough`, WP-10). Sebelum ada periode akrual yang ditutup,
 * seluruh buku akrual masih terbuka → berlaku sejak mulai buku akrual. Tutup buku kas saja tidak mengunci buku akrual (WP-10: aktivasi per bulan).
 */
export async function rescheduleEffectiveFrom(db: Prisma.TransactionClient | typeof prisma = prisma): Promise<string | null> {
  const S = await getAccrualStartDate(db);
  if (!S) return null;
  if (db === prisma) { // tampilan: tanpa kunci
    const lock = await getAccrualLockedThrough(db);
    return lock && nextDay(lock) > S ? nextDay(lock) : S;
  }
  return accrualOpenFrom(db, S); // di transaksi: kunci bersama 'books_lock' agar tidak lolos di sela pembekuan
}

/** Panel "Jadwal pengakuan pendapatan" (detail invoice terbit/batal). null bila buku akrual belum aktif atau invoice belum terbit. */
export async function getRevenueSchedule(actor: Actor, invoiceId: string): Promise<RevenueScheduleDto | null> {
  assertCan(actor, "finance:view");
  if (!actorCan(actor, "invoice:view") && !actorCan(actor, "invoice:view_own")) throw Errors.forbidden();
  const visibility: Prisma.InvoiceWhereInput = actorCan(actor, "invoice:view") ? {} : { createdById: actor.userId };
  const inv = await prisma.invoice.findFirst({ where: { id: invoiceId, ...visibility }, include: { items: { orderBy: { lineNo: "asc" }, include: planInclude } } });
  if (!inv) throw Errors.notFound("Invoice");
  const start = await getAccrualStartDate();
  if (!start || (inv.status !== "ISSUED" && inv.status !== "CANCELLED")) return null;
  const tz = env().APP_TIMEZONE;
  const asOf = todayIso(tz);
  const creditNotes = (await loadAccrualCreditNotes(prisma, asOf)).filter((c) => c.invoiceId === inv.id); // WP-05
  const sched = invoiceSchedule(toAccrualInvoice(inv, tz), start, asOf, creditNotes);
  const byItem = new Map(sched.lines.map((l) => [l.itemId, l]));
  const warnings: string[] = [];
  const invoiceDate = dateToIso(inv.invoiceDate);
  // P0-2: data invoice/nota kredit yang tidak dapat dibukukan → diagnostik ERROR (bukan "dibatalkan sebelum S").
  const dataErrors = sched.diagnostics.filter((d) => d.severity === "ERROR");
  for (const d of dataErrors) warnings.push(`Data perlu ditinjau: ${d.message}. Hubungi Administrator.`);
  if (sched.lines.length === 0 && dataErrors.length === 0) warnings.push(`Invoice ini dibatalkan sebelum buku akrual dimulai (${formatDateShort(start)}) sehingga tidak masuk buku akrual.`);
  const unplanned = inv.items.filter((it) => it.recognitionPlans.length === 0).map((it) => it.lineNo);
  if (unplanned.length && sched.lines.length) {
    warnings.push(invoiceDate < start
      ? `Baris ${unplanned.join(", ")} belum berperiode program. Bila programnya berlangsung mulai ${formatDateShort(start)}, isi lewat inventarisasi saldo awal akrual; tanpa itu dianggap sudah diakui seluruhnya sebelum buku akrual dimulai.`
      : `Baris ${unplanned.join(", ")} belum berperiode program — sementara diakui penuh pada tanggal invoice.`);
  }
  return {
    accrualStartDate: start, asOf, rescheduleFrom: (await rescheduleEffectiveFrom()) ?? start, warnings,
    totals: sched.totals,
    lines: inv.items.map((it) => {
      const s = byItem.get(it.id);
      const plans = it.recognitionPlans.map(toPlanDto);
      return {
        itemId: it.id, lineNo: it.lineNo, description: it.description, dpp: s?.dpp ?? 0, recognized: s?.recognized ?? 0, deferred: s?.deferred ?? 0, reduced: s?.reduced ?? 0,
        current: plans[plans.length - 1] ?? null, plans,
        entries: (s?.entries ?? []).map((e) => ({ date: e.date, kind: e.kind as "ISSUE_RECOGNIZED" | "RECOGNIZE" | "CREDIT_NOTE" | "CREDIT_NOTE_CANCEL" | "CANCEL", amount: e.amount, done: e.done })),
      };
    }),
  };
}

/**
 * Ubah jadwal program invoice TERBIT (Administrator/Finance Manager). Satu alasan untuk semua baris yang diubah; baris yang periodenya sama dilewati.
 * Hanya baris yang sudah punya rencana PROGRAM: baris tanpa rencana diisi lewat inventarisasi saldo awal (WP-09), baris AT_ISSUE sudah diakui penuh.
 */
export async function rescheduleInvoice(actor: Actor, invoiceId: string, raw: unknown): Promise<RevenueScheduleDto | null> {
  assertCan(actor, "revenue:reschedule");
  const input = parseInput(rescheduleSchema, raw);
  const fe: Record<string, string> = {};
  input.lines.forEach((l, i) => { for (const [k, m] of Object.entries(programPeriodErrors(l))) fe[`lines.${i}.${k}`] = m; });
  if (Object.keys(fe).length) throw Errors.validation("Periode program baru tidak valid.", fe);
  if (new Set(input.lines.map((l) => l.itemId)).size !== input.lines.length) throw Errors.validation("Baris yang sama tercantum lebih dari sekali.");

  await transaction(async (tx) => {
    await lockInvoice(tx, invoiceId);
    const inv = await tx.invoice.findUniqueOrThrow({ where: { id: invoiceId }, include: { items: { orderBy: { lineNo: "asc" }, include: planInclude } } });
    if (inv.status !== "ISSUED") throw Errors.conflict(inv.status === "CANCELLED" ? "Invoice ini sudah dibatalkan; jadwalnya tidak dapat diubah." : "Jadwal program hanya dapat diubah pada invoice terbit (draft diubah lewat Edit).");
    const effectiveFrom = await rescheduleEffectiveFrom(tx);
    if (!effectiveFrom) throw Errors.conflict("Buku akrual belum diaktifkan (tanggal mulai buku akrual kosong): jadwal program tidak dapat diubah.");
    const items = new Map(inv.items.map((it) => [it.id, it]));
    const changes: { lineNo: number; before: RecognitionPlan; after: { programStart: string; programEnd: string } }[] = [];
    for (const [i, l] of input.lines.entries()) {
      const it = items.get(l.itemId);
      if (!it) throw Errors.validation("Baris invoice tidak ditemukan.", { [`lines.${i}.itemId`]: "Baris tidak ditemukan" });
      const last = it.recognitionPlans[it.recognitionPlans.length - 1];
      if (!last) throw Errors.conflict(`Baris ${it.lineNo} belum memiliki periode program; isi lewat inventarisasi saldo awal akrual.`);
      if (last.recognition !== "PROGRAM") throw Errors.conflict(`Baris ${it.lineNo} diakui penuh saat terbit (bukan program); tidak ada jadwal yang dapat diubah.`);
      const before = toPlan(last);
      if (before.programStart === l.programStart && before.programEnd === l.programEnd) continue;
      await tx.revenueRecognitionPlan.create({
        data: {
          invoiceItemId: it.id, seq: last.seq + 1, recognition: "PROGRAM", programStart: isoToDate(l.programStart), programEnd: isoToDate(l.programEnd),
          effectiveFrom: isoToDate(effectiveFrom), reason: input.reason, createdById: actor.userId,
        },
      });
      changes.push({ lineNo: it.lineNo, before, after: { programStart: l.programStart, programEnd: l.programEnd } });
    }
    if (changes.length === 0) throw Errors.validation("Tidak ada perubahan periode program.");
    await writeAudit(tx, actor, {
      action: "invoice.reschedule", entityType: "Invoice", entityId: invoiceId,
      summary: `Jadwal program ${inv.number} diubah (baris ${changes.map((c) => c.lineNo).join(", ")}), berlaku mulai ${formatDateShort(effectiveFrom)}`,
      before: changes.map((c) => ({ lineNo: c.lineNo, programStart: c.before.programStart, programEnd: c.before.programEnd, seq: c.before.seq })),
      after: changes.map((c) => ({ lineNo: c.lineNo, ...c.after, effectiveFrom })),
      reason: input.reason,
    });
  });
  return getRevenueSchedule(actor, invoiceId);
}
