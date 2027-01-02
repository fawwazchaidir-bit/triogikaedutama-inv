import "server-only";
import { createHash } from "node:crypto";
import { z } from "zod";
import type { Prisma, PrismaClient } from "@prisma/client";
import { prisma, transaction } from "../db";
import { Errors } from "../errors";
import { parseInput } from "../validate";
import { assertCan, type Actor } from "../actor";
import { writeAudit } from "../audit";
import { dateToIso, isoToDate } from "../json";
import { lockInvoice } from "./invoice-lock";
import { lockBankItems } from "./bank-match-guard";
import { getBooksLock, shareLockFreeze } from "./books-lock";
import { shareLockCashAccount } from "./cash-accounts";
import { loadStmtData } from "./finance-data";
import { clearingPaymentHold } from "./integration-clearing-accounts";
import { loadSettlementStates } from "./integration-settlement";
import { loadReviewHistories } from "./integration-settlement-review";
import { CLEARING_PAYMENT_NOT_WEB } from "@/lib/integration/clearing-fence";
import { SETTLEMENT_REASONS } from "@/lib/integration/settlement-match";
import { accountBalance } from "@/lib/accounting/statements";
import { formatRupiah } from "@/lib/finance/money";
import { formatDateLong, formatDateTime, todayIso } from "@/lib/format";
import { env } from "../env";
import { requiredText, uuid } from "@/lib/validation/common";
import { TEST_DATA_RESOLVES, deriveTestDataState, evaluateTestDataEligibility } from "@/lib/accounting/test-data-review";
import type {
  AllocationHold, AllocationPreview, AllocationWarning, InvoiceDpCheckDto, PaymentCheckCategory, PaymentCheckFlag, PaymentCheckItemDto, PaymentCheckKindValue, PaymentCheckSettlementDto, PaymentCheckSummary,
} from "@/lib/finance-types";

/**
 * ═══════════ TAHAP 2 — PEMERIKSAAN & PENGAITAN PEMBAYARAN LAMA ═══════════
 * Lima kelompok yang diperiksa pada SEMUA pembayaran (bukan hanya yang tanpa akun):
 *   1. tanpa akun kas/bank;  2. sudah berakun tetapi mungkin salah rekening;  3. bertanggal sebelum atau tepat pada saldo awal akunnya;
 *   4. memiliki pembalikan atau refund;  5. mungkin sudah dicatat pula sebagai penerimaan lain.
 * Prinsip:
 *  • Tidak ada tombol timpa. Penahan KERAS (tanggal sebelum saldo awal akun tujuan, periode ditutup, rekonsiliasi FINAL yang memuat tanggal, akun nonaktif) hanya hilang bila
 *    keadaannya berubah lewat jalur resmi (buka kembali periode/rekonsiliasi, koreksi saldo awal yang terbukti keliru) — bukan lewat parameter.
 *  • Satu-satunya perubahan pada baris pembayaran: ISI-SEKALI akun (NULL → akun) pada PAYMENT dan pembaliknya, bersama baris jejak append-only (alasan + cuplikan bukti).
 *    Pembayaran yang sudah berakun TIDAK dipindah-pindah: dikonfirmasi dengan bukti, atau dikoreksi lewat pembalikan + pencatatan ulang seperti biasa.
 *  • Pratinjau dampak → pemeriksaan ULANG saat menyimpan (token pratinjau): rekening tujuan, periode tertutup, rekonsiliasi final, dan bukti dibaca ulang di dalam transaksi.
 *  • AKUN PENAMPUNG payment gateway (#108; R7-G3, keputusan CEO #145 (b)): pengaitan pembayaran invoice LOKAL ke akun penampung ditahan ("CLEARING_ACCOUNT_PAYMENT_NOT_WEB") — pembayaran manual hanya untuk invoice asal
 *    website. Penahan dibaca ulang di transaksi simpan SESUDAH `shareLockCashAccount` (penetapan yang sedang berjalan ditunggu lalu terlihat).
 *  • DP bukan "uang masuk baru" dan TIDAK otomatis dibalik/dicatat ulang. DP bertanggal sebelum saldo awal akun "PERLU PEMERIKSAAN": rekening penerima dan apakah nilainya benar-benar
 *    sudah masuk saldo awal harus dibuktikan; "sudah termasuk saldo awal" hanya dinyatakan setelah Finance mengonfirmasinya (jejak CONFIRM_IN_OPENING).
 */
type Client = PrismaClient | Prisma.TransactionClient;
const DAY = 86_400_000;
const dayDiff = (a: string, b: string) => Math.abs((Date.parse(`${a}T00:00:00Z`) - Date.parse(`${b}T00:00:00Z`)) / DAY);
const R = (n: number) => formatRupiah(n, "PLAIN");

export interface PaymentCheckFilters {
  category?: PaymentCheckCategory; paymentId?: string; invoice?: string; accountId?: string; q?: string;
  /** NONE = rekening belum terbukti (non-web); SETTLEMENT = pembayaran web yang BELUM terbukti oleh laporan settlement (belum dicocokkan atau selisih). */
  proof?: "NONE" | "SETTLEMENT";
}

const checkInclude = {
  invoice: { select: { id: true, number: true, customerNameSnapshot: true, status: true } },
  cashAccount: { select: { id: true, name: true, kind: true, openingDate: true, isActive: true } },
  reversal: { select: { id: true, entryType: true, paymentDate: true, amount: true, withholdingAmount: true, vatAmount: true, cashAccountId: true } },
  refunds: { select: { id: true, entryType: true, paymentDate: true, amount: true, withholdingAmount: true, cashAccount: { select: { name: true } }, reversal: { select: { id: true, paymentDate: true } } } },
  accountChecks: { orderBy: { seq: "asc" }, include: { decidedBy: { select: { name: true } }, account: { select: { name: true } } } },
  testDataReviews: { orderBy: { seq: "asc" }, include: { decidedBy: { select: { name: true } } } },
} satisfies Prisma.PaymentInclude;

