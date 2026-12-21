import type { Metadata } from "next";
import Link from "next/link";
import { z } from "zod";
import { requirePagePermission } from "@/server/auth/current";
import { listVendors } from "@/server/services/vendor-bills";
import { Card, EmptyState, PageHeader } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Pagination } from "@/components/ui/pagination";
import { Table, TableWrap, Td, Th } from "@/components/ui/table";
import { FilterBar, FilterField, filterInput } from "@/components/filter-bar";
import { VendorArchiveButton, VendorButton } from "@/components/vendor-bill-forms";
import { buildQuery } from "@/lib/invoice-can";
import { can } from "@/lib/permissions";
import { formatRupiah } from "@/lib/finance/money";
import { cn } from "@/lib/cn";

export const metadata: Metadata = { title: "Pemasok" };
export const dynamic = "force-dynamic";

const schema = z.object({ q: z.string().max(120).optional(), status: z.enum(["active", "archived", "all"]).optional(), page: z.coerce.number().int().min(1).optional() });

export default async function VendorsPage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const user = await requirePagePermission(["finance:view", "bill:record"]);
  const sp = await searchParams;
  const f = schema.safeParse(Object.fromEntries(Object.entries(sp).map(([k, v]) => [k, Array.isArray(v) ? v[0] : v]).filter(([, v]) => v))).data ?? {};
  const list = await listVendors(user, { ...f, pageSize: 25 });
  const canEdit = can(user.role, "bill:record"), canArchive = can(user.role, "bill:approve");
  const href = (p: number) => `/bills/vendors${buildQuery({ ...f, page: p })}`;
  return (
    <div>
      <PageHeader title="Pemasok" description="Daftar pemasok untuk tagihan (honor, sewa, vendor). Nama yang sama tidak dapat dicatat dua kali."
        actions={<div className="flex flex-wrap items-center gap-2"><Link href="/bills" className="text-sm underline">← Tagihan pemasok</Link>{canEdit && <VendorButton />}</div>} />
      <FilterBar action="/bills/vendors" resetHref="/bills/vendors">
        <FilterField label="Cari"><input type="search" name="q" defaultValue={f.q} placeholder="Nama / NPWP / email" className={cn(filterInput, "w-56")} /></FilterField>
        <FilterField label="Status"><select name="status" defaultValue={f.status ?? ""} className={filterInput}><option value="">Aktif</option><option value="archived">Diarsipkan</option><option value="all">Semua</option></select></FilterField>
      </FilterBar>
      <Card>
        {list.items.length === 0 ? <EmptyState title="Belum ada pemasok" /> : (
          <>
            <TableWrap>
              <Table>
                <thead><tr><Th>Nama</Th><Th>NPWP</Th><Th>Kontak</Th><Th align="right">Tagihan belum lunas</Th><Th align="right">Aksi</Th></tr></thead>
                <tbody>
                  {list.items.map((v) => (
                    <tr key={v.id} data-testid="vendor-row">
                      <Td>{v.name}{!v.isActive && <Badge className="ml-1">Diarsipkan</Badge>}</Td>
                      <Td>{v.npwp ?? "—"}</Td>
                      <Td>{[v.contactName, v.phone, v.email].filter(Boolean).join(" · ") || "—"}</Td>
                      <Td align="right" className="tabular">{v.openBills ? <Link className="underline" href={`/bills?vendorId=${v.id}&view=OPEN`}>{v.openBills} · {formatRupiah(v.outstanding, "PLAIN")}</Link> : "—"}</Td>
                      <Td align="right"><div className="flex justify-end gap-1">{canEdit && <VendorButton vendor={v} lockIdentity={v.hasApprovedBills && !canArchive} identityNotice={v.hasApprovedBills && canArchive} />}{canArchive && <VendorArchiveButton vendor={v} />}</div></Td>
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
