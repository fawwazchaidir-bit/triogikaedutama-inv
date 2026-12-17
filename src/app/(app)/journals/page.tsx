import type { Metadata } from "next";
import { z } from "zod";
import { requirePagePermission } from "@/server/auth/current";
import { getJournalBook, type JournalBookPage } from "@/server/services/finance-ledger";
import { getAccrualStartDate } from "@/server/services/accrual-settings";
import { AppError } from "@/server/errors";
import Link from "next/link";
import { bookkeepingStart, listManualJournals } from "@/server/services/journals";
import { getBooksLock } from "@/server/services/books-lock";
import { RESERVED_JOURNAL_CODES } from "@/lib/accounting/ledger";
import { BooksLockPanel } from "@/components/books-lock-panel";
import { listCoaAccounts } from "@/server/services/finance-coa";
import { listCashAccounts } from "@/server/services/cash-accounts";
import { Card, EmptyState, Notice, PageHeader } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { FilterBar, FilterField, filterInput } from "@/components/filter-bar";
import { Pagination } from "@/components/ui/pagination";
import { JournalCreate, JournalReverseButton } from "@/components/journal-forms";
import { can } from "@/lib/permissions";
import { buildQuery } from "@/lib/invoice-can";
import { formatRupiah } from "@/lib/finance/money";
import { formatDateShort, todayIso } from "@/lib/format";
import { isoDate } from "@/lib/validation/common";
import { cn } from "@/lib/cn";
import { env } from "@/server/env";

export const metadata: Metadata = { title: "Jurnal" };
export const dynamic = "force-dynamic";

const schema = z.object({
  from: isoDate.optional(), to: isoDate.optional(), page: z.coerce.number().int().min(1).optional(),
  source: z.enum(["OPENING_CASH", "INVOICE_PAYMENT", "CASH_ENTRY", "TRANSFER", "MANUAL", "ACCRUAL_OPENING", "INVOICE_ISSUE", "REVENUE_RECOGNITION", "CREDIT_NOTE", "INVOICE_CANCEL", "ACCRUAL_JOURNAL", "BILL", "PREPAID_AMORTIZATION"]).optional(),
  basis: z.enum(["cash", "accrual"]).optional(),
});
const CASH_SOURCE_LABEL = { OPENING_CASH: "Saldo awal kas", INVOICE_PAYMENT: "Pembayaran invoice", CASH_ENTRY: "Entri kas", TRANSFER: "Transfer", MANUAL: "Jurnal manual" } as const;
/** Sumber jurnal tambahan buku akrual (WP-04). */
const ACCRUAL_SOURCE_LABEL = { ACCRUAL_OPENING: "Saldo awal akrual", INVOICE_ISSUE: "Invoice terbit", REVENUE_RECOGNITION: "Pengakuan pendapatan", CREDIT_NOTE: "Nota kredit", INVOICE_CANCEL: "Pembatalan invoice", ACCRUAL_JOURNAL: "Jurnal penyesuaian akrual", BILL: "Tagihan pemasok", PREPAID_AMORTIZATION: "Amortisasi beban dibayar di muka" } as const;
const SOURCE_LABEL: Record<string, string> = { ...CASH_SOURCE_LABEL, ...ACCRUAL_SOURCE_LABEL };

