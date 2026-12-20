import { afterAll, afterEach, describe, expect, it, vi } from "vitest";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { prisma } from "@/server/db";
import { demiChefInput, legacyPayment, makeProof, resetDb, seedFixtures, type Fixtures } from "../helpers/db";
import { cancelInvoice, createDraft, issueInvoice } from "@/server/services/invoices";
import { recordPayment, refundPayment, reversePayment } from "@/server/services/payments";
import { approveEntry, cancelPendingEntry, createEntry, createTransfer, rejectEntry, reverseEntry, reverseTransfer } from "@/server/services/cash-entries";
import { createJournal, reverseJournal } from "@/server/services/journals";
import { getBalanceSheet, getGeneralLedger, getGlIncomeStatement, getTrialBalance } from "@/server/services/finance-ledger";
import { getCashFlow, getIncomeStatement, runStatement } from "@/server/services/finance-statements";
import { closePeriod, getPeriodChecklist } from "@/server/services/periods";
import { AppError } from "@/server/errors";

/**
 * ═══════════ TEST EMAS BUKU KAS (pagar regresi buku akrual — docs/RENCANA-AKRUAL.md §2.4, WP-01) ═══════════
 *
 * Fixture fuzz BERSEMI TETAP (≥ 300 kejadian yang berhasil: invoice ber/tanpa PPN, DP saat terbit, pembayaran + PPh dipotong, pembalikan, refund sebagian/penuh
 * (+ batal invoice), pembalikan refund, entri kas staf/Finance (disetujui/ditolak/dibatalkan), penerimaan lain, pendanaan, investasi, setoran PPN, transfer,
 * pembalikan entri/transfer, jurnal manual + pembalik, pembayaran DATA LAMA tanpa akun (1-1450) dan pra-saldo-awal (+ pembalik salah catat), invoice batal,
 * serta tutup buku bulanan) disimulasikan KRONOLOGIS dengan jam palsu (hanya `Date`) sehingga "hari ini" — tanggal pembalikan — deterministik.
 *
 * Keluarannya diserialisasi KANONIK (tanpa UUID, tanpa cap waktu, urutan dalam satu hari dinormalkan) dari: neraca saldo, buku besar SEMUA akun yang bermutasi,
 * laba rugi buku besar & laba rugi tahap 1, neraca, arus kas, tabel laporan (`runStatement`, tanpa teks judul/penafian), dan foto + hash periode tertutup.
 * Hasilnya harus IDENTIK BYTE PER BYTE dengan `tests/fixtures/cash-golden.json`, yang dibuat SEBELUM perubahan buku akrual apa pun.
 *
 * Memperbarui baseline (hanya bila perubahan angka buku kas memang DISENGAJA dan disetujui): `UPDATE_CASH_GOLDEN=1 npx vitest run --project integration cash-golden`.
 * Baseline yang hilang TIDAK dibuat otomatis — tes gagal.
 */
const BASELINE = path.resolve(import.meta.dirname, "../fixtures/cash-golden.json");
const SEED = 20_261_206;
const EVENTS = 420;
const OPEN = "2025-01-01";
const LAST_DAY = "2026-11-30";
/** Tutup buku bulanan berurutan Januari 2025 … Juni 2026 (bulan setelahnya tetap terbuka). */
const CLOSE_THROUGH = { year: 2026, month: 6 };
/** "Sekarang" saat laporan disusun: 1 Des 2026 12:00 WIB. */
const REPORT_NOW = "2026-12-01T05:00:00.000Z";

