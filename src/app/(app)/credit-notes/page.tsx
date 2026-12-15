import type { Metadata } from "next";
import Link from "next/link";
import { requirePagePermission } from "@/server/auth/current";
import { listCreditNotes } from "@/server/services/credit-notes";
import { Card, EmptyState, PageHeader } from "@/components/ui/card";
import { FilterBar, FilterField, filterInput } from "@/components/filter-bar";
import { Badge } from "@/components/ui/badge";
import { Pagination } from "@/components/ui/pagination";
import { Table, TableWrap, Td, Th } from "@/components/ui/table";
import { buildQuery } from "@/lib/invoice-can";
import { formatRupiah } from "@/lib/finance/money";
import { formatDateShort } from "@/lib/format";
import { cn } from "@/lib/cn";
import type { CreditNoteDto } from "@/lib/types";

export const metadata: Metadata = { title: "Nota kredit" };
export const dynamic = "force-dynamic";

type SP = Promise<Record<string, string | string[] | undefined>>;
const first = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v);
const STATUS: Record<CreditNoteDto["status"], [string, "gray" | "purple" | "green" | "dark"]> = {
  DRAFT: ["Draft", "gray"], SUBMITTED: ["Menunggu persetujuan", "purple"], ISSUED: ["Terbit", "green"], CANCELLED: ["Dibatalkan", "dark"],
};
const isDate = (v?: string) => (v && /^\d{4}-\d{2}-\d{2}$/.test(v) ? v : undefined);

/** Daftar nota kredit (buku akrual WP-05). Nota kredit dibuat dari halaman invoice; refund membuatnya otomatis. */
export default async function CreditNotesPage({ searchParams }: { searchParams: SP }) {
  const user = await requirePagePermission(["invoice:view"]);
  const sp = await searchParams;
  const f = { q: first(sp.q), status: first(sp.status), from: isDate(first(sp.from)), to: isDate(first(sp.to)), page: Number(first(sp.page) ?? 1) || 1 };
  const list = await listCreditNotes(user, { ...f, pageSize: 25 });
  const R = (n: number) => formatRupiah(n, "PLAIN");
  const href = (o: Record<string, string | number | undefined>) => `/credit-notes${buildQuery({ q: f.q, status: f.status, from: f.from, to: f.to, ...o })}`;
  return (
    <div>
      <PageHeader title="Nota kredit" description="Pengurangan tagihan invoice (buku akrual). Buat dari halaman invoice; refund bertanggal sejak buku akrual dimulai membuat nota kredit otomatis." />
      <FilterBar action="/credit-notes" resetHref="/credit-notes">
        <FilterField label="Nomor / invoice / pelanggan"><input type="search" name="q" defaultValue={f.q} placeholder="Cari…" className={cn(filterInput, "w-56")} /></FilterField>
        <FilterField label="Status">
          <select name="status" defaultValue={f.status ?? ""} className={filterInput}>
            <option value="">Semua</option>
            {Object.entries(STATUS).map(([k, [l]]) => <option key={k} value={k}>{l}</option>)}
          </select>
        </FilterField>
        <FilterField label="Dari tanggal"><input type="date" name="from" defaultValue={f.from} className={filterInput} /></FilterField>
        <FilterField label="Sampai tanggal"><input type="date" name="to" defaultValue={f.to} className={filterInput} /></FilterField>
      </FilterBar>
      <Card>
        {list.items.length === 0 ? <EmptyState title="Belum ada nota kredit" description="Buka invoice terbit lalu pilih Buat nota kredit." /> : (
          <TableWrap>
            <Table>
              <thead><tr><Th>Nomor</Th><Th>Tanggal</Th><Th>Invoice</Th><Th>Pelanggan</Th><Th>Sumber / alasan</Th><Th align="right">Nilai</Th><Th align="right">PPN</Th><Th>Dibuat oleh</Th></tr></thead>
              <tbody>
                {list.items.map((c) => (
                  <tr key={c.id}>
                    <Td><span className="font-medium">{c.number ?? "DRAFT"}</span><Badge tone={STATUS[c.status][1]} className="ml-1.5">{STATUS[c.status][0]}</Badge></Td>
                    <Td>{formatDateShort(c.creditNoteDate)}{c.cancelDate && <span className="block text-xs text-muted">batal {formatDateShort(c.cancelDate)}</span>}</Td>
                    <Td><Link className="underline" href={`/invoices/${c.invoiceId}`}>{c.invoiceNumber ?? "—"}</Link></Td>
                    <Td>{c.customerName}</Td>
                    <Td>{c.refundPaymentId ? <Badge tone="amber">Dari refund</Badge> : <Badge>Manual</Badge>}<span className="block text-sm">{c.reason}</span></Td>
                    <Td align="right">{R(c.amount)}</Td>
                    <Td align="right">{R(c.vatAmount)}</Td>
                    <Td>{c.createdByName}</Td>
                  </tr>
                ))}
              </tbody>
            </Table>
          </TableWrap>
        )}
        <Pagination page={list.page} pageCount={list.pageCount} total={list.total} hrefFor={(p: number) => href({ page: p })} />
      </Card>
    </div>
  );
}
