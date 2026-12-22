import type { Metadata } from "next";
import Link from "next/link";
import { z } from "zod";
import { requirePagePermission } from "@/server/auth/current";
import { listLmsExceptions } from "@/server/services/lms-exceptions";
import { Card, EmptyState, Notice, PageHeader } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Table, TableWrap, Td, Th } from "@/components/ui/table";
import { FilterBar, FilterField, filterInput } from "@/components/filter-bar";
import { LMS_FLAG_LABELS, type LmsFlag } from "@/lib/integration/lms-sales";
import { formatRupiah } from "@/lib/finance/money";
import { formatDateShort } from "@/lib/format";

export const metadata: Metadata = { title: "Pengecualian penjualan LMS" };
export const dynamic = "force-dynamic";

const FLAGS = Object.keys(LMS_FLAG_LABELS) as [LmsFlag, ...LmsFlag[]];
const one = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v) || undefined;

export default async function LmsExceptionsPage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const user = await requirePagePermission("integration:exceptions");
  const sp = await searchParams;
  const month = z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/).optional().catch(undefined).parse(one(sp.month));
  const flag = z.enum(FLAGS).optional().catch(undefined).parse(one(sp.flag));
  const list = await listLmsExceptions(user, { month, flag });
  return (
    <div>
      <PageHeader title="Pengecualian penjualan LMS" description="Kwitansi LMS yang perlu dilihat manusia. Penjualan sudah tercatat dan lunas; daftar ini tidak menahan apa pun." />
      <div className="mb-3">
        <Notice tone="info">
          <strong>Perlu e-meterai</strong>: di atas Rp 5.000.000, bubuhkan e-meterai pada kwitansi. <strong>Metode tidak dikenal</strong>: cocokkan dengan dasbor Midtrans.{" "}
          <strong>Pelunasan manual</strong>: pastikan dana benar masuk; bila masuk rekening bank, catat Transfer dari akun penampung. Selisih harian dengan Midtrans ada di{" "}
          <Link href="/integration-settlement?tab=SELISIH" className="underline">Pencocokan settlement</Link>.
        </Notice>
      </div>
      <FilterBar action="/lms-exceptions" resetHref="/lms-exceptions">
        <FilterField label="Bulan pembayaran"><input type="month" name="month" defaultValue={list.month} className={filterInput} /></FilterField>
        <FilterField label="Penanda">
          <select name="flag" defaultValue={flag ?? ""} className={filterInput}>
            <option value="">Semua penanda</option>
            {FLAGS.map((f) => <option key={f} value={f}>{LMS_FLAG_LABELS[f]}</option>)}
          </select>
        </FilterField>
      </FilterBar>
      <Card>
        {list.items.length === 0 ? (
          <EmptyState title="Tidak ada kwitansi bertanda pada saringan ini" description={`${list.total} penjualan LMS tercatat pada bulan ini.`} />
        ) : (
          <TableWrap>
            <Table>
              <thead><tr><Th>Tanggal</Th><Th>Kwitansi</Th><Th>Pelanggan</Th><Th>Pesanan & metode</Th><Th align="right">Nominal</Th><Th>Penanda</Th></tr></thead>
              <tbody>
                {list.items.map((it) => (
                  <tr key={it.invoiceId} className="hover:bg-canvas/60" data-testid="lms-exception-row">
                    <Td className="whitespace-nowrap">{formatDateShort(it.paymentDate)}</Td>
                    <Td className="whitespace-nowrap"><Link href={`/invoices/${it.invoiceId}`} className="text-brand-700 underline">{it.receiptNumber}</Link></Td>
                    <Td className="max-w-56">{it.customerName}</Td>
                    <Td><span className="font-mono text-xs">{it.orderId}</span><span className="block text-xs text-muted">{it.method}</span></Td>
                    <Td align="right" className="tabular">{formatRupiah(it.amount, "PLAIN")}</Td>
                    <Td>
                      <div className="flex flex-wrap gap-1">
                        {it.flags.map((f) => <Badge key={f} tone="red">{LMS_FLAG_LABELS[f]}</Badge>)}
                        {it.cancelled && <Badge tone="gray">Kwitansi dibatalkan</Badge>}
                      </div>
                    </Td>
                  </tr>
                ))}
              </tbody>
            </Table>
          </TableWrap>
        )}
      </Card>
    </div>
  );
}