/** Mesin pemeriksaan: memuat pembayaran + bukti lalu menghitung bendera. TANPA pengecekan izin — dipakai service (dengan izin) dan skrip audit baca-saja. */
export async function loadPaymentChecks(db: Client, f: PaymentCheckFilters = {}): Promise<PaymentCheckItemDto[]> {
  const where: Prisma.PaymentWhereInput = { entryType: "PAYMENT" };
  if (f.paymentId) where.id = f.paymentId;
  if (f.accountId) where.cashAccountId = f.accountId;
  if (f.invoice) where.invoice = { OR: [{ number: f.invoice }, ...(uuid.safeParse(f.invoice).success ? [{ id: f.invoice }] : [])] };
  if (f.q) where.OR = [{ reference: { contains: f.q, mode: "insensitive" } }, { invoice: { customerNameSnapshot: { contains: f.q, mode: "insensitive" } } }, { invoice: { number: { contains: f.q } } }];
  const pays = await db.payment.findMany({ where, include: checkInclude, orderBy: [{ paymentDate: "asc" }, { createdAt: "asc" }] });
  if (pays.length === 0) return [];
  const accounts = await db.cashAccount.findMany({ select: { id: true, name: true, openingDate: true } });
  const earliestOpening = accounts.length ? accounts.map((a) => dateToIso(a.openingDate)).sort()[0]! : null;
  const ids = pays.map((p) => p.id);
  const amounts = [...new Set(pays.map((p) => p.amount))];

  const [matches, entries, lines, siblings] = await Promise.all([
    db.bankMatch.findMany({
      where: { sourceType: "PAYMENT", sourceId: { in: [...ids, ...pays.flatMap((p) => (p.reversal ? [p.reversal.id] : []))] }, statement: { status: { in: ["DRAFT", "FINALIZED"] } } },
      select: { sourceId: true, statement: { select: { status: true, periodStart: true, periodEnd: true, cashAccount: { select: { name: true } } } } },
    }),
    db.cashEntry.findMany({
      where: { direction: "IN", entryType: "ENTRY", status: { in: ["APPROVED", "PENDING"] }, reversal: { is: null }, amount: { in: amounts } },
      select: { id: true, entryDate: true, amount: true, description: true, status: true, cashAccount: { select: { name: true } } },
    }),
    db.bankStatementLine.findMany({
      where: { amount: { in: amounts }, statement: { status: { in: ["DRAFT", "FINALIZED"] } } },
      select: { txDate: true, amount: true, description: true, matches: { select: { amount: true } }, statement: { select: { cashAccountId: true, cashAccount: { select: { name: true } } } } },
    }),
    // Pembayaran asal integrasi (gerbang pembayaran) tidak dihitung sebagai "akun berbeda": DP via Midtrans lalu pelunasan manual ke bank lain adalah alur yang wajar, bukan petunjuk salah rekening.
    db.payment.findMany({ where: { invoiceId: { in: [...new Set(pays.map((p) => p.invoiceId))] }, entryType: "PAYMENT", cashAccountId: { not: null }, externalSource: null }, select: { invoiceId: true, cashAccountId: true, cashAccount: { select: { name: true } } } }),
  ]);
  const matchBy = new Map(matches.map((m) => [m.sourceId, m.statement]));
  // [R7-C2, #113] Pencocokan settlement Midtrans untuk pembayaran asal web. Baris yang belum ada = belum dicocokkan.
  const settleStates = await loadSettlementStates(db, pays.filter((p) => p.externalSource).map((p) => p.id));
  // [R7-E8, #121] Catatan tinjauan Finance atas selisih/belum dicocokkan: hanya DITAMPILKAN di sini (tidak mengubah bendera, bukti rekening, maupun hitungan "perlu perhatian").
  const settleReviews = await loadReviewHistories(db, new Map([...settleStates].map(([id, st]) => [id, { status: st.status, reasonCode: st.reasonCode, batchId: st.batchId }])));

  const out: PaymentCheckItemDto[] = [];
  for (const p of pays) {
    const date = dateToIso(p.paymentDate);
    const acct = p.cashAccount;
    const opening = acct ? dateToIso(acct.openingDate) : earliestOpening;
    const flags: PaymentCheckFlag[] = [];
    const notes: string[] = [];
    /** Catatan yang hanya relevan selama pemeriksaannya terbuka (tanpa akun / sebelum saldo awal): dihapus bila penandaan data uji berlaku. */
    const resolvable = new Set<string>();
    const rnote = (n: string) => { notes.push(n); resolvable.add(n); };
    let open: PaymentCheckCategory[] = [];
    const checks = p.accountChecks.map((c) => ({ kind: c.kind as PaymentCheckKindValue, accountName: c.account?.name ?? null, reason: c.reason, byName: c.decidedBy.name, at: c.createdAt.toISOString(), accountId: c.accountId }));
    const has = (k: PaymentCheckKindValue, accountId?: string | null) => checks.some((c) => c.kind === k && (accountId === undefined || c.accountId === accountId));

    const ms = matchBy.get(p.id) ?? null;
    const otherAccountLines = lines
      .filter((l) => l.amount === p.amount && l.statement.cashAccountId !== p.cashAccountId && dayDiff(dateToIso(l.txDate), date) <= 5 && l.matches.reduce((s, m) => s + Number(m.amount), 0) < Number(l.amount))
      .slice(0, 5).map((l) => ({ accountName: l.statement.cashAccount.name, date: dateToIso(l.txDate), description: l.description }));
    const mine = siblings.filter((s) => s.invoiceId === p.invoiceId && s.cashAccountId !== p.cashAccountId);
    const otherAccountsOnInvoice = [...new Set(mine.map((s) => s.cashAccount!.name))];
    const similarEntries = entries
      .filter((e) => e.amount === p.amount && dayDiff(dateToIso(e.entryDate), date) <= 7)
      .slice(0, 5).map((e) => ({ id: e.id, date: dateToIso(e.entryDate), accountName: e.cashAccount.name, description: e.description, status: e.status }));
    const refunds = p.refunds.filter((r) => r.entryType === "REFUND").map((r) => ({ date: dateToIso(r.paymentDate), amount: Math.abs(Number(r.amount)), withholding: Math.abs(Number(r.withholdingAmount)), accountName: r.cashAccount?.name ?? null, reversed: !!r.reversal, reversedOn: r.reversal ? dateToIso(r.reversal.paymentDate) : null }));
    const activeRefunds = refunds.filter((r) => !r.reversed);
    const refundNet = { money: activeRefunds.reduce((a, r) => a + r.amount, 0), withholding: activeRefunds.reduce((a, r) => a + r.withholding, 0) };

    // 1. tanpa akun
    if (!acct) {
      flags.push("NO_ACCOUNT"); open.push("NO_ACCOUNT");
      rnote("Belum berakun kas/bank: dicatat ke akun penampung 1-1450 (masuk pendapatan, tidak masuk saldo rekening mana pun). Tentukan rekening yang benar-benar menerima uang.");
      if (otherAccountLines.length > 0) rnote(`Mutasi bank bernominal sama (±5 hari) yang belum tercocok: ${otherAccountLines.map((l) => `${l.accountName} ${l.date}`).join("; ")} — kandidat rekening tujuan.`);
    }
    // 3. sebelum / tepat saldo awal
    if (opening !== null) {
      const where = acct ? `akun ${acct.name}` : "semua akun (tanggal paling awal)";
      if (date < opening) {
        flags.push("BEFORE_OPENING");
        const confirmed = acct ? p.accountChecks.find((c) => c.kind === "CONFIRM_IN_OPENING") : undefined;
        if (acct) {
          rnote(confirmed
            ? `Bertanggal ${date}, sebelum saldo awal akun ${acct.name} (${opening}). DIKONFIRMASI Finance (${confirmed.decidedBy.name}): sudah termasuk saldo awal rekening itu — “${confirmed.reason}”. Buku kas akun tidak menghitungnya; tidak dibalik atau dicatat ulang.`
            : `Bertanggal ${date}, SEBELUM saldo awal akun ${acct.name} (${opening}) — PERLU PEMERIKSAAN. Buku kas akun ini hanya menghitung mutasi sejak saldo awal, jadi pembayaran ini tidak muncul di saldo/laporan akun itu. Rekening yang benar-benar menerima dan apakah nilainya sudah masuk saldo awal BELUM terbukti: periksa rekening koran dan saldo awal. Nyatakan “sudah termasuk saldo awal” hanya setelah dipastikan. Jangan dibalik atau dicatat ulang otomatis.`);
        } else {
          rnote(`Bertanggal ${date}, sebelum saldo awal semua akun (${opening}) — PERLU PEMERIKSAAN. Karena belum berakun, pembayaran ini MASUK buku besar lewat akun penampung 1-1450 (dihitung sebagai pendapatan) dan belum masuk saldo rekening mana pun. Belum ada akun tujuan yang sah untuk dikaitkan (semua rekening dibuka sesudah tanggal ini): tentukan dari rekening koran apakah uangnya sudah termasuk saldo awal rekening tertentu, dan putuskan penanganannya bersama akuntan. Jangan dibalik atau dicatat ulang otomatis.`);
        }
        if (!(acct && confirmed)) open.push("OPENING");
      } else if (date === opening) {
        flags.push("AT_OPENING");
        rnote(`Bertanggal TEPAT pada saldo awal ${where} (${opening}): buku menghitungnya sebagai mutasi sesudah saldo awal. Pastikan saldo awal belum memuat transaksi hari itu agar tidak terhitung dua kali.`);
        if (!(acct && has("CONFIRM_OPENING_EXCLUDES"))) open.push("OPENING");
      }
    }
    // 4. pembalikan / refund
    if (p.reversal) { flags.push("HAS_REVERSAL"); notes.push(`Sudah dibalik pada ${dateToIso(p.reversal.paymentDate)} (${R(Number(p.reversal.amount))}).`); }
    if (refunds.length > 0) {
      flags.push("HAS_REFUND");
      if (activeRefunds.length > 0) {
        const parts = activeRefunds.map((r) => `${r.date}${r.accountName ? ` dari ${r.accountName}` : ""}${r.amount === 0 && r.withholding > 0 ? ` (pembatalan PPh ${R(r.withholding)})` : ""}`).join("; ");
        notes.push(refundNet.money > 0 ? `Di-refund neto ${R(refundNet.money)} (${parts}).` : `Ada refund khusus PPh dipotong (${R(refundNet.withholding)}) tanpa uang keluar (${parts}).`);
      }
      for (const r of refunds.filter((x) => x.reversed)) notes.push(`Refund ${R(r.amount)} tanggal ${r.date}${r.accountName ? ` dari ${r.accountName}` : ""} sudah DIBATALKAN (dibalik ${r.reversedOn}) — tidak dihitung${activeRefunds.length === 0 ? "; refund neto Rp0" : ""}.`);
    }
    // 5. mungkin sudah dicatat sebagai penerimaan lain
    if (similarEntries.length > 0) {
      flags.push("POSSIBLE_DUPLICATE");
      notes.push(`Ada penerimaan lain bernominal sama (±7 hari): ${similarEntries.map((e) => `${e.date} ${e.accountName} “${e.description}”`).join("; ")} — mungkin uang yang sama dicatat dua kali.`);
      if (!has("CONFIRM_NOT_DUPLICATE")) open.push("DUPLICATE");
    }
    // 6. [R7-C2, keputusan #113] pembayaran asal web: terbukti HANYA setelah dicocokkan dengan laporan settlement Midtrans.
    //    Belum dicocokkan = PERINGATAN (belum terbukti; bukan galat dan tidak menahan tutup buku — jalur tutup buku tidak memakai mesin ini); SELISIH = temuan yang harus ditinjau.
    //    Tidak menyentuh pembayaran non-web dan tidak mengubah angka buku mana pun.
    let settlement: PaymentCheckSettlementDto | null = null;
    if (p.externalSource) {
      const st = settleStates.get(p.id);
      const status = st?.status ?? "BELUM_DICOCOKKAN";
      settlement = {
        status, reasonCode: st?.reasonCode ?? null, reasonLabel: st?.reasonCode ? SETTLEMENT_REASONS[st.reasonCode].label : null, reasonDetail: st?.reasonDetail ?? null,
        matchedAt: st?.matchedAt ?? null, settlementDate: st?.settlementDate ?? null,
        review: settleReviews.get(p.id)?.find((r) => r.current) ?? null, reviews: settleReviews.get(p.id) ?? [],
      };
      if (status === "BELUM_DICOCOKKAN") {
        flags.push("SETTLEMENT_PENDING");
        notes.push("Pembayaran web ini BELUM TERBUKTI: belum muncul di laporan settlement Midtrans (keputusan #113). Impor laporan settlement dari dashboard Midtrans; peringatan ini tidak menahan tutup buku.");
      } else if (status === "SELISIH") {
        flags.push("SETTLEMENT_MISMATCH");
        notes.push(`SELISIH dengan laporan settlement Midtrans${st?.reasonCode ? ` — ${SETTLEMENT_REASONS[st.reasonCode].label}` : ""}: ${st?.reasonDetail ?? "periksa berkas impor"}. ${st?.reasonCode ? SETTLEMENT_REASONS[st.reasonCode].hint : ""}`.trim());
      }
      if (settlement.review) notes.push(`Catatan tinjauan settlement (${settlement.review.reviewedByName}, ${formatDateTime(settlement.review.reviewedAt)}): “${settlement.review.reason}”. Selisih/belum dicocokkan ini tetap tercatat dan dilihat; catatan hanya menutup lonceng dan ringkasan harian.`);
    }
    // 2. akun mungkin salah
    let proof: PaymentCheckItemDto["accountProof"] = "N/A";
    if (acct) {
      // Pembayaran asal integrasi: akun penerimanya (akun penampung #108) terbukti bila Midtrans sendiri menyatakannya di laporan settlement (COCOK) — bukan hanya kiriman website.
      // Belum dicocokkan / selisih = belum terbukti (nilai tersendiri; bukan "NONE" agar tidak memicu petunjuk salah-rekening yang berlaku untuk pembayaran manual).
      proof = settlement ? (settlement.status === "COCOK" ? "EXTERNAL" : settlement.status === "SELISIH" ? "EXTERNAL_MISMATCH" : "EXTERNAL_PENDING") : ms ? "BANK_MATCHED" : has("CONFIRM_ACCOUNT", acct.id) ? "CONFIRMED" : "NONE";
      if (proof === "NONE") {
        const red: string[] = [];
        const m = p.method.trim().toLowerCase();
        if (m === "tunai" && acct.kind === "BANK") red.push("metode Tunai tetapi akun berjenis Bank");
        if (m !== "tunai" && /^(transfer|qris|virtual account|va)$/.test(m) && acct.kind === "KAS") red.push(`metode ${p.method} tetapi akun berjenis Kas`);
        if (!acct.isActive) red.push("akun sudah nonaktif");
        if (otherAccountLines.length > 0) red.push(`mutasi bank bernominal sama yang belum tercocok ada di akun lain (${[...new Set(otherAccountLines.map((l) => l.accountName))].join(", ")})`);
        if (otherAccountsOnInvoice.length > 0) red.push(`pembayaran lain pada invoice ini memakai akun berbeda (${otherAccountsOnInvoice.join(", ")})`);
        if (red.length > 0) { flags.push("ACCOUNT_UNPROVEN"); open.push("ACCOUNT"); notes.push(`Rekening ${acct.name} belum terbukti dan ada petunjuk keliru: ${red.join("; ")}.`); }
      }
    }
    if (f.proof === "NONE" && proof !== "NONE") continue;
    if (f.proof === "SETTLEMENT" && !(settlement && settlement.status !== "COCOK")) continue;

    // penandaan "data uji — sudah diperiksa": syarat dibaca ulang dari data SAAT INI; keputusan lama yang syaratnya berubah TIDAK diam-diam dianggap selesai
    const rv = p.reversal;
    const elig = evaluateTestDataEligibility({
      invoiceStatus: p.invoice.status,
      payment: { entryType: p.entryType, date, amount: Number(p.amount), withholding: Number(p.withholdingAmount), vat: Number(p.vatAmount), accountId: p.cashAccountId },
      reversal: rv ? { entryType: rv.entryType, date: dateToIso(rv.paymentDate), amount: Number(rv.amount), withholding: Number(rv.withholdingAmount), vat: Number(rv.vatAmount), accountId: rv.cashAccountId } : null,
      activeRefunds: activeRefunds.length,
      bankMatches: { payment: matches.filter((m) => m.sourceId === p.id).length, reversal: rv ? matches.filter((m) => m.sourceId === rv.id).length : 0 },
    });
    const decisions = p.testDataReviews.map((d) => {
      const ev = d.evidence as { confirmation?: string } | null;
      return { action: d.action as "MARK" | "REOPEN", reason: d.reason, byName: d.decidedBy.name, at: d.createdAt.toISOString(), confirmed: d.confirmed, confirmation: ev?.confirmation ?? null };
    });
    const tdState = deriveTestDataState(decisions, elig.eligible);
    const tdCurrent = tdState === "REVIEWED" || tdState === "STALE" ? decisions[decisions.length - 1]! : null;
    if (tdState === "REVIEWED" && tdCurrent) {
      // hanya "tanpa akun" dan "sebelum/tepat saldo awal" yang tertutup; kelompok lain (mis. mungkin ganda) tetap terbuka. Bendera (fakta) tidak dihapus.
      open = open.filter((c) => !(TEST_DATA_RESOLVES as readonly PaymentCheckCategory[]).includes(c));
      for (let k = notes.length - 1; k >= 0; k--) if (resolvable.has(notes[k]!)) notes.splice(k, 1);
      notes.unshift(`DATA UJI — SUDAH DIPERIKSA oleh ${tdCurrent.byName} (${tdCurrent.at.slice(0, 10)}): “${tdCurrent.reason}”. Pembayaran dan pembaliknya tidak berakun dan saling meniadakan; tidak ada uang yang berpindah. Pembayaran TIDAK dialokasikan ke akun mana pun dan pembukuan tidak berubah — penandaan ini hanya menutup pemeriksaan.`);
    } else if (tdState === "STALE") {
      notes.unshift(`PENANDAAN DATA UJI TIDAK BERLAKU LAGI — keadaan transaksi berubah sejak ditandai: ${elig.failures.map((c) => c.detail).join("; ")}. Pemeriksaan dianggap BELUM selesai sampai ditinjau ulang (buka kembali penandaannya).`);
    }
    out.push({
      paymentId: p.id, invoiceId: p.invoice.id, invoiceNumber: p.invoice.number, customerName: p.invoice.customerNameSnapshot, invoiceStatus: p.invoice.status,
      date, amount: Number(p.amount), withholding: Number(p.withholdingAmount), vat: Number(p.vatAmount), method: p.method, reference: p.reference, isDownPayment: p.isDownPayment,
      accountId: acct?.id ?? null, accountName: acct?.name ?? null, accountKind: acct?.kind ?? null, accountOpeningDate: acct ? dateToIso(acct.openingDate) : null, accountActive: acct?.isActive ?? null,
      flags, open, notes, accountProof: proof,
      evidence: {
        matchedToBank: ms ? { statementStatus: ms.status as "DRAFT" | "FINALIZED", periodStart: dateToIso(ms.periodStart), periodEnd: dateToIso(ms.periodEnd), accountName: ms.cashAccount.name } : null,
        otherAccountLines, otherAccountsOnInvoice, similarEntries,
        reversal: p.reversal ? { id: p.reversal.id, date: dateToIso(p.reversal.paymentDate), amount: Number(p.reversal.amount) } : null, refunds: refunds.map(({ reversedOn: _x, ...r }) => r), refundNet,
      },
      checks: checks.map((c) => ({ kind: c.kind, accountName: c.accountName, reason: c.reason, byName: c.byName, at: c.at })),
      testData: {
        state: tdState, eligibility: { eligible: elig.eligible, checks: elig.checks },
        reversal: rv ? { id: rv.id, date: dateToIso(rv.paymentDate), amount: Number(rv.amount), withholding: Number(rv.withholdingAmount), vat: Number(rv.vatAmount), hasAccount: rv.cashAccountId !== null } : null,
        decisions, current: tdCurrent,
      },
      settlement,
      needsAttention: open.length > 0 || tdState === "STALE" || settlement?.status === "SELISIH",
    });
  }
  return out;
}

