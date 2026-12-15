import type { Metadata } from "next";
import Link from "next/link";
import { z } from "zod";
import { requirePagePermission } from "@/server/auth/current";
import { getAccrualStartDate } from "@/server/services/accrual-settings";
import { listAccrualJournals, listAccrualTemplates, listPendingAccrualTemplates } from "@/server/services/accrual-journals";
import { listCoaAccounts } from "@/server/services/finance-coa";
import { listCashAccounts } from "@/server/services/cash-accounts";
import { getBooksLock } from "@/server/services/books-lock";
import { Card, EmptyState, Notice, PageHeader } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Pagination } from "@/components/ui/pagination";
import { FilterBar, FilterField, filterInput } from "@/components/filter-bar";
import { AccrualJournalCreate, AccrualJournalReverseButton, AccrualTemplateButton } from "@/components/accrual-journal-forms";
import { ACCRUAL_JOURNAL_KIND_LABEL, autoReverseDate } from "@/lib/accounting/accrual/adjustments";
import { buildQuery } from "@/lib/invoice-can";
import { can } from "@/lib/permissions";
import { formatRupiah } from "@/lib/finance/money";
import { formatDateShort, todayIso } from "@/lib/format";
import { isoDate } from "@/lib/validation/common";
import { cn } from "@/lib/cn";

export const metadata: Metadata = { title: "Jurnal Penyesuaian Akrual" };
export const dynamic = "force-dynamic";

const schema = z.object({
  from: isoDate.optional(), to: isoDate.optional(), page: z.coerce.number().int().min(1).optional(),
  kind: z.enum(["ACCRUED_EXPENSE", "ACCRUED_REVENUE", "OPENING", "OTHER"]).optional(),
  month: z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/).optional(),
});