export default async function JournalsPage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const user = await requirePagePermission("finance:view");
  const sp = await searchParams;
  const f = schema.safeParse(Object.fromEntries(Object.entries(sp).map(([k, v]) => [k, Array.isArray(v) ? v[0] : v]).filter(([, v]) => v))).data ?? {};
  const canRecord = can(user.role, "journal:record");
  const canVoid = can(user.role, "expense:void");
  const accrualStart = await getAccrualStartDate();
  // Keputusan #92 (C-11, K-2): sama dengan Laporan Keuangan — buku akrual (resmi) menjadi bawaan untuk rentang ≥ tanggal mulai buku akrual.
  const today = todayIso(env().APP_TIMEZONE);
  const basis: "cash" | "accrual" = f.basis ?? (accrualStart && (f.to ?? today) >= accrualStart ? "accrual" : "cash");
  const accrual = basis === "accrual" && accrualStart !== null;
  // Basis hanya dibawa bila PENGGUNA memilihnya (tautan pengalih); bawaan dihitung ulang dari rentang tiap kali (rentang < S → buku kas).
  const basisParam = accrualStart && f.basis ? basis : undefined;
  const source = !accrual && f.source && !(f.source in CASH_SOURCE_LABEL) ? undefined : f.source;
  const empty: JournalBookPage = { items: [], total: 0, page: 1, pageSize: 25, pageCount: 1 };
  const [loaded, manual, coa, cash, start, lock] = await Promise.all([
    getJournalBook(user, { ...f, source, basis: accrual ? "accrual" : undefined, from: f.from ?? "2000-01-01", pageSize: 25 })
      .then((b) => ({ book: b, error: null as string | null }), (e: unknown) => { if (e instanceof AppError) return { book: empty, error: e.message }; throw e; }),
    listManualJournals(user, { pageSize: 100 }),
    listCoaAccounts(user), listCashAccounts(user), bookkeepingStart(), getBooksLock(),
  ]);
  const { book, error: bookError } = loaded;
  const sourceLabels: Record<string, string> = accrual ? SOURCE_LABEL : CASH_SOURCE_LABEL;
  const flags = new Map(manual.items.map((j) => [j.id, j]));
  const cashCoa = new Set(cash.map((c) => c.coaAccountId));
  const pickable = coa.filter((a) => !cashCoa.has(a.id) && !RESERVED_JOURNAL_CODES.includes(a.code));
  const href = (p: number) => `/journals${buildQuery({ ...f, source, basis: basisParam, page: p })}`;
  const basisLink = (b: "cash" | "accrual", label: string) => (
    <Link href={`/journals${buildQuery({ from: f.from, to: f.to, basis: b })}`} aria-current={accrual === (b === "accrual") ? "page" : undefined}
      className={cn("rounded-md px-3 py-1.5 text-sm font-medium", accrual === (b === "accrual") ? "bg-ink text-surface" : "text-ink-soft hover:bg-hover")}>{label}</Link>
  );
  return (
    <div>
      <PageHeader title="Jurnal" description="Buku jurnal seluruh transaksi. Jurnal dari pembayaran, entri kas, dan transfer dibuat OTOMATIS dari modul kas (tidak dapat berselisih); jurnal manual untuk penyesuaian & saldo awal akun non-kas."
        actions={canRecord ? <JournalCreate accounts={pickable} startDate={start} /> : undefined} />
      {!start && <div className="mb-4"><Notice tone="warn">Belum ada akun kas/bank, sehingga tanggal mulai pembukuan belum ada. Tambahkan akun beserta saldo awal di Pengaturan → Keuangan.</Notice></div>}
      <div className="mb-4"><Notice tone="info">Saldo awal akun kas/bank dijurnal otomatis terhadap <strong>3-2100 Saldo Laba</strong>. Saldo awal aset tetap, utang, dan modal diinput lewat <strong>jurnal saldo awal</strong> (seimbang) bertanggal tepat pada tanggal mulai pembukuan{start ? ` (${formatDateShort(start)})` : ""}. Pajak (PPN, PPh) belum diotomasi.</Notice></div>
      <div className="mb-4"><BooksLockPanel lockedThrough={lock} /></div>
      {accrualStart && (
        <nav aria-label="Basis buku jurnal" className="mb-3 flex flex-wrap items-center gap-2" data-testid="basis-switch">
          <span className="text-xs font-medium uppercase tracking-wide text-muted">Buku</span>
          {basisLink("accrual", "Akrual (resmi)")}{basisLink("cash", "Kas (internal)")}
        </nav>
      )}
      {accrual && accrualStart && (!f.from || f.from < accrualStart) && (
        <div className="mb-4" data-testid="pre-start-notice"><Notice tone="warn">Buku akrual dimulai {formatDateShort(accrualStart)}. Jurnal bertanggal sebelumnya (jurnal manual, jurnal saldo awal, transaksi kas) ada di buku <Link className="underline" href={`/journals${buildQuery({ from: f.from, to: f.to, basis: "cash" })}`}>Kas (internal)</Link>{canRecord ? " — jurnal manual yang dicatat dengan tanggal sebelum itu juga hanya tampil di sana" : ""}.</Notice></div>
      )}
      {accrual && <div className="mb-4"><Notice tone="info">Jurnal buku akrual diturunkan otomatis (saldo awal akrual, invoice terbit, pengakuan pendapatan, pembayaran, dan seluruh jurnal kas lain). Tidak dapat diubah langsung — perubahan dilakukan pada sumbernya.{canRecord ? <> Jurnal penyesuaian akrual (beban/pendapatan masih harus dibayar/diterima) dicatat di <Link className="underline" href="/accruals">Jurnal Penyesuaian Akrual</Link>.</> : null} Tagihan pemasok (utang usaha) dicatat di <Link className="underline" href="/bills">Tagihan Pemasok</Link>.</Notice></div>}
      {bookError && <div className="mb-4"><Notice tone="danger">{bookError}</Notice></div>}
      <FilterBar action="/journals" resetHref={basisParam ? `/journals?basis=${basisParam}` : "/journals"}>
        {basisParam && <input type="hidden" name="basis" value={basisParam} />}
        <FilterField label="Dari tanggal"><input type="date" name="from" defaultValue={f.from} className={filterInput} /></FilterField>
        <FilterField label="Sampai tanggal"><input type="date" name="to" defaultValue={f.to} className={filterInput} /></FilterField>
        <FilterField label="Sumber"><select name="source" defaultValue={source ?? ""} className={filterInput}><option value="">Semua</option>{Object.entries(sourceLabels).map(([k, v]) => <option key={k} value={k}>{v}</option>)}</select></FilterField>
      </FilterBar>
      <Card>
        {book.items.length === 0 ? <EmptyState title="Belum ada jurnal" description="Jurnal muncul otomatis setelah ada saldo awal, pembayaran, entri kas, atau jurnal manual." /> : (
          <>
            <ul className="divide-y divide-line">
              {book.items.map((j) => {
                const m = j.source === "MANUAL" ? flags.get(j.sourceId) : undefined;
                return (
                  <li key={j.key} className="px-5 py-4" data-testid="journal-item">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <p className="text-sm"><span className="font-mono font-semibold">{j.number}</span> · {formatDateShort(j.date)} · <span className="font-medium">{j.description}</span></p>
                      <div className="flex items-center gap-2">
                        <Badge tone={j.source === "MANUAL" ? "blue" : "gray"}>{SOURCE_LABEL[j.source] ?? j.source}</Badge>
                        {m?.kind === "OPENING" && <Badge tone="amber">Saldo awal</Badge>}
                        {m?.entryType === "REVERSAL" && <Badge tone="red">Pembalikan</Badge>}
                        {m?.reversedByJournalId && <Badge>Sudah dibalik</Badge>}
                        {m && m.entryType === "ENTRY" && !m.reversedByJournalId && canVoid && <JournalReverseButton id={m.id} label={`${m.number} ${m.description}`} />}
                      </div>
                    </div>
                    <table className="mt-2 w-full max-w-3xl text-sm">
                      <tbody>
                        {j.lines.map((l, i) => (
                          <tr key={i}>
                            <td className={cn("py-0.5 pr-3", l.credit > 0 && "pl-8")}><span className="font-mono text-xs text-muted">{l.code}</span> {l.name}</td>
                            <td className="tabular w-36 py-0.5 text-right">{l.debit > 0 ? formatRupiah(l.debit, "PLAIN") : ""}</td>
                            <td className="tabular w-36 py-0.5 text-right">{l.credit > 0 ? formatRupiah(l.credit, "PLAIN") : ""}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </li>
                );
              })}
            </ul>
            <Pagination page={book.page} pageCount={book.pageCount} total={book.total} hrefFor={href} />
          </>
        )}
      </Card>
    </div>
  );
}
