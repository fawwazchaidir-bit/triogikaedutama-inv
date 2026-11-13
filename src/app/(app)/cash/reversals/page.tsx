import type { Metadata } from "next";
import Link from "next/link";
import { z } from "zod";
import { requirePagePermission } from "@/server/auth/current";
import { listReversalReviews } from "@/server/services/reversal-review";
import { Card, EmptyState, Notice, PageHeader } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { ReversalDecideButton } from "@/components/reversal-review";
import { can } from "@/lib/permissions";
import { formatRupiah } from "@/lib/finance/money";
import { formatDateShort } from "@/lib/format";

export const metadata: Metadata = { title: "Pembalikan perlu klasifikasi" };
export const dynamic = "force-dynamic";
const R = (n: number) => formatRupiah(n, "PLAIN");

export default async function ReversalReviewPage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const user = await requirePagePermission("finance:view");
  const sp = await searchParams;
  const status = z.enum(["PENDING", "DECIDED", "ALL"]).catch("PENDING").parse(Array.isArray(sp.status) ? sp.status[0] : sp.status ?? "PENDING");
  const items = await listReversalReviews(user, { status });
  const canDecide = can(user.role, "payment:reverse");
  const tabs: [string, string][] = [["PENDING", "Belum diputuskan"], ["DECIDED", "Sudah diputuskan"], ["ALL", "Semua"]];
  return (
    <div>
      <PageHeader title="Pembalikan perlu klasifikasi" description="Pembalikan atas pembayaran yang bertanggal SEBELUM saldo awal akunnya. Buku tidak pernah menghitung pembayaran aslinya, tetapi pembaliknya (bertanggal hari koreksi) dihitung — sehingga saldo bisa kurang bila itu sebenarnya salah catat." />
      <div className="mb-3"><Notice tone="info">Tidak ada aturan otomatis: pembalikan yang berkaitan dengan <strong>uang nyata</strong> (mis. dana dikembalikan lewat bank) harus tetap dihitung. Setiap pembalikan diputuskan Finance dengan alasan; keputusan tercatat di audit log dan riwayat transaksi tidak diubah atau dihapus. Sebelum diputuskan, angka tetap seperti sebelumnya.</Notice></div>
      <nav className="mb-4 flex gap-2 text-sm" aria-label="Filter status">
        {tabs.map(([k, label]) => <Link key={k} href={`/cash/reversals?status=${k}`} className={`rounded-full px-3 py-1 ${status === k ? "bg-ink text-surface" : "bg-stone-100 text-stone-700 hover:bg-stone-200"}`}>{label}</Link>)}
      </nav>
      {items.length === 0 ? <Card><EmptyState title={status === "PENDING" ? "Tidak ada pembalikan yang menunggu keputusan" : "Tidak ada data"} description="Pembalikan atas pembayaran yang dilewati buku (sebelum saldo awal akun) akan muncul di sini." /></Card> : (
        <div className="space-y-4">
          {items.map((it) => (
            <Card key={it.reversalId}>
              <div className="space-y-3 p-5 text-sm" data-testid="reversal-review-item">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div>
                    <Link href={`/invoices/${it.invoiceId}`} className="font-semibold text-brand-700 underline">Invoice {it.invoiceNumber ?? "—"}</Link>
                    <span className="text-muted"> · {it.customerName} · akun {it.accountName} (saldo awal {formatDateShort(it.openingDate)})</span>
                  </div>
                  <div className="flex items-center gap-2">
                    {it.decision === null ? <Badge tone="amber">Belum diputuskan — dihitung</Badge> : it.decision.kind === "RECORDING_ERROR" ? <Badge tone="green">Salah catat — dilewati</Badge> : <Badge tone="blue">Uang nyata — dihitung</Badge>}
                    <ReversalDecideButton item={it} canDecide={canDecide} />
                  </div>
                </div>
                <dl className="grid gap-x-6 gap-y-1 sm:grid-cols-2">
                  <div><dt className="inline text-muted">Pembayaran asli: </dt><dd className="inline tabular">{formatDateShort(it.original.date)} · {R(it.original.amount)}{it.original.reference ? ` · ${it.original.reference}` : ""} <span className="text-muted">(dilewati buku)</span></dd></div>
                  <div><dt className="inline text-muted">Pembalikan: </dt><dd className="inline tabular">{formatDateShort(it.reversal.date)} · {R(it.reversal.amount)} · {it.reversal.recordedByName}{it.reversal.reason ? ` — “${it.reversal.reason}”` : ""}</dd></div>
                  <div><dt className="inline text-muted">Bukti bank: </dt><dd className="inline">{it.matchedToBank ? `tercocok dengan mutasi bank (${it.matchedToBank.periodStart} s.d. ${it.matchedToBank.periodEnd}, ${it.matchedToBank.statementStatus === "FINALIZED" ? "FINAL" : "draft"}) → uang nyata` : "belum tercocok dengan mutasi bank"}</dd></div>
                  <div><dt className="inline text-muted">Pembayaran pengganti: </dt><dd className="inline tabular">{it.replacements.length ? it.replacements.map((r) => `${formatDateShort(r.date)} ${R(r.amount)}${r.matchedToBank ? " (cocok bank)" : ""}`).join("; ") : "tidak ada"}</dd></div>
                </dl>
                <p className="text-xs text-muted">Bila dinyatakan salah catat: saldo akun {R(it.impactIfRecordingError.cash)} lebih tinggi sejak {formatDateShort(it.reversal.date)}; pendapatan {R(it.impactIfRecordingError.revenue)}; PPN keluaran {R(it.impactIfRecordingError.vat)}; PPh dipotong {R(it.impactIfRecordingError.withholding)}.</p>
                {it.suggestion && it.decision === null && <p className="text-xs"><strong>Saran:</strong> {it.suggestion.kind === "RECORDING_ERROR" ? "salah catat" : "uang nyata"} — {it.suggestion.why}</p>}
                {it.history.length > 0 && (
                  <details className="text-xs"><summary className="cursor-pointer text-muted">Riwayat keputusan ({it.history.length})</summary>
                    <ul className="mt-1 list-disc pl-5">{it.history.map((h, i) => <li key={i}>{h.decidedAt.slice(0, 16).replace("T", " ")} — {h.decidedByName}: {h.kind === "RECORDING_ERROR" ? "salah catat" : "uang nyata"} — “{h.reason}”</li>)}</ul>
                  </details>
                )}
              </div>
            </Card>
          ))}
        </div>
      )}
    </div>
  );
}