/** Jurnal penyesuaian akrual (WP-06) — Finance Manager/Administrator (`journal:record`). Hanya memengaruhi buku akrual. */
export default async function AccrualsPage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const user = await requirePagePermission("journal:record");
  const sp = await searchParams;
  const f = schema.safeParse(Object.fromEntries(Object.entries(sp).map(([k, v]) => [k, Array.isArray(v) ? v[0] : v]).filter(([, v]) => v))).data ?? {};
  const S = await getAccrualStartDate();
  if (!S) {
    return (
      <div>
        <PageHeader title="Jurnal Penyesuaian Akrual" />
        <Notice tone="warn">Buku akrual belum diaktifkan (tanggal mulai buku akrual belum diisi). Jurnal penyesuaian akrual belum dapat dicatat.</Notice>
      </div>
    );
  }
  const today = todayIso();
  const month = f.month ?? (today < S ? S : today).slice(0, 7);
  const [page, templates, pending, coa, cash, lock] = await Promise.all([
    listAccrualJournals(user, { from: f.from, to: f.to, kind: f.kind, page: f.page, pageSize: 25 }),
    listAccrualTemplates(user), listPendingAccrualTemplates(user, month), listCoaAccounts(user), listCashAccounts(user), getBooksLock(),
  ]);
  const cashCoa = new Set(cash.map((c) => c.coaAccountId));
  const accounts = coa.filter((a) => !cashCoa.has(a.id));
  const canVoid = can(user.role, "expense:void");
  const href = (p: number) => `/accruals${buildQuery({ ...f, page: p })}`;
  const form = { accounts, startDate: S, templates };
  return (
    <div>
      <PageHeader title="Jurnal Penyesuaian Akrual"
        description="Beban masih harus dibayar (gaji, honor, sewa, utilitas) dan pendapatan masih harus diterima. Hanya memengaruhi buku akrual — buku kas tidak berubah. Pembalik otomatis dibukukan tanggal 1 bulan berikutnya."
        actions={<AccrualJournalCreate {...form} />} />
      <div className="mb-4 space-y-2">
        <Notice tone="info">Tanggal mulai buku akrual: <strong>{formatDateShort(S)}</strong>{lock ? <> · buku ditutup sampai <strong>{formatDateShort(lock)}</strong></> : null}. Jurnal di sini tampil juga di <Link className="underline" href="/journals?basis=accrual&source=ACCRUAL_JOURNAL">Buku Jurnal basis akrual</Link>. Pembukaan buku akrual: <Link className="underline" href="/accruals/opening">Saldo Awal Akrual</Link>.</Notice>
      </div>

      <Card className="mb-6">
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-line px-5 py-3">
          <div>
            <h2 className="font-semibold">Templat berulang</h2>
            <p className="text-xs text-muted">Templat aktif yang belum dicatat pada bulan terpilih ditandai — daftar yang sama dipakai daftar periksa tutup buku.</p>
          </div>
          <div className="flex items-center gap-2">
            <form action="/accruals" className="flex items-center gap-2">
              <input type="month" name="month" defaultValue={month} aria-label="Bulan" className={filterInput} />
              <button type="submit" className="h-9 rounded-md border border-line px-3 text-sm">Tampilkan</button>
            </form>
            <AccrualTemplateButton accounts={accounts} />
          </div>
        </div>
        {templates.length === 0 ? <EmptyState title="Belum ada templat" description="Buat templat untuk beban rutin (gaji, honor instruktur/asesor, sewa, utilitas)." /> : (
          <ul className="divide-y divide-line" data-testid="accrual-templates">
            {templates.map((t) => {
              const isPending = pending.some((p) => p.id === t.id);
              return (
                <li key={t.id} className="flex flex-wrap items-center justify-between gap-2 px-5 py-3 text-sm" data-testid="accrual-template">
                  <div>
                    <p className="font-medium">{t.name} {!t.active && <Badge>Nonaktif</Badge>}</p>
                    <p className="text-xs text-muted">{ACCRUAL_JOURNAL_KIND_LABEL[t.kind]} · <span className="font-mono">{t.accountCode}</span> {t.accountName} · perkiraan {formatRupiah(t.estimatedAmount, "PLAIN")}{t.belowMateriality ? " (di bawah batas materialitas)" : ""}</p>
                  </div>
                  <div className="flex items-center gap-2">
                    {t.active && (isPending ? <Badge tone="amber">Belum dicatat {month}</Badge> : <Badge tone="green">Sudah dicatat {month}</Badge>)}
                    {t.active && isPending && <AccrualJournalCreate {...form} template={t} month={month} label="Catat" size="sm" />}
                    <AccrualTemplateButton accounts={accounts} template={t} />
                  </div>
                </li>
              );
            })}
          </ul>
        )}
      </Card>

      <FilterBar action="/accruals" resetHref="/accruals">
        <FilterField label="Dari tanggal"><input type="date" name="from" defaultValue={f.from} className={filterInput} /></FilterField>
        <FilterField label="Sampai tanggal"><input type="date" name="to" defaultValue={f.to} className={filterInput} /></FilterField>
        <FilterField label="Jenis"><select name="kind" defaultValue={f.kind ?? ""} className={filterInput}><option value="">Semua</option>{Object.entries(ACCRUAL_JOURNAL_KIND_LABEL).map(([k, v]) => <option key={k} value={k}>{v}</option>)}</select></FilterField>
      </FilterBar>
      <Card>
        {page.items.length === 0 ? <EmptyState title="Belum ada jurnal penyesuaian akrual" description="Catat beban masih harus dibayar atau pendapatan masih harus diterima pada akhir bulan." /> : (
          <>
            <ul className="divide-y divide-line">
              {page.items.map((j) => {
                const reversible = j.entryType === "ENTRY" && !j.reversedById && canVoid
                  && (j.kind === "OPENING" || !j.autoReverse || today < autoReverseDate(j.journalDate)) && !(lock && (j.kind === "OPENING" ? S : today) <= lock);
                return (
                  <li key={j.id} className="px-5 py-4" data-testid="accrual-journal-item">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <p className="text-sm"><span className="font-mono font-semibold">{j.number}</span> · {formatDateShort(j.journalDate)} · <span className="font-medium">{j.description}</span>{j.templateName ? <span className="text-muted"> · templat {j.templateName}</span> : null}</p>
                      <div className="flex flex-wrap items-center gap-2">
                        <Badge tone={j.kind === "OPENING" ? "amber" : "blue"}>{j.kindLabel}</Badge>
                        {j.entryType === "REVERSAL" && <Badge tone="red">Pembalikan</Badge>}
                        {j.reversedByNumber && <Badge>Dibalik manual ({j.reversedByNumber})</Badge>}
                        {j.autoReverseOn && <Badge tone="gray">Dibalik otomatis {formatDateShort(j.autoReverseOn)}</Badge>}
                        {j.belowMateriality && <Badge tone="amber">Di bawah materialitas</Badge>}
                        {reversible && <AccrualJournalReverseButton id={j.id} label={`${j.number} ${j.description}`} opening={j.kind === "OPENING"} />}
                      </div>
                    </div>
                    {j.reason && <p className="mt-1 text-xs text-muted">Alasan: {j.reason}</p>}
                    <table className="mt-2 w-full max-w-3xl text-sm">
                      <tbody>
                        {j.lines.map((l, i) => (
                          <tr key={i}>
                            <td className={cn("py-0.5 pr-3", l.credit > 0 && "pl-8")}><span className="font-mono text-xs text-muted">{l.code}</span> {l.name}{l.memo ? <span className="text-xs text-muted"> — {l.memo}</span> : null}</td>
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
            <Pagination page={page.page} pageCount={page.pageCount} total={page.total} hrefFor={href} />
          </>
        )}
      </Card>
    </div>
  );
}
