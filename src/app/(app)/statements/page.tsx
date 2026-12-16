import type { Metadata } from "next";
import Link from "next/link";
import { z } from "zod";
import { requirePagePermission } from "@/server/auth/current";
import { CASH_BASIS_LABEL, COMPARE_MODES, STATEMENT_DISCLAIMER, getCashFlow, getCashTieOut, getFinanceWarnings, getIncomeStatement, runStatement, type CashTieOut } from "@/server/services/finance-statements";
import { ACCRUAL_DISCLAIMER } from "@/server/services/accrual-ledger";
import { getAccrualStartDate } from "@/server/services/accrual-settings";
import { getBalanceSheet, getGeneralLedger, getGlIncomeStatement, getTrialBalance } from "@/server/services/finance-ledger";
import { listCoaAccounts } from "@/server/services/finance-coa";
import { env } from "@/server/env";
import { Card, CardHeader, Notice, PageHeader } from "@/components/ui/card";
import { FilterBar, FilterField, filterInput } from "@/components/filter-bar";
import { ExportLinks } from "@/components/export-links";
import { buildQuery } from "@/lib/invoice-can";
import { formatRupiah } from "@/lib/finance/money";
import { formatDateLong, formatDateShort, todayIso } from "@/lib/format";
import { isoDate } from "@/lib/validation/common";
import { AppError } from "@/server/errors";
import { cn } from "@/lib/cn";
import type { GlLineItem } from "@/lib/accounting/ledger";
import type { Line } from "@/lib/accounting/statements";
import type { ReportTable } from "@/server/export";

export const metadata: Metadata = { title: "Laporan Keuangan" };
export const dynamic = "force-dynamic";

const CASH_TYPES = ["income-statement", "cash-flow", "balance-sheet", "trial-balance", "general-ledger"] as const;
/** Laporan khusus buku akrual (WP-04): hanya tampil pada basis akrual. */
const ACCRUAL_ONLY = ["profit-bridge", "deferred-revenue", "customer-advances", "payables", "prepaid-expenses"] as const;
const TYPES = [...CASH_TYPES, ...ACCRUAL_ONLY] as const;
type ReportType = (typeof TYPES)[number];
const LABEL: Record<ReportType, string> = {
  "income-statement": "Laba Rugi", "cash-flow": "Arus Kas", "balance-sheet": "Neraca", "trial-balance": "Neraca Saldo", "general-ledger": "Buku Besar",
  "profit-bridge": "Rekonsiliasi Laba Kas ↔ Akrual", "deferred-revenue": "Pendapatan Diterima di Muka", "customer-advances": "Uang Muka Pelanggan", "payables": "Utang Usaha & Umur Utang", "prepaid-expenses": "Beban Dibayar di Muka",
};
const schema = z.object({ type: z.enum(TYPES).default("income-statement"), from: isoDate.optional(), to: isoDate.optional(), accountId: z.string().uuid().optional(), compare: z.enum(COMPARE_MODES).default("none"), basis: z.enum(["cash", "accrual"]).optional() });
const R = (n: number) => formatRupiah(n, "PLAIN");

function Row({ label, value, strong, indent, rule }: { label: string; value?: number; strong?: boolean; indent?: boolean; rule?: boolean }) {
  return (
    <div className={cn("flex items-baseline justify-between gap-4 py-1.5 text-sm", indent && "pl-5", strong && "font-semibold", rule && "border-t border-ink/30")}>
      <dt className={cn(!strong && "text-ink-soft")}>{label}</dt>
      {value !== undefined && <dd className={cn("tabular", value < 0 && "text-brand-700")}>{R(value)}</dd>}
    </div>
  );
}
const Lines = ({ lines }: { lines: (Line | GlLineItem)[] }) => <>{lines.map((l) => <Row key={`${l.code}${l.name}`} indent label={`${l.code ? `${l.code} ` : ""}${l.name}`} value={l.amount} />)}</>;

const N = (n: number) => new Intl.NumberFormat("id-ID").format(n);
const pct = (v: unknown) => (typeof v === "number" ? `${v > 0 ? "+" : ""}${v.toFixed(1).replace(".", ",")}%` : "—");