const CATEGORY_FLAGS: Record<PaymentCheckCategory, PaymentCheckFlag[]> = {
  NO_ACCOUNT: ["NO_ACCOUNT"], ACCOUNT: ["ACCOUNT_UNPROVEN"], OPENING: ["BEFORE_OPENING", "AT_OPENING"], REVERSAL_REFUND: ["HAS_REVERSAL", "HAS_REFUND"], DUPLICATE: ["POSSIBLE_DUPLICATE"],
};

export function summarizeChecks(items: PaymentCheckItemDto[]): PaymentCheckSummary {
  const openByCategory: PaymentCheckSummary["openByCategory"] = { NO_ACCOUNT: 0, ACCOUNT: 0, OPENING: 0, REVERSAL_REFUND: 0, DUPLICATE: 0 };
  const flaggedByCategory: PaymentCheckSummary["flaggedByCategory"] = { NO_ACCOUNT: 0, ACCOUNT: 0, OPENING: 0, REVERSAL_REFUND: 0, DUPLICATE: 0 };
  for (const it of items) {
    for (const c of it.open) openByCategory[c]++;
    for (const c of Object.keys(CATEGORY_FLAGS) as PaymentCheckCategory[]) if (CATEGORY_FLAGS[c].some((f) => it.flags.includes(f))) flaggedByCategory[c]++;
  }
  const td = (st: string) => items.filter((i) => i.testData.state === st).length;
  const sd = (st: string) => items.filter((i) => i.settlement?.status === st).length;
  return {
    total: items.length, openByCategory, flaggedByCategory, open: items.filter((i) => i.needsAttention).length,
    testData: { reviewed: td("REVIEWED"), stale: td("STALE"), reopened: td("REOPENED"), eligibleUnreviewed: items.filter((i) => i.testData.eligibility.eligible && (i.testData.state === "NONE" || i.testData.state === "REOPENED")).length },
    settlement: { pending: sd("BELUM_DICOCOKKAN"), mismatch: sd("SELISIH"), matched: sd("COCOK") },
  };
}