const dayMs = 86_400_000;
const isoPlus = (base: string, n: number) => new Date(Date.parse(`${base}T00:00:00Z`) + n * dayMs).toISOString().slice(0, 10);
const SPAN = Math.round((Date.parse(`${LAST_DAY}T00:00:00Z`) - Date.parse(`${OPEN}T00:00:00Z`)) / dayMs);
const monthEnd = (y: number, m: number) => new Date(Date.UTC(y, m, 0)).toISOString().slice(0, 10);
const monthIdx = (y: number, m: number) => y * 12 + (m - 1);
function rng(seed: number) {
  return () => { seed |= 0; seed = (seed + 0x6d2b79f5) | 0; let t = Math.imul(seed ^ (seed >>> 15), 1 | seed); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
}

let fx: Fixtures;
let clockSeq = 0;
/** Jam palsu: hari simulasi pukul 12:00 WIB + detik berurutan (cap waktu berbeda per langkah, tanggal WIB tetap). */
const setDay = (day: string) => { vi.setSystemTime(new Date(Date.parse(`${day}T05:00:00.000Z`) + (clockSeq++) * 1000)); };

afterEach(() => { vi.useRealTimers(); });
afterAll(async () => { await prisma.$disconnect(); });

type Kind =
  | "invoice" | "invoice_dp" | "payment" | "payment_unallocated" | "payment_preopening" | "payrev" | "refund_partial" | "refund_full_cancel"
  | "refund_reversal" | "invoice_cancel" | "exp_staff" | "exp_fin" | "income" | "financing" | "investing" | "vat_deposit" | "transfer"
  | "entryrev" | "trrev" | "journal" | "jrev";
const WEIGHTS: [Kind, number][] = [
  ["invoice", 9], ["invoice_dp", 3], ["payment", 14], ["payment_unallocated", 2], ["payment_preopening", 2], ["payrev", 3], ["refund_partial", 2],
  ["refund_full_cancel", 1], ["refund_reversal", 1], ["invoice_cancel", 1], ["exp_staff", 8], ["exp_fin", 6], ["income", 3], ["financing", 2],
  ["investing", 2], ["vat_deposit", 1], ["transfer", 4], ["entryrev", 2], ["trrev", 1], ["journal", 5], ["jrev", 2],
];
const JOURNAL_POOL = ["1-1300", "1-1400", "1-2100", "1-2200", "1-2900", "2-1100", "2-1200", "2-2100", "3-1100", "3-1200", "3-2100", "4-2100", "5-1100", "5-1300", "6-1100", "6-1600", "6-2000", "7-1100"];

interface Inv { id: string; date: string; balance: number; whUsed: number; cap: number }
interface Pay { id: string; invoiceId: string; date: string; amount: number; wh: number; acctId: string | null; reversed: boolean; refunded: number; refundedWh: number; preOpening: boolean }

async function simulate(): Promise<Record<string, number>> {
  const r = rng(SEED);
  const pick = <T,>(xs: readonly T[]): T => xs[Math.floor(r() * xs.length)]!;
  const totalW = WEIGHTS.reduce((s, [, w]) => s + w, 0);
  const pickKind = (): Kind => { let x = r() * totalW; for (const [k, w] of WEIGHTS) { x -= w; if (x < 0) return k; } return WEIGHTS[0]![0]; };
  const code = (c: string) => fx.coa[c]!;
  const acctIds = [fx.bankAcctId, fx.cashAcctId];
  const done: Record<string, number> = {};
  const ok = (k: string) => { done[k] = (done[k] ?? 0) + 1; };
  const attempt = async (k: string, fn: () => Promise<boolean | void>) => {
    try { if ((await fn()) !== false) ok(k); } catch (e) { if (!(e instanceof AppError)) throw e; ok(`ditolak:${k}`); }
  };

  // Rencana kejadian (urut hari) disusun lebih dulu dari bilangan acak yang sama → urutan pemanggilan service sepenuhnya deterministik.
  const plan = Array.from({ length: EVENTS }, (_, i) => ({ i, day: isoPlus(OPEN, Math.floor(r() * (SPAN + 1))), kind: pickKind() }))
    .sort((a, b) => a.day.localeCompare(b.day) || a.i - b.i);

  const invoices: Inv[] = [];
  const payments: Pay[] = [];
  const refunds: { id: string; reversed: boolean }[] = [];
  const entries: { id: string; reversed: boolean }[] = [];
  const pending: { id: string; date: string; by: "staff" | "staff2" }[] = [];
  const transfers: { id: string; reversed: boolean }[] = [];
  const journals: { id: string; reversed: boolean }[] = [];
  let nextClose = { year: 2025, month: 1 };

  const closeDue = async (day: string) => {
    while (monthIdx(nextClose.year, nextClose.month) <= monthIdx(CLOSE_THROUGH.year, CLOSE_THROUGH.month) && monthEnd(nextClose.year, nextClose.month) < day) {
      const end = monthEnd(nextClose.year, nextClose.month);
      // pengajuan yang masih menunggu dan bertanggal ≤ akhir bulan diputuskan lebih dulu (syarat WAJIB tutup buku)
      for (const p of pending.filter((x) => x.date <= end)) {
        if (r() < 0.7) { await approveEntry(fx.finance, p.id); entries.push({ id: p.id, reversed: false }); ok("exp_staff:disetujui"); }
        else { await rejectEntry(fx.finance, p.id, { reason: "Ditolak saat tutup buku" }); ok("exp_staff:ditolak"); }
        pending.splice(pending.indexOf(p), 1);
      }
      const cl = await getPeriodChecklist(fx.finance, nextClose);
      await closePeriod(fx.finance, { ...nextClose, note: `Tutup buku ${end}`, acknowledge: cl.checks.filter((c) => c.severity === "SOFT" && !c.ok).map((c) => c.id) });
      ok("tutup-buku");
      nextClose = nextClose.month === 12 ? { year: nextClose.year + 1, month: 1 } : { year: nextClose.year, month: nextClose.month + 1 };
    }
  };

  vi.useFakeTimers({ toFake: ["Date"] });
  setDay(OPEN);
  await createJournal(fx.finance, {
    kind: "OPENING", journalDate: OPEN, description: "Saldo awal aset tetap, pinjaman, dan modal",
    lines: [{ accountId: code("1-2100"), debit: 4_000_000, credit: 0 }, { accountId: code("2-2100"), debit: 0, credit: 1_500_000 }, { accountId: code("3-1100"), debit: 0, credit: 2_500_000 }],
  });
  ok("journal-opening");

  for (const ev of plan) {
    setDay(ev.day);
    await closeDue(ev.day);
    setDay(ev.day);
    const today = ev.day;
    const back = (max: number) => isoPlus(today, -Math.floor(r() * (max + 1))); // tanggal transaksi boleh mundur beberapa hari (bisa jatuh di bulan tertutup → ditolak)
    const actorFin = () => pick([fx.finance, fx.admin]);
    const k = ev.kind;
    await attempt(k, async () => {
      if (k === "invoice" || k === "invoice_dp") {
        const preOpen = k === "invoice" && invoices.length < 40 && r() < 0.15; // sebagian invoice mendahului tanggal mulai pembukuan (tanpa PPN)
        const date = preOpen ? isoPlus(OPEN, -1 - Math.floor(r() * 60)) : back(5);
        const taxed = !preOpen && r() < 0.45;
        const nLines = 1 + Math.floor(r() * 3);
        const base = demiChefInput(fx).lines[0]!;
        const lines = Array.from({ length: nLines }, () => ({
          ...base, quantity: 1 + Math.floor(r() * 6), unitPrice: pick([750_000, 1_250_000, 2_000_000, 3_500_000]), discount: r() < 0.2 ? 50_000 * (1 + Math.floor(r() * 4)) : 0, taxConfigId: taxed ? fx.ppnId : null,
        }));
        const extras = r() < 0.3 ? { transport: 100_000 * Math.floor(r() * 5), admin: 25_000 * Math.floor(r() * 4), extraDiscount: r() < 0.5 ? 100_000 : 0 } : {};
        const dp = k === "invoice_dp" ? { downPayment: 500_000 * (1 + Math.floor(r() * 4)), dpReceivedDate: date, dpCashAccountId: pick(acctIds), dpMethod: "Transfer", dpReference: `DP-${ev.i}`, dpProofFileId: fx.dpProofId } : {};
        const draft = await createDraft(fx.finance, demiChefInput(fx, { invoiceDate: date, paymentTermDays: 30, lines, ...extras, ...dp }));
        const inv = await issueInvoice(fx.finance, draft.id);
        invoices.push({ id: inv.id, date, balance: inv.amounts.balance, whUsed: 0, cap: inv.amounts.total - inv.amounts.tax });
        if (k === "invoice_dp") {
          const dpRow = await prisma.payment.findFirstOrThrow({ where: { invoiceId: inv.id } });
          payments.push({ id: dpRow.id, invoiceId: inv.id, date, amount: Number(dpRow.amount), wh: 0, acctId: dpRow.cashAccountId, reversed: false, refunded: 0, refundedWh: 0, preOpening: false });
        }
        if (taxed) ok("invoice:ppn");
      } else if (k === "payment" || k === "payment_unallocated" || k === "payment_preopening") {
        const open = invoices.filter((x) => x.balance > 0);
        if (!open.length) return false;
        const t = pick(open);
        const settled = r() < 0.35 ? t.balance : Math.min(t.balance, 250_000 * (1 + Math.floor(r() * 16)));
        const wh = r() < 0.3 ? Math.max(Math.min(Math.floor(settled * 0.02), t.cap - t.whUsed, settled - 1), 0) : 0;
        const amount = settled - wh;
        const method = r() < 0.7 ? "Transfer" : "Tunai";
        const chosen = method === "Tunai" ? fx.cashAcctId : pick(acctIds);
        const date = k === "payment" ? back(3) : today;
        const input = { invoiceId: t.id, paymentDate: date, amount, withholdingAmount: wh, withholdingRef: wh > 0 ? `BP-${ev.i}` : null, method, cashAccountId: chosen };
        const actor = r() < 0.5 ? fx.staff : fx.finance;
        let id: string; let acct: string | null = chosen; let pdate = date;
        if (k === "payment") id = (await recordPayment(actor, input)).id;
        else if (k === "payment_unallocated") { id = (await legacyPayment(actor, input, { unallocated: true })).id; acct = null; }
        else { pdate = isoPlus(OPEN, -1 - Math.floor(r() * 45)); id = (await legacyPayment(actor, input, { date: pdate })).id; }
        t.balance -= settled; t.whUsed += wh;
        payments.push({ id, invoiceId: t.id, date: pdate, amount, wh, acctId: acct, reversed: false, refunded: 0, refundedWh: 0, preOpening: k === "payment_preopening" });
        if (wh > 0) ok("payment:pph");
      } else if (k === "payrev") {
        const cand = payments.filter((p) => !p.reversed && p.refunded === 0 && p.refundedWh === 0);
        if (!cand.length) return false;
        const p = pick(cand);
        await reversePayment(fx.finance, p.id, { reason: "Salah catat — dibalik", ...(p.preOpening ? { preOpeningKind: "RECORDING_ERROR" as const } : {}) });
        p.reversed = true;
        const inv = invoices.find((x) => x.id === p.invoiceId)!;
        inv.balance += p.amount + p.wh; inv.whUsed -= p.wh;
        if (p.preOpening) ok("payrev:pra-saldo-awal");
      } else if (k === "refund_partial") {
        const cand = payments.filter((p) => !p.reversed && p.amount - p.refunded > 1);
        if (!cand.length) return false;
        const p = pick(cand);
        const amount = Math.max(Math.floor((p.amount - p.refunded) * (0.2 + r() * 0.5)), 1);
        const rf = await refundPayment(fx.finance, p.id, { amount, withholdingAmount: 0, refundDate: today, method: "Transfer", cashAccountId: pick(acctIds), reason: "Refund sebagian peserta batal" });
        p.refunded += amount;
        invoices.find((x) => x.id === p.invoiceId)!.balance += amount;
        refunds.push({ id: rf.id, reversed: false });
      } else if (k === "refund_full_cancel") {
        // invoice dengan tepat satu pembayaran aktif tanpa refund: refund penuh (uang + PPh) sekaligus membatalkan invoice
        const cand = invoices.filter((inv) => {
          const act = payments.filter((p) => p.invoiceId === inv.id && !p.reversed);
          return act.length === 1 && act[0]!.refunded === 0 && act[0]!.refundedWh === 0 && act[0]!.amount > 0;
        });
        if (!cand.length) return false;
        const inv = pick(cand);
        const p = payments.find((x) => x.invoiceId === inv.id && !x.reversed)!;
        if (inv.balance + p.amount + p.wh === 0) return false;
        const rf = await refundPayment(fx.finance, p.id, {
          amount: p.amount, withholdingAmount: p.wh, refundDate: today, method: "Transfer", cashAccountId: pick(acctIds), reason: "Program dibatalkan — refund penuh",
          cancelInvoice: { reason: "Program dibatalkan pelanggan" },
        });
        p.refunded = p.amount; p.refundedWh = p.wh;
        inv.balance = 0; inv.whUsed = 0;
        refunds.push({ id: rf.id, reversed: true }); // invoice batal: refund-nya tidak dibalik
      } else if (k === "refund_reversal") {
        const cand = refunds.filter((x) => !x.reversed);
        if (!cand.length) return false;
        const rf = pick(cand);
        await reversePayment(fx.finance, rf.id, { reason: "Refund salah catat — dibalik" });
        rf.reversed = true;
        const row = await prisma.payment.findUniqueOrThrow({ where: { id: rf.id } });
        const p = payments.find((x) => x.id === row.refundsPaymentId)!;
        p.refunded += Number(row.amount);
        invoices.find((x) => x.id === p.invoiceId)!.balance -= -Number(row.amount);
      } else if (k === "invoice_cancel") {
        const cand = invoices.filter((inv) => !payments.some((p) => p.invoiceId === inv.id) && inv.balance > 0);
        if (!cand.length) return false;
        const inv = pick(cand);
        await cancelInvoice(fx.finance, inv.id, { reason: "Invoice salah buat — dibatalkan" });
        inv.balance = 0;
      } else if (k === "exp_staff") {
        const by = r() < 0.5 ? "staff" as const : "staff2" as const;
        const date = back(4);
        const e = await createEntry(fx[by], { entryDate: date, cashAccountId: pick(acctIds), counterAccountId: code(pick(["5-1100", "5-1200", "5-1400", "6-1300", "6-1500", "6-1600"])), amount: 5_000 * (1 + Math.floor(r() * 190)), description: `Pengeluaran staf ${ev.i}` });
        const fate = r();
        if (fate < 0.45) { await approveEntry(pick([fx.finance, fx.admin]), e.id); entries.push({ id: e.id, reversed: false }); ok("exp_staff:disetujui"); }
        else if (fate < 0.6) { await rejectEntry(fx.finance, e.id, { reason: "Bukti kurang jelas" }); ok("exp_staff:ditolak"); }
        else if (fate < 0.7) { await cancelPendingEntry(fx[by], e.id); ok("exp_staff:dibatalkan"); }
        else pending.push({ id: e.id, date, by }); // diputuskan belakangan (paling lambat saat tutup buku)
      } else if (k === "exp_fin") {
        const amount = 10_000 * (1 + Math.floor(r() * 300));
        const e = await createEntry(fx.finance, {
          entryDate: back(4), cashAccountId: pick(acctIds), counterAccountId: code(pick(["5-1100", "5-1300", "5-1500", "6-1100", "6-1200", "6-1400", "6-1800", "6-9000"])), amount,
          description: `Pengeluaran ${ev.i}`, ...(amount > 1_000_000 ? { proofFileId: await makeProof(fx.finance) } : {}),
        });
        entries.push({ id: e.id, reversed: false });
      } else if (k === "income" || k === "financing" || k === "investing") {
        const amount = 25_000 * (1 + Math.floor(r() * 160));
        const ch = k === "income" ? { c: pick(["4-2100", "4-2200"]), dir: "IN" as const }
          : k === "financing" ? pick([{ c: "3-1100", dir: "IN" as const }, { c: "3-1200", dir: "OUT" as const }, { c: "2-2100", dir: "IN" as const }, { c: "2-2100", dir: "OUT" as const }])
            : pick([{ c: "1-2100", dir: "OUT" as const }, { c: "1-2300", dir: "OUT" as const }, { c: "1-2200", dir: "IN" as const }]);
        const e = await createEntry(fx.finance, {
          entryDate: back(4), cashAccountId: pick(acctIds), counterAccountId: code(ch.c), direction: ch.dir, amount, description: `Mutasi ${k} ${ev.i}`,
          ...(ch.dir === "OUT" && amount > 1_000_000 ? { proofFileId: await makeProof(fx.finance) } : {}),
        });
        entries.push({ id: e.id, reversed: false });
      } else if (k === "vat_deposit") {
        const amount = 50_000 * (1 + Math.floor(r() * 10));
        const e = await createEntry(fx.finance, { entryDate: today, cashAccountId: fx.bankAcctId, counterAccountId: code("2-1210"), direction: "OUT", amount, description: `Setoran PPN ${ev.i}`, reference: `NTPN-${ev.i}` });
        entries.push({ id: e.id, reversed: false });
      } else if (k === "transfer") {
        const [from, to] = r() < 0.5 ? [fx.bankAcctId, fx.cashAcctId] : [fx.cashAcctId, fx.bankAcctId];
        const t = await createTransfer(fx.finance, { transferDate: back(3), fromAccountId: from, toAccountId: to, amount: 20_000 * (1 + Math.floor(r() * 60)) });
        transfers.push({ id: t.id, reversed: false });
      } else if (k === "entryrev") {
        const cand = entries.filter((e) => !e.reversed);
        if (!cand.length) return false;
        const e = pick(cand);
        await reverseEntry(fx.finance, e.id, { reason: "Salah kategori — dibalik" });
        e.reversed = true;
      } else if (k === "trrev") {
        const cand = transfers.filter((t) => !t.reversed);
        if (!cand.length) return false;
        const t = pick(cand);
        await reverseTransfer(fx.finance, t.id, { reason: "Transfer salah akun" });
        t.reversed = true;
      } else if (k === "journal") {
        const total = 1_000 * (1 + Math.floor(r() * 900));
        const split = (n: number) => { const cuts = Array.from({ length: n - 1 }, () => Math.floor(r() * (total - 1)) + 1).sort((a, b) => a - b); const parts: number[] = []; let prev = 0; for (const c of [...cuts, total]) { parts.push(c - prev); prev = c; } return parts.filter((p) => p > 0); };
        const lines = [...split(1 + Math.floor(r() * 3)).map((a) => ({ accountId: code(pick(JOURNAL_POOL)), debit: a, credit: 0 })), ...split(1 + Math.floor(r() * 3)).map((a) => ({ accountId: code(pick(JOURNAL_POOL)), debit: 0, credit: a }))];
        if (new Set(lines.map((l) => l.accountId)).size < 2) return false;
        const j = await createJournal(actorFin(), { journalDate: back(6), description: `Jurnal penyesuaian ${ev.i}`, lines });
        journals.push({ id: j.id, reversed: false });
      } else if (k === "jrev") {
        const cand = journals.filter((j) => !j.reversed);
        if (!cand.length) return false;
        const j = pick(cand);
        await reverseJournal(fx.finance, j.id, { reason: "Jurnal keliru — dibalik" });
        j.reversed = true;
      }
    });
  }
  // sisa pengajuan staf: sebagian tetap MENUNGGU (tidak dihitung di buku), sebagian diputuskan
  for (const p of pending) {
    if (r() < 0.5) { setDay(LAST_DAY); await approveEntry(fx.finance, p.id); ok("exp_staff:disetujui"); } else ok("exp_staff:tetap-menunggu");
  }
  vi.useRealTimers();
  return done;
}

// ───────────────────────── serialisasi kanonik ─────────────────────────
const UUID = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi;
function canon(value: unknown, alias: Map<string, string>): unknown {
  if (typeof value === "string") {
    return value.replace(UUID, (m) => {
      const a = alias.get(m.toLowerCase());
      if (!a) throw new Error(`UUID tanpa alias dalam keluaran laporan: ${m}`);
      return a;
    });
  }
  if (Array.isArray(value)) return value.map((v) => canon(v, alias));
  if (value && typeof value === "object") {
    const out: Record<string, unknown> = {};
    for (const k of Object.keys(value).sort()) out[k] = canon((value as Record<string, unknown>)[k], alias);
    return out;
  }
  return value;
}
const months = (): { y: number; m: number; from: string; to: string }[] => {
  const out = [];
  for (let i = monthIdx(2025, 1); i <= monthIdx(2026, 11); i++) {
    const y = Math.floor(i / 12), m = (i % 12) + 1;
    out.push({ y, m, from: `${y}-${String(m).padStart(2, "0")}-01`, to: monthEnd(y, m) });
  }
  return out;
};
/** Tabel laporan tanpa teks penyajian (judul, deskripsi, penafian, label periode, waktu dibuat): yang dijaga hanya angka & struktur baris. */
const reportNumbers = (t: Awaited<ReturnType<typeof runStatement>>) => ({ type: t.type, columns: t.columns.map((c) => [c.key, c.type]), rows: t.rows, totals: t.totals, summary: t.summary ?? null });

async function buildGolden(coverage: Record<string, number>): Promise<string> {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date(REPORT_NOW));
  try {
    const alias = new Map<string, string>();
    for (const a of await prisma.coaAccount.findMany()) alias.set(a.id, `coa:${a.code}`);
    for (const a of await prisma.cashAccount.findMany()) alias.set(a.id, `kas:${a.name}`);
    const actor = fx.finance;
    const ms = months();
    const years = [{ from: "2025-01-01", to: "2025-12-31" }, { from: "2026-01-01", to: LAST_DAY }];
    const ranges = [...ms.map((x) => ({ from: x.from, to: x.to })), ...years, { from: "2024-01-01", to: LAST_DAY }];

    const trial = [];
    const balance = [];
    for (const asOf of [isoPlus(OPEN, -1), ...ms.map((x) => x.to)]) {
      const tb = await getTrialBalance(actor, { to: asOf });
      trial.push({ asOf, rows: tb.rows.map((x) => [x.code, x.debit, x.credit]), totalDebit: tb.totalDebit, totalCredit: tb.totalCredit, balanced: tb.balanced });
      balance.push(await getBalanceSheet(actor, { to: asOf }));
    }
    const glIncome = [];
    const cashFlow = [];
    const incomeCash = [];
    for (const rg of ranges) {
      glIncome.push(await getGlIncomeStatement(actor, rg));
      cashFlow.push(await getCashFlow(actor, rg));
      incomeCash.push(await getIncomeStatement(actor, rg));
    }

    // Buku besar setiap akun yang pernah bermutasi; baris dalam satu hari diurutkan kanonik dan saldo dicatat per akhir hari (urutan dalam hari bukan angka keuangan).
    const touched = await getTrialBalance(actor, { to: LAST_DAY });
    const coaRows = await prisma.coaAccount.findMany({ orderBy: { code: "asc" } });
    const ledgers = [];
    for (const a of coaRows) {
      const g = await getGeneralLedger(actor, { accountId: a.id, from: "2024-01-01", to: LAST_DAY });
      if (g.rows.length === 0 && g.opening === 0 && !touched.rows.some((x) => x.code === a.code)) continue;
      const rows = g.rows.map((x) => [x.date, x.source, x.sourceLabel, x.description, x.debit, x.credit] as const)
        .sort((p, q) => p[0].localeCompare(q[0]) || p[1].localeCompare(q[1]) || p[2].localeCompare(q[2]) || p[3].localeCompare(q[3]) || p[4] - q[4] || p[5] - q[5]);
      const dayEnd: [string, number][] = [];
      for (const x of g.rows) { if (dayEnd.length && dayEnd[dayEnd.length - 1]![0] === x.date) dayEnd[dayEnd.length - 1]![1] = x.balance; else dayEnd.push([x.date, x.balance]); }
      ledgers.push({ code: a.code, name: a.name, opening: g.opening, totalDebit: g.totalDebit, totalCredit: g.totalCredit, closing: g.closing, rows, dayEnd });
    }

    // Tabel laporan (jalur layar = CSV = Excel = PDF), dengan pembanding.
    const tables = [];
    for (const [type, q] of [
      ["trial-balance", { to: LAST_DAY }], ["trial-balance", { to: "2025-12-31" }],
      ["balance-sheet", { to: LAST_DAY }], ["balance-sheet", { to: LAST_DAY, compare: "previous" }], ["balance-sheet", { to: "2026-06-30", compare: "year" }],
      ["income-statement", { from: "2026-01-01", to: LAST_DAY }], ["income-statement", { from: "2026-03-01", to: "2026-03-31", compare: "previous" }], ["income-statement", { from: "2026-01-01", to: "2026-06-30", compare: "year" }],
      ["cash-flow", { from: "2025-01-01", to: "2025-12-31" }], ["cash-flow", { from: "2026-02-01", to: "2026-02-28", compare: "previous" }], ["cash-flow", { from: "2026-01-01", to: LAST_DAY, compare: "year" }],
      ["general-ledger", { accountId: fx.coa["1-1200"], from: "2026-10-01", to: LAST_DAY }],
    ] as [string, Record<string, string>][]) {
      const t = await runStatement(actor, type, q);
      tables.push({ query: q, ...reportNumbers(t) });
    }

    const periods = (await prisma.accountingPeriod.findMany({ orderBy: [{ year: "asc" }, { month: "asc" }] }))
      .map((p) => ({ year: p.year, month: p.month, status: p.status, snapshotHash: p.snapshotHash, snapshot: p.snapshot }));

    const golden = canon({
      meta: { seed: SEED, events: EVENTS, open: OPEN, lastDay: LAST_DAY, closeThrough: CLOSE_THROUGH },
      coverage, trial, balance, glIncome, cashFlow, incomeCash, ledgers, tables, periods,
    }, alias);
    return `${JSON.stringify(golden, null, 1)}\n`;
  } finally {
    vi.useRealTimers();
  }
}

