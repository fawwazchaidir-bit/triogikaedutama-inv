import type { Metadata } from "next";
import Link from "next/link";
import { z } from "zod";
import { requirePagePermission } from "@/server/auth/current";
import { listIntegrationExceptions } from "@/server/services/integration-exceptions";
import { listLmsInfoEvents, listLmsSaleNotices } from "@/server/services/lms-sales";
import { Card, EmptyState, Notice, PageHeader } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Pagination } from "@/components/ui/pagination";
import { Table, TableWrap, Td, Th } from "@/components/ui/table";
import { FilterBar, FilterField, filterInput } from "@/components/filter-bar";
import { ReprocessExceptionButton, ResolveExceptionButton } from "@/components/integration-exceptions";
import { EXCEPTION_REASONS, EXCEPTION_REASON_IDS } from "@/lib/integration/exception-reasons";
import { buildQuery } from "@/lib/invoice-can";
import { formatRupiah } from "@/lib/finance/money";
import { formatDateTime } from "@/lib/format";
import { cn } from "@/lib/cn";
import type { IntegrationExceptionStatus } from "@/lib/finance-types";

export const metadata: Metadata = { title: "Pengecualian integrasi" };
export const dynamic = "force-dynamic";

const R = (n: number) => formatRupiah(n, "PLAIN");
const KIND_LABEL: Record<string, string> = { dp: "DP", penuh: "Pembayaran penuh", pelunasan: "Pelunasan" };
const TABS: [IntegrationExceptionStatus, string][] = [["OPEN", "Menunggu penanganan"], ["RESOLVED", "Sudah diproses"], ["DISMISSED", "Ditandai selesai"]];
const one = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v) || undefined;