export async function listPaymentChecks(actor: Actor, raw: unknown = {}): Promise<{ items: PaymentCheckItemDto[]; summary: PaymentCheckSummary; page: number; pageSize: number; filtered: number }> {
  assertCan(actor, "finance:view");
  const q = parseInput(z.object({
    category: z.enum(["NO_ACCOUNT", "ACCOUNT", "OPENING", "REVERSAL_REFUND", "DUPLICATE"]).optional(), open: z.coerce.boolean().optional(),
    /** Tampilan "Sudah ditinjau": penandaan data uji yang berlaku (atau tidak berlaku lagi karena syaratnya berubah). */
    reviewed: z.union([z.boolean(), z.enum(["1", "true"]).transform(() => true)]).optional(), invoice: z.string().trim().max(80).optional(),
    accountId: uuid.optional(), q: z.string().trim().max(80).optional(), proof: z.enum(["NONE", "SETTLEMENT"]).optional(), page: z.coerce.number().int().min(1).default(1), pageSize: z.coerce.number().int().min(1).max(100).default(30),
  }), raw ?? {});
  const all = await loadPaymentChecks(prisma, { invoice: q.invoice || undefined, accountId: q.accountId, q: q.q || undefined, proof: q.proof });
  const summary = summarizeChecks(all);
  let items = all;
  if (q.category) items = items.filter((i) => i.flags.some((f) => CATEGORY_FLAGS[q.category!].includes(f)));
  if (q.open) items = items.filter((i) => (q.category ? i.open.includes(q.category) : i.needsAttention));
  if (q.reviewed) items = items.filter((i) => i.testData.state === "REVIEWED" || i.testData.state === "STALE");
  return { items: items.slice((q.page - 1) * q.pageSize, q.page * q.pageSize), summary, page: q.page, pageSize: q.pageSize, filtered: items.length };
}