describe("test emas buku kas (identik byte per byte dengan baseline)", () => {
  it("fixture fuzz bersemi tetap → neraca saldo, buku besar, laba rugi, neraca, arus kas, laporan, dan foto periode tidak bergeser satu rupiah pun", async () => {
    await resetDb();
    fx = await seedFixtures({ finance: true, openingDate: OPEN });
    clockSeq = 0;
    const coverage = await simulate();

    // cakupan: fixture benar-benar memuat kejadian yang diminta (bukan sekadar ditolak diam-diam)
    const succeeded = Object.entries(coverage).filter(([k]) => !k.startsWith("ditolak:")).reduce((s, [, v]) => s + v, 0);
    expect(succeeded, "≥ 300 kejadian berhasil").toBeGreaterThanOrEqual(300);
    for (const k of ["invoice", "invoice:ppn", "invoice_dp", "payment", "payment:pph", "payment_unallocated", "payment_preopening", "payrev", "payrev:pra-saldo-awal",
      "refund_partial", "refund_full_cancel", "refund_reversal", "invoice_cancel", "exp_staff:disetujui", "exp_staff:ditolak", "exp_fin", "income", "financing", "investing",
      "vat_deposit", "transfer", "entryrev", "trrev", "journal", "jrev", "tutup-buku"]) {
      expect(coverage[k] ?? 0, `cakupan ${k}`).toBeGreaterThan(0);
    }

    const actual = await buildGolden(coverage);
    if (process.env.UPDATE_CASH_GOLDEN === "1") {
      mkdirSync(path.dirname(BASELINE), { recursive: true });
      writeFileSync(BASELINE, actual);
      return;
    }
    expect(existsSync(BASELINE), `baseline ${BASELINE} tidak ada — tidak dibuat otomatis`).toBe(true);
    const expected = readFileSync(BASELINE, "utf8");
    if (actual !== expected) {
      expect(JSON.parse(actual), "buku kas bergeser dari baseline").toEqual(JSON.parse(expected)); // rincian perbedaan
    }
    expect(actual === expected, "identik byte per byte").toBe(true);
  }, 600_000);
});
