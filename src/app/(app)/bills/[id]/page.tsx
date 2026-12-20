import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { requirePagePermission } from "@/server/auth/current";
import { AppError } from "@/server/errors";
import { getVendorBill } from "@/server/services/vendor-bills";
import { listCashAccountOptions } from "@/server/services/cash-accounts";
import { Card, Notice, PageHeader } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { ProofLinks } from "@/components/proof-links";
import { LinkEntryButton, PayBillButton, VendorBillActions } from "@/components/vendor-bill-forms";
import { BillStatusBadge } from "../status-badge";
import { can } from "@/lib/permissions";
import { formatRupiah } from "@/lib/finance/money";
import { formatDateLong, formatDateShort, formatDateTime } from "@/lib/format";

export const metadata: Metadata = { title: "Tagihan Pemasok" };
export const dynamic = "force-dynamic";
const R = (n: number) => formatRupiah(n, "PLAIN");

export default async function BillDetailPage({ params }: { params: Promise<{ id: string }> }) {
  const user = await requirePagePermission(["finance:view", "bill:record"]);
  const { id } = await params;
  let b;
  try { b = await getVendorBill(user, id); } catch (e) { if (e instanceof AppError && (e.code === "NOT_FOUND" || e.code === "VALIDATION")) notFound(); throw e; }
  const canPay = can(user.role, "expense:record") && b.status === "APPROVED" && b.available > 0;
  const accounts = canPay ? await listCashAccountOptions(user) : [];
  const actions = {
    approve: can(user.role, "bill:approve") && b.status === "PENDING" && b.createdById !== user.userId,
    withdraw: can(user.role, "bill:record") && b.status === "PENDING" && b.createdById === user.userId,
    cancel: can(user.role, "bill:approve") && b.status === "APPROVED" && b.paid === 0 && b.pendingPayment === 0,
  };
  return (
    <div>
      <PageHeader title={`Tagihan ${b.number}`} description={`${b.vendorName} · no. ${b.billNumber}`}
        actions={<div className="flex flex-wrap items-center gap-2"><Link href="/bills" className="text-sm underline">← Daftar tagihan</Link></div>} />
      <div className="mb-4 flex flex-wrap items-center gap-2">
        <BillStatusBadge bill={b} />
        {b.isOpening && <Badge tone="purple">Tagihan pembuka (saldo awal)</Badge>}
        {b.belowMateriality && <Badge tone="amber">Di bawah materialitas</Badge>}
        <VendorBillActions bill={b} can={actions} />
        {canPay && <PayBillButton bill={b} accounts={accounts} approvesDirectly={can(user.role, "expense:approve")} />}
        {canPay && <LinkEntryButton bill={b} />}
      </div>
      {b.rejectionReason && <div className="mb-4"><Notice tone="danger">Ditolak oleh {b.rejectedByName}: {b.rejectionReason}</Notice></div>}
      {b.cancelReason && <div className="mb-4"><Notice tone="warn">Dibatalkan oleh {b.cancelledByName} pada {formatDateLong(b.cancelDate)}: {b.cancelReason}</Notice></div>}
      <div className="grid gap-4 lg:grid-cols-3">
        <Card className="p-5 lg:col-span-2">
          <dl className="grid gap-3 text-sm sm:grid-cols-2">
            <div><dt className="text-muted">Tanggal tagihan</dt><dd>{formatDateLong(b.billDate)}</dd></div>
            <div><dt className="text-muted">Jatuh tempo</dt><dd className={b.overdue ? "font-semibold text-brand-700" : undefined}>{formatDateLong(b.dueDate)}</dd></div>
            <div className="sm:col-span-2"><dt className="text-muted">Keterangan</dt><dd>{b.description}</dd></div>
            <div><dt className="text-muted">Dicatat</dt><dd>{b.createdByName} · {formatDateTime(b.createdAt)}</dd></div>
            <div><dt className="text-muted">Disetujui</dt><dd>{b.approvedByName ? `${b.approvedByName}${b.approvedDirectly ? " (langsung berlaku)" : ""} · ${formatDateTime(b.approvedAt)}` : "—"}</dd></div>
            <div><dt className="text-muted">Bukti tagihan</dt><dd>{b.proofFileId ? <ProofLinks fileId={b.proofFileId} /> : "—"}</dd></div>
          </dl>
          <table className="mt-4 w-full text-sm">
            <thead><tr className="text-left text-xs uppercase tracking-wide text-muted"><th className="py-1">Akun beban</th><th className="py-1">Keterangan</th><th className="py-1 text-right">Nominal</th></tr></thead>
            <tbody>
              {b.lines.map((l) => <tr key={l.lineNo}><td className="py-1"><span className="font-mono text-xs text-muted">{l.code}</span> {l.name}</td><td className="py-1">{l.description ?? ""}</td><td className="tabular py-1 text-right">{R(l.amount)}</td></tr>)}
              <tr className="border-t border-line"><td className="py-1" colSpan={2}>PPN masukan (1-1410)</td><td className="tabular py-1 text-right">{R(b.vatAmount)}</td></tr>
              <tr className="font-semibold"><td className="py-1" colSpan={2}>Total tagihan</td><td className="tabular py-1 text-right" data-testid="bill-total">{R(b.total)}</td></tr>
            </tbody>
          </table>
        </Card>
        <Card className="p-5">
          <h2 className="font-semibold">Pembayaran</h2>
          <dl className="mt-2 space-y-1 text-sm">
            <div className="flex justify-between"><dt>Dibayar (berlaku)</dt><dd className="tabular">{R(b.paid)}</dd></div>
            <div className="flex justify-between"><dt>Menunggu persetujuan</dt><dd className="tabular">{R(b.pendingPayment)}</dd></div>
            <div className="flex justify-between font-semibold"><dt>Sisa utang</dt><dd className="tabular" data-testid="bill-remaining">{R(b.remaining)}</dd></div>
          </dl>
          {b.payments.length === 0 ? <p className="mt-3 text-sm text-muted">Belum ada pembayaran tertaut.</p> : (
            <ul className="mt-3 divide-y divide-line text-sm" data-testid="bill-payments">
              {b.payments.map((p) => (
                <li key={p.id} className="py-2">
                  <p>{formatDateShort(p.entryDate)} · <span className="tabular font-medium">{R(p.amount)}</span>{p.amount !== p.entryAmount && <span className="text-xs text-muted"> dari entri {R(p.entryAmount)}</span>}</p>
                  <p className="text-xs text-muted">{p.cashAccountName} · {p.counterCode} · {p.createdByName}</p>
                  <p className="mt-0.5">{p.state === "PAID" ? <Badge tone="green">Berlaku</Badge> : p.state === "PENDING" ? <Badge tone="amber">Entri menunggu persetujuan</Badge> : <Badge tone="dark">{p.reversedOn ? `Entri dibalik ${formatDateShort(p.reversedOn)}` : "Entri ditolak"} — tidak berlaku</Badge>}</p>
                </li>
              ))}
            </ul>
          )}
          <p className="mt-3 text-xs text-muted">Pembayaran = entri kas keluar biasa (Kas &amp; Bank / Pengeluaran) yang ditautkan. Membalik entri membuat tagihan terbuka lagi.</p>
        </Card>
      </div>
    </div>
  );
}