// ───────────────────────────── Pratinjau & pemeriksaan ulang alokasi ─────────────────────────────
interface Row { id: string; type: "PAYMENT" | "REVERSAL"; date: string; amount: number }

/**
 * Pratinjau dampak + penahan/peringatan untuk mengisi akun `accountId` pada pembayaran `paymentId` (dan pembaliknya). DIPAKAI JUGA saat menyimpan (di dalam transaksi) —
 * satu-satunya sumber aturan, sehingga pemeriksaan ulang pasti sama dengan yang dilihat pengguna. Penahan KERAS tidak punya jalur timpa.
 */
export async function buildAllocationPreview(db: Client, paymentId: string, accountId: string): Promise<AllocationPreview> {
  const p = await db.payment.findUnique({
    where: { id: paymentId },
    include: { invoice: { select: { number: true, externalSource: true } }, reversal: { select: { id: true, paymentDate: true, amount: true, cashAccountId: true } }, refunds: { select: { entryType: true, amount: true, cashAccountId: true, cashAccount: { select: { name: true } }, reversal: { select: { id: true } } } } },
  });
  if (!p || p.entryType !== "PAYMENT") throw Errors.notFound("Pembayaran");
  const acct = await db.cashAccount.findUnique({ where: { id: accountId } });
  if (!acct) throw Errors.validation("Akun tujuan tidak ditemukan.", { accountId: "Pilih akun yang tersedia" });
  const date = dateToIso(p.paymentDate);
  const opening = dateToIso(acct.openingDate);
  const rows: Row[] = [{ id: p.id, type: "PAYMENT", date, amount: Number(p.amount) }];
  const holds: AllocationHold[] = [];
  const warnings: AllocationWarning[] = [];
  const latestReview = await db.paymentTestDataReview.findFirst({ where: { paymentId: p.id }, orderBy: { seq: "desc" }, select: { action: true } });
  if (latestReview?.action === "MARK") holds.push({ code: "TEST_DATA_REVIEWED", message: "Transaksi ini ditandai sebagai DATA UJI yang sudah diperiksa (tidak ada uang yang berpindah). Mengalokasikannya ke rekening akan mengarang pergerakan uang: buka kembali penandaan data uji lebih dulu bila memang perlu ditinjau ulang." });
  if (p.cashAccountId) holds.push({ code: "ALREADY_ALLOCATED", message: "Pembayaran ini sudah berakun. Alokasi hanya mengisi yang masih kosong; pembayaran berakun yang keliru dikoreksi lewat pembalikan lalu pencatatan ulang." });
  if (p.reversal) {
    if (p.reversal.cashAccountId) holds.push({ code: "NOT_ALLOCATABLE", message: "Pembaliknya sudah berakun berbeda dari pembayaran asal yang kosong: data tidak konsisten, periksa audit database." });
    else rows.push({ id: p.reversal.id, type: "REVERSAL", date: dateToIso(p.reversal.paymentDate), amount: Number(p.reversal.amount) });
  }
  if (!acct.isActive) holds.push({ code: "ACCOUNT_INACTIVE", message: `Akun ${acct.name} tidak aktif.` });
  // R7-G3 (keputusan CEO #145 (b)): akun PENAMPUNG payment gateway (#108) hanya menerima pembayaran invoice asal website; pengaitan pembayaran invoice LOKAL ke akun itu = pembayaran manual yang mencampur saldo
  // Midtrans, jadi DITAHAN (tanpa jalur timpa). Dibaca ulang di transaksi simpan SESUDAH `shareLockCashAccount` (allocatePayment) — penetapan yang sedang berjalan ditunggu lalu terlihat.
  const clearingHold = await clearingPaymentHold(db, { cashAccountId: acct.id, invoice: { id: p.invoiceId, number: p.invoice.number, externalSource: p.invoice.externalSource }, channel: "ALLOCATION" });
  if (clearingHold) holds.push({ code: CLEARING_PAYMENT_NOT_WEB, message: clearingHold.message });
  for (const r of rows) if (r.date < opening) holds.push({ code: "BEFORE_OPENING", message: `${r.type === "PAYMENT" ? "Pembayaran" : "Pembalikan"} bertanggal ${formatDateLong(r.date)} mendahului saldo awal akun ${acct.name} (${formatDateLong(opening)}). DITAHAN (tidak ada jalur timpa): buku kas akun ini hanya menghitung mutasi sejak saldo awalnya, sehingga pembayaran ini akan hilang dari saldo dan laporan akun itu — padahal belum terbukti uangnya sudah masuk saldo awal. Tentukan dari rekening koran rekening mana yang benar-benar menerima; perbaikan saldo awal hanya lewat jalur resmi bila terbukti keliru, dan tinjau dampaknya terhadap akun penampung, pendapatan, PPN, dan PPh bersama akuntan.` });
  const minDate = rows.map((r) => r.date).sort()[0]!;
  const lock = await getBooksLock(db);
  if (lock && minDate <= lock) holds.push({ code: "PERIOD_CLOSED", message: `Buku sudah ditutup sampai ${formatDateLong(lock)}: angka periode yang memuat tanggal ${formatDateLong(minDate)} sudah dibekukan, sedangkan pengaitan memindahkan nilai dari akun penampung 1-1450 ke kas/bank. DITAHAN sampai periode dibuka kembali lewat prosedur Tutup Buku.` });
  const finals = await db.bankStatement.findMany({ where: { cashAccountId: acct.id, status: "FINALIZED", periodEnd: { gte: isoToDate(minDate) } }, orderBy: { periodEnd: "asc" }, select: { id: true, periodStart: true, periodEnd: true } });
  for (const s of finals.slice(0, 1)) holds.push({ code: "RECON_FINAL", message: `Rekonsiliasi FINAL ${dateToIso(s.periodStart)} s.d. ${dateToIso(s.periodEnd)} pada akun ${acct.name} sudah/akan memuat tanggal ${formatDateLong(minDate)} (akhir periode ≥ tanggal pembayaran): saldo buku yang sudah difinalkan akan bergeser. DITAHAN sampai rekonsiliasi terakhir dibuka kembali (alasan wajib).` });

  // peringatan (tidak menahan, tetapi bagian yang `requires` wajib dipenuhi saat menyimpan)
  if (date === opening) warnings.push({ code: "AT_OPENING", requires: "confirmOpeningDate", message: `Tanggal pembayaran sama dengan tanggal saldo awal ${acct.name}. Konfirmasi bahwa saldo awal belum memuat transaksi hari itu agar tidak terhitung dua kali.` });
  const [entries, otherPays, lines, drafts] = await Promise.all([
    db.cashEntry.findMany({ where: { direction: "IN", entryType: "ENTRY", status: { in: ["APPROVED", "PENDING"] }, reversal: { is: null }, amount: p.amount }, select: { id: true, entryDate: true, description: true, cashAccount: { select: { name: true } } } }),
    db.payment.findMany({ where: { id: { not: p.id }, invoiceId: { not: p.invoiceId }, entryType: "PAYMENT", cashAccountId: acct.id, amount: p.amount, reversal: { is: null } }, select: { id: true, paymentDate: true, invoice: { select: { number: true } } } }),
    db.bankStatementLine.findMany({ where: { amount: p.amount, statement: { cashAccountId: acct.id, status: { in: ["DRAFT", "FINALIZED"] } } }, select: { id: true, txDate: true, description: true, matches: { select: { amount: true } } } }),
    db.bankStatement.count({ where: { cashAccountId: acct.id, status: "DRAFT", periodStart: { lte: isoToDate(date) }, periodEnd: { gte: isoToDate(date) } } }),
  ]);
  const dupEntries = entries.filter((e) => dayDiff(dateToIso(e.entryDate), date) <= 7);
  const dupPays = otherPays.filter((o) => dayDiff(dateToIso(o.paymentDate), date) <= 7);
  if (dupEntries.length > 0 || dupPays.length > 0) {
    warnings.push({ code: "POSSIBLE_DUPLICATE", requires: "notDuplicateReason", message: `Mungkin sudah dicatat juga: ${[...dupEntries.map((e) => `penerimaan lain ${dateToIso(e.entryDate)} ${e.cashAccount.name} “${e.description}”`), ...dupPays.map((o) => `pembayaran invoice ${o.invoice.number ?? ""} ${dateToIso(o.paymentDate)}`)].join("; ")}. Tulis alasan bahwa ini BUKAN ganda (mis. dibuktikan mutasi bank).` });
  }
  const near = lines.filter((l) => dayDiff(dateToIso(l.txDate), date) <= 5);
  const unmatchedNear = near.filter((l) => l.matches.reduce((s, m) => s + Number(m.amount), 0) === 0);
  if (unmatchedNear.length > 0) warnings.push({ code: "BANK_EVIDENCE", message: `Ada mutasi bank bernominal sama pada ${acct.name} yang belum tercocok (${unmatchedNear.slice(0, 2).map((l) => dateToIso(l.txDate)).join(", ")}): bukti bahwa rekening ini benar.` });
  else if (near.length === 0) warnings.push({ code: "NO_BANK_EVIDENCE", message: `Tidak ada mutasi bank bernominal sama (±5 hari) pada ${acct.name} yang diimpor. Pastikan di rekening koran bahwa uangnya memang masuk ke rekening ini.` });
  if (drafts > 0) warnings.push({ code: "DRAFT_RECON", message: `Ada rekening koran DRAFT pada ${acct.name} yang memuat tanggal ini: pembayaran ini akan tampil sebagai transaksi buku yang dapat dicocokkan.` });
  const m = p.method.trim().toLowerCase();
  if ((m === "tunai" && acct.kind === "BANK") || (/^(transfer|qris|virtual account|va)$/.test(m) && acct.kind === "KAS")) warnings.push({ code: "METHOD_KIND", message: `Metode ${p.method} tidak lazim untuk akun berjenis ${acct.kind === "BANK" ? "Bank" : "Kas"}.` });
  const refunded = p.refunds.filter((r) => r.entryType === "REFUND" && !r.reversal && r.cashAccountId && r.cashAccountId !== acct.id);
  if (refunded.length > 0) warnings.push({ code: "REFUND_OTHER_ACCOUNT", message: `Refund atas pembayaran ini dibayar dari akun lain (${[...new Set(refunded.map((r) => r.cashAccount!.name))].join(", ")}). Refund tidak harus dari rekening yang sama; periksa bahwa rekening penerima memang ${acct.name}.` });

  // dampak (nilai kas pada akun tujuan sejak tanggal baris; pendapatan & PPN tidak berubah karena baris sudah dibukukan ke 1-1450)
  const net = rows.reduce((s, r) => s + r.amount, 0);
  const data = await loadStmtData(todayIso(env().APP_TIMEZONE), db);
  const stmtAcct = data.accounts.find((a) => a.id === acct.id);
  const before = stmtAcct ? accountBalance(stmtAcct, data, todayIso(env().APP_TIMEZONE)) : 0;
  const impact = {
    accountBalanceDelta: net, accountBalanceBefore: before, accountBalanceAfter: before + net, unallocatedDelta: 0 - net, revenueDelta: 0, vatDelta: 0,
    note: `Saldo ${acct.name} ${net >= 0 ? "bertambah" : "berkurang"} ${R(Math.abs(net))} (${rows.map((r) => `${r.type === "PAYMENT" ? "pembayaran" : "pembalik"} ${r.date}`).join(" + ")}); akun penampung 1-1450 turun ${R(Math.abs(net))}; pendapatan, PPN, dan PPh tidak berubah (sudah dibukukan); arus kas: bagian "tidak masuk saldo" menjadi penerimaan/pengeluaran akun.`,
  };
  const token = createHash("sha256").update(JSON.stringify({
    p: p.id, a: acct.id, ai: acct.isActive, ao: opening, rows, lock, finals: finals.map((s) => s.id), dup: [...dupEntries.map((e) => e.id), ...dupPays.map((o) => o.id)].sort(),
    ev: near.map((l) => l.id).sort(), allocated: !!p.cashAccountId, holds: holds.map((h) => h.code),
  })).digest("hex");
  return { paymentId: p.id, accountId: acct.id, accountName: acct.name, rows, holds, warnings, allowed: holds.length === 0, impact, token };
}