export default async function IntegrationExceptionsPage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const user = await requirePagePermission("integration:exceptions");
  const sp = await searchParams;
  const status = z.enum(["OPEN", "RESOLVED", "DISMISSED"]).catch("OPEN").parse(one(sp.status) ?? "OPEN");
  const reason = one(sp.reason)?.slice(0, 60);
  const q = one(sp.q)?.slice(0, 100);
  const page = Math.max(1, Math.floor(Number(one(sp.page))) || 1);
  const [list, lmsNotices, lmsInfo] = await Promise.all([listIntegrationExceptions(user, { status, reason, q, page, pageSize: 25 }), listLmsSaleNotices(user), listLmsInfoEvents(user)]);
  const href = (over: Record<string, string | number | undefined>) => `/integration-exceptions${buildQuery({ status, reason, q, ...over })}`;
  return (
    <div>
      <PageHeader title="Pengecualian integrasi" description="Pembayaran peserta dari web utama yang tidak dapat dibukukan otomatis karena aturan pembukuan (mis. buku periode ditutup, penomoran invoice belum dikonfirmasi). Uang peserta tidak hilang: datanya tersimpan penuh di sini sampai Anda menanganinya." />
      <div className="mb-3"><Notice tone="info">Perbaiki penyebabnya, lalu klik <strong>Proses ulang</strong>: FMS menjalankan pemrosesan yang sama seperti kiriman asli dan, bila berhasil, invoice terbit dan pembayaran tercatat. Bila sudah ditangani di luar jalur otomatis, klik <strong>Tandai selesai</strong> beserta alasannya. Kiriman ulang dari web yang berhasil menutup pengecualian ini dengan sendirinya.</Notice></div>
      <nav className="mb-4 flex flex-wrap gap-2 text-sm" aria-label="Filter status">
        {TABS.map(([k, label]) => (
          <Link key={k} href={`/integration-exceptions${buildQuery({ status: k, reason, q })}`} data-testid={`tab-${k}`} aria-current={status === k ? "page" : undefined}
            className={`rounded-full px-3 py-1 ${status === k ? "bg-ink text-surface" : "bg-stone-100 text-stone-700 hover:bg-stone-200"}`}>
            {label} <span className="tabular opacity-80" data-testid={`count-${k}`}>({list.counts[k]})</span>
          </Link>
        ))}
      </nav>
      <FilterBar action="/integration-exceptions" resetHref={`/integration-exceptions?status=${status}`}>
        <input type="hidden" name="status" value={status} />
        <FilterField label="Peserta / email / program / ID pesanan"><input type="search" name="q" defaultValue={q} placeholder="Cari…" className={cn(filterInput, "w-64")} /></FilterField>
        <FilterField label="Alasan">
          <select name="reason" defaultValue={reason ?? ""} className={filterInput}>
            <option value="">Semua alasan</option>
            {EXCEPTION_REASON_IDS.map((id) => <option key={id} value={id}>{EXCEPTION_REASONS[id].label}</option>)}
          </select>
        </FilterField>
      </FilterBar>
      <Card>
        {list.items.length === 0 ? (
          <EmptyState title={status === "OPEN" && !q && !reason ? "Tidak ada pengecualian yang menunggu penanganan" : "Tidak ada data pada filter ini"}
            description={status === "OPEN" ? "Pembayaran peserta yang ditolak aturan pembukuan akan muncul di sini dan memunculkan penanda di lonceng." : "Ubah tab atau hapus filter."} />
        ) : (
          <TableWrap>
            <Table>
              <thead><tr><Th>Terakhir ditolak</Th><Th>Peserta</Th><Th>Program & pembayaran</Th><Th>Alasan & cara memperbaiki</Th><Th align="right">Percobaan</Th><Th align="right">Aksi</Th></tr></thead>
              <tbody>
                {list.items.map((it) => (
                  <tr key={it.id} className="hover:bg-canvas/60" data-testid="exception-row" data-reason={it.reason}>
                    <Td className="whitespace-nowrap">{formatDateTime(it.lastSeenAt)}<span className="block text-xs text-muted">pertama {formatDateTime(it.firstSeenAt)}</span></Td>
                    <Td className="max-w-56">
                      <span className="font-medium">{it.participantName ?? "—"}</span>
                      <span className="block truncate text-xs text-muted">{it.participantEmail ?? "—"}</span>
                    </Td>
                    <Td className="max-w-64">
                      <span className="block">{it.programTitle ?? "—"}</span>
                      <span className="tabular block text-xs text-muted">
                        {it.amount !== null ? <>{KIND_LABEL[it.kind ?? ""] ?? it.kind ?? "Pembayaran"} {R(it.amount)}{it.totalBill !== null ? ` dari total ${R(it.totalBill)}` : ""}</> : "—"}
                      </span>
                      <span className="block text-xs text-muted">{it.paidAt ? `dibayar ${formatDateTime(it.paidAt)}` : ""} · pesanan <span className="font-mono">{it.orderId.slice(0, 8)}</span> · {it.clientName}</span>
                      {it.invoiceId && <Link href={`/invoices/${it.invoiceId}`} className="text-xs text-brand-700 underline">Invoice {it.invoiceNumber ?? "—"}</Link>}
                    </Td>
                    <Td className="max-w-md">
                      <Badge tone={it.status === "OPEN" ? "red" : it.status === "RESOLVED" ? "green" : "gray"}>{it.reasonLabel}</Badge>
                      <p className="mt-1 text-xs" data-testid="exception-message">{it.message}</p>
                      <details className="mt-1 text-xs" open={it.status === "OPEN"}>
                        <summary className="cursor-pointer text-muted">Penyebab &amp; cara memperbaiki</summary>
                        <p className="mt-1"><strong>Penyebab:</strong> {it.cause}</p>
                        <p className="mt-1"><strong>Cara memperbaiki:</strong> {it.fix}</p>
                      </details>
                      {it.status !== "OPEN" && (
                        <p className="mt-1 text-xs text-muted" data-testid="exception-resolution">
                          {it.resolution === "PROCESSED" ? "Diproses" : "Ditandai selesai"}{it.resolvedByName ? ` oleh ${it.resolvedByName}` : it.resolution === "PROCESSED" ? " (kiriman ulang web)" : ""}{it.resolvedAt ? ` · ${formatDateTime(it.resolvedAt)}` : ""}{it.resolutionNote ? ` — “${it.resolutionNote}”` : ""}
                        </p>
                      )}
                      {it.clientRevoked && it.status === "OPEN" && <p className="mt-1 text-xs text-brand-700">Kredensial sudah dicabut: tidak dapat diproses ulang.</p>}
                      {!it.clientRevoked && it.clientScopeMissing && it.status === "OPEN" && <p className="mt-1 text-xs text-brand-700" data-testid="exception-scope-missing">Kredensial tidak lagi berizin mengirim pembayaran (scope participant-payments:write): tidak dapat diproses ulang sampai izinnya dikembalikan.</p>}
                    </Td>
                    <Td align="right" className="whitespace-nowrap"><span data-testid="exception-attempts">{it.attempts}</span>×</Td>
                    <Td align="right">
                      {it.status === "OPEN" ? (
                        <div className="flex flex-wrap justify-end gap-1.5">
                          <ReprocessExceptionButton item={it} />
                          <ResolveExceptionButton item={it} />
                        </div>
                      ) : null}
                    </Td>
                  </tr>
                ))}
              </tbody>
            </Table>
          </TableWrap>
        )}
        <Pagination page={list.page} pageCount={list.pageCount} total={list.total} hrefFor={(p) => href({ page: p })} />
      </Card>
      {lmsNotices.length > 0 && (
        <Card className="mt-4" data-testid="lms-notices">
          <div className="border-b border-line px-5 py-3">
            <h2 className="text-sm font-semibold">Penjualan checkout LMS diterima dengan catatan</h2>
            <p className="text-xs text-muted">Sudah tercatat (bukan penolakan, tidak menghalangi tutup buku). Metode bayar Midtrans yang belum dikenal FMS tetap diterima apa adanya; periksa di dasbor Midtrans saat pencocokan settlement.</p>
          </div>
          <TableWrap>
            <Table>
              <thead><tr><Th>Nomor</Th><Th>Tanggal bayar</Th><Th>Order Midtrans</Th><Th>Metode</Th><Th align="right">Nominal</Th><Th>Catatan</Th></tr></thead>
              <tbody>
                {lmsNotices.map((n) => (
                  <tr key={n.invoiceId}><Td><Link href={`/invoices/${n.invoiceId}`} className="text-brand-700 hover:underline">{n.receiptNumber}</Link></Td><Td>{n.paymentDate}</Td><Td>{n.orderId}</Td><Td>{n.method}</Td><Td align="right">{R(n.amount)}</Td><Td>{n.notices.includes("METODE_TIDAK_DIKENAL") && <Badge tone="amber">Metode tidak dikenal</Badge>}</Td></tr>
                ))}
              </tbody>
            </Table>
          </TableWrap>
        </Card>
      )}
      {lmsInfo.length > 0 && (
        <Card className="mt-4" data-testid="lms-info">
          <div className="border-b border-line px-5 py-3">
            <h2 className="text-sm font-semibold">Kiriman LMS atas penjualan yang sudah berkwitansi (informasi)</h2>
            <p className="text-xs text-muted">Penjualan ini sudah tercatat dan kwitansinya tidak diubah; kiriman lanjutan yang ditolak hanya dicatat di sini (bukan pengecualian, tidak menghalangi tutup buku). Bila isinya memang berbeda, minta tim LMS memeriksa transaksinya.</p>
          </div>
          <TableWrap>
            <Table>
              <thead><tr><Th>Waktu</Th><Th>Kwitansi</Th><Th>Transaksi LMS</Th><Th>Order Midtrans</Th><Th>Catatan</Th></tr></thead>
              <tbody>
                {lmsInfo.map((n) => (
                  <tr key={n.id} data-testid="lms-info-row" data-kind={n.kind}><Td className="whitespace-nowrap">{formatDateTime(n.at)}</Td><Td>{n.invoiceId ? <Link href={`/invoices/${n.invoiceId}`} className="text-brand-700 hover:underline">{n.receiptNumber ?? "—"}</Link> : "—"}</Td><Td>{n.lmsTransactionId ?? "—"}</Td><Td>{n.orderId ?? "—"}</Td><Td className="max-w-md"><Badge tone="gray">{n.label}</Badge><p className="mt-1 text-xs">{n.message}</p></Td></tr>
                ))}
              </tbody>
            </Table>
          </TableWrap>
        </Card>
      )}
    </div>
  );
}