/** Tabel pembanding: kolom periode ini, pembanding, selisih, persen — dari `runStatement` yang sama dengan ekspor. */
function CompareTable({ table }: { table: ReportTable }) {
  return (
    <div className="overflow-x-auto px-5 py-4">
      <p className="mb-2 text-xs text-muted">Jumlah dalam Rupiah. Periode ini: {table.periodLabel} · Pembanding: {table.compareLabel}</p>
      <table className="w-full min-w-[44rem] text-sm" data-testid="compare-table">
        <thead>
          <tr className="text-left text-xs uppercase tracking-wide text-muted">
            <th className="py-1 pr-3">Uraian</th><th className="py-1 pr-3 text-right">Periode ini</th><th className="py-1 pr-3 text-right">Pembanding</th><th className="py-1 pr-3 text-right">Selisih</th><th className="py-1 text-right">%</th>
          </tr>
        </thead>
        <tbody>
          {table.rows.map((r, i) => {
            const kind = r.kind as string;
            if (kind === "head") return <tr key={i}><td colSpan={5} className="pt-3 pb-1 font-semibold">{String(r.item)}</td></tr>;
            return (
              <tr key={i} className={cn("border-t border-line/50", kind === "total" && "border-ink/30 font-semibold", kind === "note" && "text-xs italic text-muted")}>
                <td className={cn("py-1.5 pr-3", kind === "line" && "pl-5 text-ink-soft")}>{String(r.item).trim()}</td>
                <td className="tabular whitespace-nowrap py-1.5 pr-3 text-right">{typeof r.amount === "number" ? N(r.amount) : ""}</td>
                <td className={cn("tabular whitespace-nowrap py-1.5 pr-3 text-right", typeof r.prev === "string" && "text-xs italic text-muted")}>{typeof r.prev === "number" ? N(r.prev) : typeof r.prev === "string" ? r.prev : ""}</td>
                <td className={cn("tabular whitespace-nowrap py-1.5 pr-3 text-right", typeof r.change === "number" && r.change < 0 && "text-brand-700")}>{typeof r.change === "number" ? N(r.change) : ""}</td>
                <td className="tabular whitespace-nowrap py-1.5 text-right text-muted">{typeof r.amount === "number" ? pct(r.pct) : ""}</td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}

/** Laporan basis akrual: tabel yang SAMA dengan ekspor CSV/Excel/PDF (`runStatement`), sehingga layar = berkas unduhan. */
function ReportTableView({ table }: { table: ReportTable }) {
  const statement = table.rows.some((r) => typeof r.kind === "string");
  const cellText = (v: string | number | null | undefined, type: string) =>
    v === null || v === undefined ? "" : typeof v === "number" ? N(v) : type === "date" && /^\d{4}-\d{2}-\d{2}$/.test(v) ? formatDateShort(v) : String(v);
  if (statement) {
    return (
      <div className="overflow-x-auto px-5 py-4">
        <table className="w-full max-w-3xl text-sm" data-testid="report-table">
          <tbody>
            {table.rows.map((r, i) => {
              const kind = r.kind as string;
              if (kind === "head") return <tr key={i}><td colSpan={2} className="pt-3 pb-1 font-semibold">{String(r.item)}</td></tr>;
              const bad = /TIDAK COCOK/.test(String(r.item));
              return (
                <tr key={i} className={cn("border-t border-line/50", kind === "total" && "border-ink/30 font-semibold", kind === "note" && "text-xs italic text-muted", bad && "text-brand-700")}>
                  <td className={cn("py-1.5 pr-3", kind === "line" && "pl-5 text-ink-soft")}>{String(r.item).trim()}</td>
                  <td className={cn("tabular whitespace-nowrap py-1.5 text-right", typeof r.amount === "number" && r.amount < 0 && "text-brand-700")}>{typeof r.amount === "number" ? N(r.amount) : ""}</td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
    );
  }
  const right = (t: string) => t === "money" || t === "number";
  return (
    <div className="overflow-x-auto px-5 py-4">
      {table.rows.length === 0 ? <p className="py-6 text-center text-sm text-muted">Tidak ada data pada tanggal ini.</p> : (
        <table className="w-full min-w-[56rem] text-sm" data-testid="report-table">
          <thead><tr className="text-left text-xs uppercase tracking-wide text-muted">{table.columns.map((c) => <th key={c.key} className={cn("py-1 pr-3", right(c.type) && "text-right")}>{c.label}</th>)}</tr></thead>
          <tbody>
            {table.rows.map((r, i) => <tr key={i} className="border-t border-line/60">{table.columns.map((c) => <td key={c.key} className={cn("py-1.5 pr-3", right(c.type) && "tabular whitespace-nowrap text-right")}>{cellText(r[c.key], c.type)}</td>)}</tr>)}
            {table.totals && <tr className="border-t-2 border-ink/30 font-semibold">{table.columns.map((c, ci) => <td key={c.key} className={cn("py-2 pr-3", right(c.type) && "tabular whitespace-nowrap text-right")}>{ci === 0 && table.totals![c.key] == null ? "TOTAL" : cellText(table.totals![c.key], c.type)}</td>)}</tr>}
          </tbody>
        </table>
      )}
      {table.balanced !== undefined && table.rows.length > 0 && (
        <p className={cn("mt-3 border-t border-line pt-3 text-sm", table.balanced ? "text-emerald-700" : "font-semibold text-brand-700")} role="status" data-testid="tb-balance-status">{table.balanced ? "Seimbang ✓" : "TIDAK SEIMBANG — hubungi Administrator"}</p>
      )}
      {table.summary && (
        <div className="mt-4 max-w-2xl border-t border-ink/30 pt-3 text-sm" data-testid="report-summary">
          <p className="mb-1 font-semibold">{table.summary.heading}</p>
          {table.summary.lines.map((l, i) => (
            <div key={i} className={cn("flex justify-between gap-4 py-1", l.emphasis && "font-semibold", /TIDAK COCOK/.test(l.label) && "text-brand-700")}>
              <span>{l.label}{l.count != null ? ` (${l.count} baris)` : ""}</span><span className="tabular">{N(l.amount)}</span>
            </div>
          ))}
          {table.summary.note && <p className="mt-2 text-xs text-muted">{table.summary.note}</p>}
        </div>
      )}
    </div>
  );
}

function TieOut({ t }: { t: CashTieOut }) {
  return (
    <p className={cn("border-t border-line px-5 py-3 text-sm", t.ok ? "text-emerald-700" : "font-semibold text-brand-700")} role="status" data-testid="cash-tie-out">
      {t.ok ? `Kas akhir menurut arus kas = kas pada neraca ✓ (${R(t.cashFlowEnding)})` : `KAS TIDAK COCOK — arus kas ${R(t.cashFlowEnding)} vs buku besar ${R(t.ledgerCash)} (selisih ${R(t.difference)}). Hubungi Administrator.`}
    </p>
  );
}

export default async function StatementsPage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const user = await requirePagePermission("finance:view");
  const sp = await searchParams;
  const f = schema.safeParse(Object.fromEntries(Object.entries(sp).map(([k, v]) => [k, Array.isArray(v) ? v[0] : v]).filter(([, v]) => v))).data ?? schema.parse({});
  const today = todayIso(env().APP_TIMEZONE);
  const to = f.to ?? today;
  const from = f.from ?? `${to.slice(0, 4)}-01-01`;
  const q = { from, to };
  // K-2: buku akrual (resmi) menjadi bawaan untuk tanggal ≥ tanggal mulai buku akrual; sebelum itu (atau bila belum diaktifkan) basis kas.
  const accrualStart = await getAccrualStartDate();
  const basis: "cash" | "accrual" = f.basis ?? (accrualStart && to >= accrualStart ? "accrual" : "cash");
  const accrual = basis === "accrual";
  const type: ReportType = !accrual && (ACCRUAL_ONLY as readonly string[]).includes(f.type) ? "income-statement" : f.type;
  const asOfOnly = type === "balance-sheet" || type === "trial-balance" || type === "deferred-revenue" || type === "customer-advances" || type === "payables" || type === "prepaid-expenses";
  let error: string | null = null;
  let cf = null, pl = null, bs = null, tb = null, gl = null, vatNote = 0, whNote = 0, cmp: ReportTable | null = null, tie: CashTieOut | null = null, acc: ReportTable | null = null;
  const comparable = type === "income-statement" || type === "balance-sheet" || type === "cash-flow";
  const accountId = type === "general-ledger" ? f.accountId : undefined;
  const accounts = type === "general-ledger" ? await listCoaAccounts(user) : [];
  const showBasis = accrualStart !== null; // pengalih hanya bermakna bila buku akrual diaktifkan
  const basisParam = showBasis ? basis : undefined; // ekspor & tautan membawa basis yang sedang dilihat
  try {
    if (accrual && type !== "cash-flow") {
      if (type !== "general-ledger" || accountId) acc = await runStatement(user, type, { ...q, accountId, compare: comparable ? f.compare : "none", basis: "accrual" });
    } else {
      if (type === "cash-flow" || type === "balance-sheet") tie = await getCashTieOut(user, q);
      if (comparable && f.compare !== "none") cmp = await runStatement(user, type, { ...q, compare: f.compare }); // sama dengan tabel ekspor
      else if (type === "cash-flow") cf = await getCashFlow(user, q);
      else if (type === "income-statement") { pl = await getGlIncomeStatement(user, q); const s1 = await getIncomeStatement(user, q); vatNote = s1.vatCollected; whNote = s1.withheldByCustomers; }
      else if (type === "balance-sheet") bs = await getBalanceSheet(user, { to });
      else if (type === "trial-balance") tb = await getTrialBalance(user, { to });
      else if (accountId) gl = await getGeneralLedger(user, { accountId, ...q });
    }
  } catch (e) { if (e instanceof AppError) error = e.message; else throw e; }
  const warnings = await getFinanceWarnings(user);
  const link = (o: { type: ReportType; basis?: "cash" | "accrual" }) =>
    `/statements${buildQuery({ type: o.type, ...q, accountId: f.accountId, compare: f.compare === "none" ? undefined : f.compare, basis: o.basis ?? basisParam })}`;
  const tab = (id: ReportType) => (
    <Link key={id} href={link({ type: id })} aria-current={type === id ? "page" : undefined}
      className={cn("rounded-md px-3 py-1.5 text-sm font-medium", type === id ? "bg-sidebar-active text-white" : "text-ink-soft hover:bg-hover")}>{LABEL[id]}</Link>
  );
  const tabs: ReportType[] = accrual ? [...CASH_TYPES, ...ACCRUAL_ONLY] : [...CASH_TYPES];
  const basisLink = (b: "cash" | "accrual", label: string) => (
    <Link href={link({ type: b === "cash" && (ACCRUAL_ONLY as readonly string[]).includes(type) ? "income-statement" : type, basis: b })} aria-current={basis === b ? "page" : undefined}
      className={cn("rounded-md px-3 py-1.5 text-sm font-medium", basis === b ? "bg-ink text-surface" : "text-ink-soft hover:bg-hover")}>{label}</Link>
  );
  const exportable = !error && (type !== "general-ledger" || f.accountId);
  return (
    <div>
      <PageHeader title="Laporan Keuangan"
        description={accrual && type !== "cash-flow"
          ? "Basis akrual (laporan resmi, SAK EMKM): pendapatan diakui saat program dilaksanakan, bukan saat uang diterima. Diturunkan dari data yang sama dengan buku kas."
          : "Basis kas dari buku besar: pendapatan diakui saat uang diterima, beban saat dibayar. Hanya entri yang sudah berlaku (disetujui) yang dihitung."}
        actions={exportable && <ExportLinks base={`/api/finance/statements/${type}`} params={{ ...q, accountId: f.accountId, compare: comparable && f.compare !== "none" ? f.compare : undefined, basis: type === "cash-flow" ? undefined : basisParam }} />} />
      {showBasis && (
        <nav aria-label="Basis laporan" className="mb-3 flex flex-wrap items-center gap-2" data-testid="basis-switch">
          <span className="text-xs font-medium uppercase tracking-wide text-muted">Basis</span>
          {basisLink("accrual", "Akrual (resmi)")}{basisLink("cash", "Kas (internal)")}
        </nav>
      )}
      {showBasis && (
        <div className="mb-3" data-testid="basis-banner">
          <Notice tone={accrual && type !== "cash-flow" ? "info" : "warn"}>
            {accrual && type !== "cash-flow" ? ACCRUAL_DISCLAIMER : type === "cash-flow" ? "Laporan arus kas selalu disusun dari buku kas (basis tidak berlaku)." : CASH_BASIS_LABEL}
          </Notice>
        </div>
      )}
      <nav aria-label="Jenis laporan" className="mb-4 flex flex-wrap gap-2 border-b border-line pb-3">{tabs.map(tab)}</nav>
      <FilterBar action="/statements" resetHref={`/statements${buildQuery({ type, basis: basisParam })}`}>
        <input type="hidden" name="type" value={type} />
        {basisParam && <input type="hidden" name="basis" value={basisParam} />}
        {!asOfOnly && <FilterField label="Dari tanggal"><input type="date" name="from" defaultValue={from} className={filterInput} /></FilterField>}
        <FilterField label={asOfOnly ? "Per tanggal" : "Sampai tanggal"}><input type="date" name="to" defaultValue={to} max={today} className={filterInput} /></FilterField>
        {comparable && (
          <FilterField label="Pembanding">
            <select name="compare" defaultValue={f.compare} className={filterInput}>
              <option value="none">Tanpa pembanding</option>
              <option value="previous">{type === "balance-sheet" ? "Akhir periode sebelumnya" : "Periode sebelumnya"}</option>
              <option value="year">Tahun lalu</option>
            </select>
          </FilterField>
        )}
        {type === "general-ledger" && (
          <FilterField label="Akun">
            <select name="accountId" defaultValue={f.accountId ?? ""} className={cn(filterInput, "min-w-64")}>
              <option value="">Pilih akun…</option>
              {accounts.map((a) => <option key={a.id} value={a.id}>{a.code} — {a.name}</option>)}
            </select>
          </FilterField>
        )}
      </FilterBar>
      {error && <Notice tone="danger">{error}</Notice>}
      {acc?.alert && <div className="mb-3" data-testid="accrual-review-alert"><Notice tone="danger">{acc.alert}</Notice></div>}
      {warnings.unreviewedReversals > 0 && <div className="mb-3"><Notice tone="warn">{warnings.unreviewedReversals} pembalikan atas pembayaran sebelum saldo awal akun belum diklasifikasikan — angka laporan masih menghitungnya sebagai uang keluar. <Link className="underline" href="/cash/reversals">Periksa</Link>.</Notice></div>}
      {warnings.unallocatedPayments > 0 && <div className="mb-3"><Notice tone="warn">{warnings.unallocatedPayments} pembayaran invoice belum dialokasikan ke akun kas/bank — dihitung sebagai pendapatan dan tampil di neraca sebagai <em>Penerimaan Invoice Belum Dialokasikan</em> (1-1450), bukan saldo kas. <Link className="underline" href="/cash/payment-checks?category=NO_ACCOUNT&open=1">Periksa</Link>.</Notice></div>}
      {warnings.pendingExpenses > 0 && <div className="mb-3"><Notice tone="info">{warnings.pendingExpenses} pengeluaran masih menunggu persetujuan dan belum dihitung.</Notice></div>}

      {acc && (
        <Card>
          <CardHeader title={acc.title} description={acc.compareLabel ? `${acc.periodLabel} — dibandingkan dengan ${acc.compareLabel}` : `${acc.periodLabel} · ${acc.description}`} />
          {acc.compareLabel ? <CompareTable table={acc} /> : <ReportTableView table={acc} />}
        </Card>
      )}

      {cmp && (
        <Card>
          <CardHeader title={cmp.title} description={`${cmp.periodLabel} — dibandingkan dengan ${cmp.compareLabel}`} />
          <CompareTable table={cmp} />
          {tie && <TieOut t={tie} />}
        </Card>
      )}

      {pl && (
        <Card>
          <CardHeader title="Laporan Laba Rugi (Basis Kas)" description={`${formatDateLong(pl.from)} – ${formatDateLong(pl.to)}`} />
          <dl className="max-w-3xl px-5 py-4">
            <Row strong label="Pendapatan usaha" />
            <Lines lines={pl.revenue} />
            <Row label="Jumlah pendapatan usaha" value={pl.totalRevenue} rule />
            <Row strong label="Beban langsung program" />
            <Lines lines={pl.directCosts} />
            <Row label="Jumlah beban langsung program" value={pl.totalDirectCosts} rule />
            <Row strong label="Laba kotor program" value={pl.grossProfit} rule />
            <Row strong label="Beban operasional" />
            <Lines lines={pl.operatingCosts} />
            <Row label="Jumlah beban operasional" value={pl.totalOperatingCosts} rule />
            <Row strong label="Laba (rugi) usaha" value={pl.operatingProfit} rule />
            <Row strong label="Pendapatan lain-lain" />
            <Lines lines={pl.otherIncome} />
            <Row strong label="Laba (rugi) bersih sebelum pajak penghasilan" value={pl.profitBeforeTax} rule />
            {pl.incomeTax.length > 0 && <><Row strong label="Beban pajak penghasilan" /><Lines lines={pl.incomeTax} /><Row strong label="Laba (rugi) bersih setelah pajak penghasilan" value={pl.netProfit} rule /></>}
          </dl>
          {(vatNote !== 0 || whNote !== 0) && (
            <p className="border-t border-line px-5 py-3 text-xs text-muted">
              {vatNote !== 0 && <>PPN yang diterima pada periode ini ({R(vatNote)}) dikeluarkan dari pendapatan dan dicatat sebagai utang PPN (2-1210). </>}
              {whNote !== 0 && <>PPh yang dipotong pelanggan ({R(whNote)}) termasuk pendapatan dan dicatat sebagai kredit pajak (1-1400), bukan uang masuk.</>}
            </p>
          )}
        </Card>
      )}

      {bs && (
        <Card>
          <CardHeader title="Laporan Posisi Keuangan / Neraca (Basis Kas)" description={`Per ${formatDateLong(bs.asOf)}`} />
          <div className="grid gap-x-10 px-5 py-4 lg:grid-cols-2">
            <dl>
              <Row strong label="ASET" />
              <Row label="Aset lancar" strong />
              <Lines lines={bs.currentAssets} />
              {bs.fixedAssets.length > 0 && <><Row label="Aset tetap" strong /><Lines lines={bs.fixedAssets} /></>}
              {bs.otherAssets.length > 0 && <><Row label="Aset lainnya" strong /><Lines lines={bs.otherAssets} /></>}
              <Row strong label="Jumlah aset" value={bs.totalAssets} rule />
            </dl>
            <dl>
              <Row strong label="LIABILITAS" />
              {bs.shortTermLiabilities.length > 0 && <><Row label="Liabilitas jangka pendek" strong /><Lines lines={bs.shortTermLiabilities} /></>}
              {bs.longTermLiabilities.length > 0 && <><Row label="Liabilitas jangka panjang" strong /><Lines lines={bs.longTermLiabilities} /></>}
              {bs.otherLiabilities.length > 0 && <Lines lines={bs.otherLiabilities} />}
              <Row strong label="Jumlah liabilitas" value={bs.totalLiabilities} rule />
              <Row strong label="EKUITAS" />
              <Lines lines={bs.equity} />
              <Row indent label="Saldo laba tahun-tahun sebelumnya (hasil usaha)" value={bs.retainedEarningsPrior} />
              <Row indent label="Laba (rugi) tahun berjalan" value={bs.currentYearProfit} />
              <Row strong label="Jumlah ekuitas" value={bs.totalEquity} rule />
              <Row strong label="Jumlah liabilitas dan ekuitas" value={bs.totalLiabilities + bs.totalEquity} rule />
            </dl>
          </div>
          <p className={cn("border-t border-line px-5 py-3 text-sm", bs.balanced ? "text-emerald-700" : "font-semibold text-brand-700")} role="status">
            {bs.balanced ? "Neraca seimbang ✓ (aset = liabilitas + ekuitas)" : `NERACA TIDAK SEIMBANG — selisih ${R(bs.difference)}. Hubungi Administrator.`}
          </p>
          {tie && <TieOut t={tie} />}
        </Card>
      )}

      {tb && (
        <Card>
          <CardHeader title="Neraca Saldo" description={`Per ${formatDateLong(tb.asOf)} — total debit harus sama dengan total kredit`} />
          <div className="overflow-x-auto px-5 py-4">
            <table className="w-full min-w-[40rem] text-sm">
              <thead><tr className="text-left text-xs uppercase tracking-wide text-muted"><th className="py-1 pr-3">Kode</th><th className="py-1 pr-3">Akun</th><th className="py-1 pr-3 text-right">Debit</th><th className="py-1 text-right">Kredit</th></tr></thead>
              <tbody>
                {tb.rows.map((r) => (
                  <tr key={r.accountId} className="border-t border-line/60"><td className="py-1.5 pr-3 font-mono text-xs">{r.code}</td><td className="py-1.5 pr-3">{r.name}</td><td className="tabular py-1.5 pr-3 text-right">{r.debit ? R(r.debit) : ""}</td><td className="tabular py-1.5 text-right">{r.credit ? R(r.credit) : ""}</td></tr>
                ))}
                <tr className="border-t-2 border-ink/30 font-semibold"><td /><td className="py-2">Total</td><td className="tabular py-2 pr-3 text-right">{R(tb.totalDebit)}</td><td className="tabular py-2 text-right">{R(tb.totalCredit)}</td></tr>
              </tbody>
            </table>
          </div>
          <p className={cn("border-t border-line px-5 py-3 text-sm", tb.balanced ? "text-emerald-700" : "font-semibold text-brand-700")} role="status">{tb.balanced ? "Seimbang ✓" : "TIDAK SEIMBANG — hubungi Administrator"}</p>
        </Card>
      )}

      {type === "general-ledger" && !f.accountId && !error && <Notice tone="info">Pilih akun untuk melihat buku besarnya.</Notice>}
      {gl && (
        <Card>
          <CardHeader title={`Buku Besar — ${gl.account.code} ${gl.account.name}`} description={`${formatDateLong(gl.from)} – ${formatDateLong(gl.to)} · saldo menurut sisi normal akun`} />
          <div className="overflow-x-auto px-5 py-4">
            <table className="w-full min-w-[48rem] text-sm">
              <thead><tr className="text-left text-xs uppercase tracking-wide text-muted"><th className="py-1 pr-3">Tanggal</th><th className="py-1 pr-3">Sumber</th><th className="py-1 pr-3">Uraian</th><th className="py-1 pr-3 text-right">Debit</th><th className="py-1 pr-3 text-right">Kredit</th><th className="py-1 text-right">Saldo</th></tr></thead>
              <tbody>
                <tr className="bg-canvas/60"><td className="py-1.5 pr-3">{formatDateShort(gl.from)}</td><td colSpan={4} className="italic text-muted">Saldo awal periode</td><td className="tabular py-1.5 text-right font-medium">{R(gl.opening)}</td></tr>
                {gl.rows.map((r, i) => (
                  <tr key={i} className="border-t border-line/60"><td className="py-1.5 pr-3">{formatDateShort(r.date)}</td><td className="py-1.5 pr-3">{r.sourceLabel}</td><td className="py-1.5 pr-3 max-w-md">{r.description}</td><td className="tabular py-1.5 pr-3 text-right">{r.debit ? R(r.debit) : ""}</td><td className="tabular py-1.5 pr-3 text-right">{r.credit ? R(r.credit) : ""}</td><td className="tabular py-1.5 text-right font-medium">{R(r.balance)}</td></tr>
                ))}
                <tr className="border-t-2 border-ink/30 font-semibold"><td /><td /><td className="py-2">Total & saldo akhir</td><td className="tabular py-2 pr-3 text-right">{R(gl.totalDebit)}</td><td className="tabular py-2 pr-3 text-right">{R(gl.totalCredit)}</td><td className="tabular py-2 text-right">{R(gl.closing)}</td></tr>
              </tbody>
            </table>
          </div>
        </Card>
      )}

      {cf && (
        <Card>
          <CardHeader title="Laporan Arus Kas (Basis Kas)" description={`${formatDateLong(cf.from)} – ${formatDateLong(cf.to)}`} />
          <dl className="max-w-3xl px-5 py-4">
            <Row strong label="Arus kas dari aktivitas operasi" />
            <Row indent label="Penerimaan dari invoice (neto pembalikan)" value={cf.operating.invoiceReceipts} />
            <Lines lines={cf.operating.otherIncome} />
            <Lines lines={cf.operating.expenses} />
            <Row strong label="Kas neto dari aktivitas operasi" value={cf.operating.net} rule />
            <Row strong label="Arus kas dari aktivitas investasi" />
            <Lines lines={cf.investing.lines} />
            <Row strong label="Kas neto dari aktivitas investasi" value={cf.investing.net} rule />
            <Row strong label="Arus kas dari aktivitas pendanaan" />
            <Lines lines={cf.financing.lines} />
            <Row strong label="Kas neto dari aktivitas pendanaan" value={cf.financing.net} rule />
            <Row strong label="Kenaikan (penurunan) kas neto" value={cf.netChange} rule />
            <Row label="Saldo kas & bank awal periode" value={cf.beginning} />
            {cf.newOpening !== 0 && <Row label="Saldo awal akun yang mulai dicatat dalam periode" value={cf.newOpening} />}
            <Row strong label="Saldo kas & bank akhir periode" value={cf.ending} rule />
          </dl>
          <div className="border-t border-line px-5 py-4">
            <h3 className="mb-2 text-sm font-semibold">Rincian per akun</h3>
            <div className="overflow-x-auto">
              <table className="w-full min-w-[40rem] text-sm">
                <thead><tr className="text-left text-xs uppercase tracking-wide text-muted"><th className="py-1 pr-3">Akun</th><th className="py-1 pr-3 text-right">Awal</th><th className="py-1 pr-3 text-right">Penerimaan invoice</th><th className="py-1 pr-3 text-right">Entri masuk</th><th className="py-1 pr-3 text-right">Entri keluar</th><th className="py-1 pr-3 text-right">Transfer neto</th><th className="py-1 text-right">Akhir</th></tr></thead>
                <tbody>
                  {cf.accounts.map((a) => (
                    <tr key={a.id} className="border-t border-line/60">
                      <td className="py-1.5 pr-3 font-medium">{a.name}</td><td className="tabular py-1.5 pr-3 text-right">{R(a.beginning + a.newOpening)}</td>
                      <td className="tabular py-1.5 pr-3 text-right">{R(a.invoiceReceipts)}</td><td className="tabular py-1.5 pr-3 text-right">{R(a.otherIn)}</td>
                      <td className="tabular py-1.5 pr-3 text-right">{R(-a.otherOut)}</td><td className="tabular py-1.5 pr-3 text-right">{R(a.transferIn - a.transferOut)}</td>
                      <td className="tabular py-1.5 text-right font-semibold">{R(a.ending)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            {cf.accounts.some((a) => a.correction > 0) && (
              <p className="mt-2 text-xs text-muted" data-testid="cf-correction-note">
                Termasuk koreksi kategori senilai {R(cf.accounts.reduce((sum, a) => sum + a.correction, 0))} (pembalik + pengganti): tidak ada uang yang bergerak, sehingga tidak dihitung pada kolom entri masuk/keluar; pergeseran kategorinya tampak pada laporan di atas.
              </p>
            )}
          </div>
          {tie && <TieOut t={tie} />}
          {cf.notInBalances !== 0 && <p className="border-t border-line px-5 py-3 text-xs text-muted">Catatan: {R(cf.notInBalances)} penerimaan invoice dalam periode tidak masuk saldo akun mana pun (belum dialokasikan atau mendahului tanggal saldo awal akun).</p>}
        </Card>
      )}
      <p className="mt-4 max-w-3xl text-xs text-muted" data-testid="statement-disclaimer">{acc ? acc.disclaimer : showBasis && type !== "cash-flow" ? `${CASH_BASIS_LABEL} ${STATEMENT_DISCLAIMER}` : STATEMENT_DISCLAIMER}</p>
    </div>
  );
}