export async function previewPaymentAllocation(actor: Actor, paymentId: string, raw: unknown): Promise<AllocationPreview> {
  assertCan(actor, "finance:view");
  const id = parseInput(z.object({ id: uuid }), { id: paymentId }).id;
  const { accountId } = parseInput(z.object({ accountId: uuid }), raw);
  return buildAllocationPreview(prisma, id, accountId);
}

export const allocationSchema = z.object({
  accountId: uuid,
  reason: requiredText(5, 400, "Alasan & bukti"),
  /** Token pratinjau: keadaan dibaca ulang saat menyimpan; berubah sejak pratinjau → ditolak. */
  token: z.string().min(16).max(128),
  confirmOpeningDate: z.boolean().optional().default(false),
  notDuplicateReason: z.string().trim().max(400).optional(),
});

/**
 * Mengisi akun pada pembayaran tanpa akun (dan pembaliknya) — SATU transaksi: kunci invoice/akun/item bank → pemeriksaan ulang penuh → jejak ALLOCATE (alasan + bukti) → isi-sekali.
 * Parameter apa pun yang menyerupai "paksa/timpa" TIDAK ADA: penahan keras selalu menolak.
 */
export async function allocatePayment(actor: Actor, paymentId: string, raw: unknown): Promise<AllocationPreview> {
  assertCan(actor, "payment:reverse");
  const id = parseInput(z.object({ id: uuid }), { id: paymentId }).id;
  const input = parseInput(allocationSchema, raw);
  return transaction(async (tx) => {
    const pre = await tx.payment.findUnique({ where: { id }, select: { invoiceId: true, reversal: { select: { id: true } } } });
    if (!pre) throw Errors.notFound("Pembayaran");
    await lockInvoice(tx, pre.invoiceId);
    await shareLockCashAccount(tx, input.accountId);
    await shareLockFreeze(tx, input.accountId); // sebelum kunci item bank: tidak lolos di sela penutupan buku / finalisasi rekonsiliasi yang sedang berjalan
    await lockBankItems(tx, [{ type: "PAYMENT", id }, ...(pre.reversal ? [{ type: "PAYMENT" as const, id: pre.reversal.id }] : [])]);
    const preview = await buildAllocationPreview(tx, id, input.accountId);
    if (!preview.allowed) {
      throw Errors.conflict(`Pengaitan ditahan: ${preview.holds.map((h) => h.message).join(" ")}`, { reason: "ALLOCATION_HELD", holds: preview.holds.map((h) => h.code) });
    }
    if (preview.token !== input.token) {
      throw Errors.conflict("Keadaan berubah sejak pratinjau (akun, periode, rekonsiliasi, atau bukti). Muat ulang pratinjau lalu periksa lagi sebelum menyimpan.", { reason: "PREVIEW_STALE" });
    }
    const needOpening = preview.warnings.some((w) => w.requires === "confirmOpeningDate");
    const needDup = preview.warnings.some((w) => w.requires === "notDuplicateReason");
    if (needOpening && !input.confirmOpeningDate) throw Errors.conflict("Tanggal pembayaran sama dengan saldo awal akun: konfirmasi bahwa saldo awal belum memuat transaksi hari itu.", { reason: "OPENING_DATE_CONFIRM_REQUIRED" });
    if (needDup && (input.notDuplicateReason ?? "").trim().length < 5) throw Errors.validation("Mungkin sudah dicatat juga sebagai penerimaan lain: tulis alasan bahwa ini bukan ganda (minimal 5 karakter).", { notDuplicateReason: "Wajib diisi, minimal 5 karakter" });
    const evidence = { holds: preview.holds, warnings: preview.warnings, impact: preview.impact, rows: preview.rows, confirmOpeningDate: input.confirmOpeningDate, notDuplicateReason: input.notDuplicateReason ?? null } as unknown as Prisma.InputJsonValue;
    for (const r of preview.rows) { // pembayaran dulu, lalu pembaliknya (pagar DB mensyaratkan urutan itu)
      await tx.paymentAccountCheck.create({ data: { paymentId: r.id, kind: "ALLOCATE", accountId: input.accountId, reason: input.reason.trim(), evidence, decidedById: actor.userId } });
      await tx.payment.update({ where: { id: r.id }, data: { cashAccountId: input.accountId } });
    }
    if (needDup) await tx.paymentAccountCheck.create({ data: { paymentId: id, kind: "CONFIRM_NOT_DUPLICATE", accountId: input.accountId, reason: input.notDuplicateReason!.trim(), evidence, decidedById: actor.userId } });
    const inv = await tx.invoice.findUniqueOrThrow({ where: { id: pre.invoiceId }, select: { number: true } });
    await writeAudit(tx, actor, {
      action: "payment.allocate", entityType: "Invoice", entityId: pre.invoiceId,
      summary: `Pembayaran ${R(preview.rows[0]!.amount)} (${preview.rows[0]!.date}) pada invoice ${inv.number ?? ""} dikaitkan ke akun ${preview.accountName}${preview.rows.length > 1 ? " bersama pembaliknya" : ""}`.replace("  ", " "),
      before: { accountId: null, rows: preview.rows.map((r) => r.id) }, after: { accountId: input.accountId, accountBalanceDelta: preview.impact.accountBalanceDelta, unallocatedDelta: preview.impact.unallocatedDelta, warnings: preview.warnings.map((w) => w.code) },
      reason: input.reason.trim(),
    });
    return preview;
  });
}

