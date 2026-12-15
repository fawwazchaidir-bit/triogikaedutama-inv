import type { Metadata } from "next";
import Link from "next/link";
import { z } from "zod";
import { requirePagePermission } from "@/server/auth/current";
import { getAccrualStartDate } from "@/server/services/accrual-settings";
import { countOverdueVendorBills, countPendingVendorBills, listVendorBills, listVendors } from "@/server/services/vendor-bills";
import { listCoaAccounts } from "@/server/services/finance-coa";
import { prisma } from "@/server/db";
import { Card, EmptyState, Notice, PageHeader } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Pagination } from "@/components/ui/pagination";
import { Table, TableWrap, Td, Th } from "@/components/ui/table";
import { FilterBar, FilterField, filterInput } from "@/components/filter-bar";
import { VendorBillCreate } from "@/components/vendor-bill-forms";
import { BillStatusBadge } from "./status-badge";
import { buildQuery } from "@/lib/invoice-can";
import { can } from "@/lib/permissions";
import { formatRupiah } from "@/lib/finance/money";
import { formatDateShort, todayIso } from "@/lib/format";
import { cn } from "@/lib/cn";

export const metadata: Metadata = { title: "Tagihan Pemasok" };
export const dynamic = "force-dynamic";

const schema = z.object({
  q: z.string().max(120).optional(), status: z.enum(["PENDING", "APPROVED", "REJECTED", "CANCELLED"]).optional(),
  view: z.enum(["OPEN", "OVERDUE", "ALL"]).optional(), vendorId: z.string().uuid().optional(), page: z.coerce.number().int().min(1).optional(),
});
const R = (n: number) => formatRupiah(n, "PLAIN");

/** Tagihan pemasok & utang usaha (WP-07). Lihat: `finance:view`; catat: `bill:record`; setujui: `bill:approve`. Hanya buku akrual yang terpengaruh. */
export default async function BillsPage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const user = await requirePagePermission(["finance:view", "bill:record"]);
  const sp = await searchParams;
  const f = schema.safeParse(Object.fromEntries(Object.entries(sp).map(([k, v]) => [k, Array.isArray(v) ? v[0] : v]).filter(([, v]) => v))).data ?? {};
  const S = await getAccrualStartDate();
  if (!S) {
    return (
      <div>
        <PageHeader title="Tagihan Pemasok" />
        <Notice tone="warn">Buku akrual belum diaktifkan (tanggal mulai buku akrual belum diisi). Tagihan pemasok belum dapat dicatat.</Notice>
      </div>
    );
  }
  const canRecord = can(user.role, "bill:record"), canApprove = can(user.role, "bill:approve");
  const [list, vendors, coa, pending, overdue] = await Promise.all([
    listVendorBills(user, { ...f, pageSize: 25 }),
    canRecord ? listVendors(user, { status: "active", pageSize: 100 }) : Promise.resolve(null),
    canRecord ? listCoaAccounts(user) : Promise.resolve([]),
    canApprove ? countPendingVendorBills(prisma, user.userId) : Promise.resolve(0),
    countOverdueVendorBills(prisma, todayIso()),
  ]);
  const href = (p: number) => `/bills${buildQuery({ ...f, page: p })}`;
  return (
    <div>
      <PageHeader title="Tagihan Pemasok"
        description="Tagihan dari pemasok (honor, sewa, vendor) dicatat saat diterima: menjadi beban & utang usaha di buku akrual pada tanggal tagihan. Buku kas baru bergerak saat dibayar."
        actions={canRecord && vendors ? <div className="flex flex-wrap gap-2"><Link href="/bills/vendors" className="inline-flex h-10 items-center rounded-md border border-line px-3 text-sm font-medium hover:bg-canvas">Pemasok</Link><VendorBillCreate vendors={vendors.items} accounts={coa} startDate={S} approvesDirectly={canApprove} /></div> : <Link href="/bills/vendors" className="text-sm underline">Pemasok</Link>} />
      <div className="mb-4 space-y-2">
        {canApprove && pending > 0 && <Notice tone="warn"><strong>{pending} tagihan menunggu persetujuan Anda.</strong> <Link className="underline" href="/bills?status=PENDING">Tinjau</Link></Notice>}
        {overdue.count > 0 && <Notice tone="danger"><strong>{overdue.count} tagihan lewat jatuh tempo</strong> belum dibayar ({R(overdue.outstanding)}). <Link className="underline" href="/bills?view=OVERDUE">Lihat</Link></Notice>}
        <Notice tone="info">Laporan <Link className="underline" href="/statements?type=payables&basis=accrual">Utang Usaha &amp; Umur Utang</Link> · <Link className="underline" href="/journals?basis=accrual&source=BILL">Jurnal tagihan (basis akrual)</Link>. Tagihan di bawah Rp500.000 boleh langsung dicatat sebagai pengeluaran kas.</Notice>
      </div>
      <FilterBar action="/bills" resetHref="/bills">
        <FilterField label="Cari"><input type="search" name="q" defaultValue={f.q} placeholder="Pemasok / no. tagihan / TP-…" className={cn(filterInput, "w-56")} /></FilterField>
        <FilterField label="Tampilan"><select name="view" defaultValue={f.view ?? ""} className={filterInput}><option value="">Semua</option><option value="OPEN">Belum lunas</option><option value="OVERDUE">Lewat jatuh tempo</option></select></FilterField>
        <FilterField label="Status"><select name="status" defaultValue={f.status ?? ""} className={filterInput}><option value="">Semua</option><option value="PENDING">Menunggu persetujuan</option><option value="APPROVED">Disetujui</option><option value="REJECTED">Ditolak</option><option value="CANCELLED">Dibatalkan</option></select></FilterField>
      </FilterBar>
      <Card>
        {list.items.length === 0 ? <EmptyState title="Belum ada tagihan" description="Tagihan pemasok yang dicatat akan tampil di sini." /> : (
          <>
            <TableWrap>
              <Table>
                <thead><tr><Th>No.</Th><Th>Pemasok</Th><Th>Tgl tagihan</Th><Th>Jatuh tempo</Th><Th align="right">Total</Th><Th align="right">Sisa</Th><Th>Status</Th></tr></thead>
                <tbody>
                  {list.items.map((b) => (
                    <tr key={b.id} data-testid="bill-row">
                      <Td><Link className="font-mono font-semibold underline" href={`/bills/${b.id}`}>{b.number}</Link>{b.isOpening && <Badge tone="purple" className="ml-1">Pembuka</Badge>}</Td>
                      <Td>{b.vendorName}<span className="block text-xs text-muted">no. {b.billNumber} · {b.description}</span></Td>
                      <Td>{formatDateShort(b.billDate)}</Td>
                      <Td className={cn(b.overdue && "font-semibold text-brand-700")}>{formatDateShort(b.dueDate)}</Td>
                      <Td align="right" className="tabular">{R(b.total)}</Td>
                      <Td align="right" className="tabular">{b.status === "APPROVED" ? R(b.remaining) : "—"}{b.pendingPayment > 0 && <span className="block text-xs text-muted">menunggu {R(b.pendingPayment)}</span>}</Td>
                      <Td><BillStatusBadge bill={b} /></Td>
                    </tr>
                  ))}
                </tbody>
              </Table>
            </TableWrap>
            <Pagination page={list.page} pageCount={list.pageCount} total={list.total} hrefFor={href} />
          </>
        )}
      </Card>
    </div>
  );
}