// ───────────────────────────── Konfirmasi (tidak mengubah angka) ─────────────────────────────
export const confirmSchema = z.object({
  kind: z.enum(["CONFIRM_ACCOUNT", "CONFIRM_IN_OPENING", "CONFIRM_OPENING_EXCLUDES", "CONFIRM_NOT_DUPLICATE"]),
  reason: requiredText(5, 400, "Alasan & bukti"),
});

/** Mencatat bahwa suatu dugaan sudah DIPERIKSA dengan bukti. Tidak mengubah saldo/laporan; hanya menutup butir pemeriksaan. Append-only. */
export async function confirmPaymentCheck(actor: Actor, paymentId: string, raw: unknown): Promise<PaymentCheckItemDto> {
  assertCan(actor, "payment:reverse");
  const id = parseInput(z.object({ id: uuid }), { id: paymentId }).id;
  const input = parseInput(confirmSchema, raw);
  await transaction(async (tx) => {
    const p = await tx.payment.findUnique({ where: { id }, select: { invoiceId: true } });
    if (!p) throw Errors.notFound("Pembayaran");
    await lockInvoice(tx, p.invoiceId);
    const item = (await loadPaymentChecks(tx, { paymentId: id }))[0];
    if (!item) throw Errors.notFound("Pembayaran");
    const applicable: Record<typeof input.kind, boolean> = {
      CONFIRM_ACCOUNT: item.accountId !== null,
      CONFIRM_IN_OPENING: item.flags.includes("BEFORE_OPENING") && item.accountId !== null,
      CONFIRM_OPENING_EXCLUDES: item.flags.includes("AT_OPENING") && item.accountId !== null,
      CONFIRM_NOT_DUPLICATE: item.flags.includes("POSSIBLE_DUPLICATE"),
    };
    if (!applicable[input.kind]) throw Errors.conflict("Konfirmasi ini tidak berlaku untuk pembayaran tersebut (bendera pemeriksaan tidak ada, atau belum berakun).", { reason: "CHECK_NOT_APPLICABLE" });
    if (item.checks.some((c) => c.kind === input.kind && (input.kind !== "CONFIRM_ACCOUNT" || c.accountName === item.accountName))) throw Errors.conflict("Butir ini sudah dikonfirmasi.", { reason: "CHECK_ALREADY_CONFIRMED" });
    const evidence = { flags: item.flags, notes: item.notes, evidence: item.evidence } as unknown as Prisma.InputJsonValue;
    await tx.paymentAccountCheck.create({ data: { paymentId: id, kind: input.kind, accountId: item.accountId, reason: input.reason.trim(), evidence, decidedById: actor.userId } });
    await writeAudit(tx, actor, {
      action: "payment.check_confirm", entityType: "Invoice", entityId: p.invoiceId,
      summary: `Pemeriksaan pembayaran ${R(item.amount)} (${item.date}) invoice ${item.invoiceNumber ?? ""}: ${input.kind}`.replace("  ", " "),
      before: { flags: item.flags }, after: { kind: input.kind, accountId: item.accountId }, reason: input.reason.trim(),
    });
  });
  const after = (await loadPaymentChecks(prisma, { paymentId: id }))[0];
  if (!after) throw Errors.notFound("Pembayaran");
  return after;
}

// ───────────────────────────── Pemeriksaan DP sebuah invoice ─────────────────────────────
/**
 * Untuk sebuah invoice (nomor atau id): rekening yang BENAR-BENAR menerima DP (petunjuk dari pembayaran, rincian draft, dan mutasi bank di SEMUA akun) dan apakah nilainya sudah
 * termasuk saldo awal rekening itu. DP sebelum saldo awal PERLU PEMERIKSAAN dan TIDAK dibalik/dicatat ulang otomatis — keluaran ini tidak menawarkan pencatatan ulang.
 */
export async function checkInvoiceDp(db: Client, ref: string): Promise<InvoiceDpCheckDto | null> {
  const inv = await db.invoice.findFirst({
    where: { OR: [{ number: ref }, ...(uuid.safeParse(ref).success ? [{ id: ref }] : [])] },
    include: { dpCashAccount: { select: { name: true } }, payments: { where: { entryType: "PAYMENT" }, include: { cashAccount: { select: { name: true, openingDate: true } }, reversal: { select: { id: true } }, accountChecks: { where: { kind: "CONFIRM_IN_OPENING" }, orderBy: { seq: "desc" }, take: 1, include: { decidedBy: { select: { name: true } } } } }, orderBy: [{ paymentDate: "asc" }, { createdAt: "asc" }] } },
  });
  if (!inv) return null;
  const dps = inv.payments.filter((p) => p.isDownPayment);
  const dpAmount = Number(inv.downPaymentAmount);
  const notes: string[] = ["Pemeriksaan ini hanya membaca. DP tidak otomatis dibalik atau dicatat kembali sebagai uang masuk; pencatatan ulang hanya bila terbukti uangnya masuk SESUDAH saldo awal rekening yang benar. “Sudah termasuk saldo awal” baru dinyatakan setelah Finance memastikan rekening dan buktinya (konfirmasi pada halaman Pemeriksaan pembayaran)."];
  if (dps.length === 0) notes.push(dpAmount > 0 ? `Invoice mencantumkan DP ${R(dpAmount)} tetapi tidak ada baris pembayaran DP: periksa pembayaran biasa pada invoice ini dan rincian draft.` : "Invoice ini tidak memiliki DP.");
  const out: InvoiceDpCheckDto["payments"] = [];
  for (const p of dps) {
    const date = dateToIso(p.paymentDate);
    const lines = await db.bankStatementLine.findMany({
      where: { amount: p.amount, statement: { status: { in: ["DRAFT", "FINALIZED"] } } },
      select: { txDate: true, amount: true, description: true, matches: { select: { amount: true } }, statement: { select: { cashAccount: { select: { name: true } } } } },
    });
    const near = lines.filter((l) => dayDiff(dateToIso(l.txDate), date) <= 10).map((l) => ({ accountName: l.statement.cashAccount.name, date: dateToIso(l.txDate), amount: Number(l.amount), description: l.description, matched: l.matches.length > 0 }));
    const opening = p.cashAccount ? dateToIso(p.cashAccount.openingDate) : null;
    const rel = opening === null ? null : date < opening ? "BEFORE" : date === opening ? "AT" : "AFTER";
    const reversed = !!p.reversal;
    const name = p.cashAccount?.name ?? null;
    const confirmedChk = p.accountChecks[0] ?? null;
    const confirmedInOpening = confirmedChk && rel === "BEFORE" ? { byName: confirmedChk.decidedBy.name, at: confirmedChk.createdAt.toISOString(), reason: confirmedChk.reason } : null;
    const bookEffect: InvoiceDpCheckDto["payments"][number]["bookEffect"] = reversed ? "REVERSED" : rel === null ? "UNALLOCATED_ONLY" : rel === "BEFORE" ? "SKIPPED_BEFORE_OPENING" : "ACCOUNT_BALANCE";
    const conclusion = reversed ? "Sudah dibalik: tidak lagi dihitung sebagai uang masuk; periksa pembayaran pengganti (bila ada)."
      : rel === null ? "BELUM berakun: DP ini masuk buku besar lewat akun penampung 1-1450 (dihitung sebagai pendapatan) tetapi belum masuk saldo rekening mana pun. Tentukan rekening yang benar-benar menerima lewat Pemeriksaan pembayaran → Alokasikan. Bila tanggalnya sebelum saldo awal semua akun, pengaitan ditahan: periksa dari rekening koran apakah uangnya sudah termasuk saldo awal rekening tertentu. Jangan dibalik atau dicatat ulang otomatis."
      : rel === "BEFORE" ? (confirmedInOpening
        ? `DP bertanggal ${date}, sebelum saldo awal ${name} (${opening}). DIKONFIRMASI Finance (${confirmedInOpening.byName}): sudah termasuk saldo awal rekening itu — “${confirmedInOpening.reason}”. Buku kas ${name} tidak menghitungnya; tidak dibalik atau dicatat ulang.`
        : `DP bertanggal ${date}, sebelum saldo awal ${name} (${opening}) — PERLU PEMERIKSAAN. Buku kas ${name} hanya menghitung mutasi sejak saldo awal, jadi DP ini tidak muncul di saldo rekening itu. Rekening yang benar-benar menerima dan apakah nilainya sudah masuk saldo awal ${name} BELUM terbukti: cocokkan dengan rekening koran dan saldo awal. Nyatakan “sudah termasuk saldo awal” hanya setelah Finance memastikan rekening dan buktinya. Jangan dibalik atau dicatat ulang otomatis.`)
      : rel === "AT" ? `DP bertanggal tepat pada saldo awal ${name} (${opening}): buku menghitungnya. Pastikan saldo awal rekening belum memuat DP ini agar tidak ganda.`
      : `DP bertanggal ${date}, sesudah saldo awal ${name} (${opening}): dihitung buku pada rekening ini. Pastikan dengan mutasi bank bahwa uangnya memang masuk ke ${name}.`;
    out.push({ paymentId: p.id, date, amount: Number(p.amount), accountName: name, accountOpeningDate: opening, openingRelation: rel, bookEffect, countedInBooks: !reversed && rel !== "BEFORE", confirmedInOpening, reversed, bankLines: near, conclusion });
    const others = [...new Set(near.filter((l) => l.accountName !== name).map((l) => l.accountName))];
    if (others.length > 0) notes.push(`Mutasi bank bernominal sama (±10 hari) juga ada pada akun lain (${others.join(", ")}): pastikan rekening yang benar-benar menerima DP.`);
  }
  const declaredAtDraft = inv.dpReceivedDate || inv.dpCashAccount ? { date: inv.dpReceivedDate ? dateToIso(inv.dpReceivedDate) : null, accountName: inv.dpCashAccount?.name ?? null } : null;
  if (declaredAtDraft && dps[0] && (declaredAtDraft.accountName !== (dps[0].cashAccount?.name ?? null) || declaredAtDraft.date !== dateToIso(dps[0].paymentDate))) notes.push("Rincian DP pada draft berbeda dari pembayaran DP yang tercatat: periksa mana yang benar.");
  return { invoiceId: inv.id, invoiceNumber: inv.number, customerName: inv.customerNameSnapshot, dpAmount, payments: out, declaredAtDraft, notes };
}

export async function getInvoiceDpCheck(actor: Actor, ref: string): Promise<InvoiceDpCheckDto> {
  assertCan(actor, "finance:view");
  const r = parseInput(z.object({ ref: z.string().trim().min(1).max(80) }), { ref }).ref;
  const out = await checkInvoiceDp(prisma, r);
  if (!out) throw Errors.notFound("Invoice");
  return out;
}

