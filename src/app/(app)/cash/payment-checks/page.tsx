import type { Metadata } from "next";
import Link from "next/link";
import { requirePagePermission } from "@/server/auth/current";
import { checkInvoiceDp, listPaymentChecks } from "@/server/services/payment-checks";
import { listCashAccountOptions } from "@/server/services/cash-accounts";
import { prisma } from "@/server/db";
import { Card, EmptyState, Notice, PageHeader } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { AllocateButton, ConfirmCheckButton } from "@/components/payment-checks";
import { can } from "@/lib/permissions";
import { formatRupiah } from "@/lib/finance/money";
import { formatDateShort } from "@/lib/format";
import type { PaymentCheckCategory, PaymentCheckFlag } from "@/lib/finance-types";

export const metadata: Metadata = { title: "Pemeriksaan pembayaran" };
export const dynamic = "force-dynamic";
const R = (n: number) => formatRupiah(n, "PLAIN");
const CATS: [PaymentCheckCategory | "", string][] = [["", "Semua"], ["NO_ACCOUNT", "Tanpa akun"], ["ACCOUNT", "Rekening mungkin salah"], ["OPENING", "Sebelum/tepat saldo awal"], ["REVERSAL_REFUND", "Ada pembalikan/refund"], ["DUPLICATE", "Mungkin sudah dicatat juga"]];
const FLAG: Record<PaymentCheckFlag, [string, "amber" | "red" | "blue" | "gray" | "purple"]> = {
  NO_ACCOUNT: ["Tanpa akun", "red"], ACCOUNT_UNPROVEN: ["Rekening belum terbukti", "amber"], BEFORE_OPENING: ["Sebelum saldo awal — perlu pemeriksaan", "purple"], AT_OPENING: ["Tepat saldo awal", "purple"],
  HAS_REVERSAL: ["Ada pembalikan", "blue"], HAS_REFUND: ["Ada refund", "blue"], POSSIBLE_DUPLICATE: ["Mungkin ganda", "amber"],
};

export default async function PaymentChecksPage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const user = await requirePagePermission("finance:view");
  const sp = await searchParams;
  const one = (k: string) => (Array.isArray(sp[k]) ? sp[k]![0] : sp[k]) || undefined;
  const category = (CATS.some(([c]) => c === one("category")) ? one("category") : undefined) as PaymentCheckCategory | undefined;
  const invoice = one("invoice");
  const open = one("open") === "1";
  const proof = one("proof") === "NONE" ? "NONE" : undefined;
  const page = Math.max(1, Number(one("page") ?? 1) || 1);
  const canAct = can(user.role, "payment:reverse");
  const [res, accounts, dp] = await Promise.all([
    listPaymentChecks(user, { ...(category ? { category } : {}), ...(invoice ? { invoice } : {}), ...(open ? { open: true } : {}), ...(proof ? { proof } : {}), page, pageSize: 25 }),
    canAct ? listCashAccountOptions(user) : Promise.resolve([]),
    invoice ? checkInvoiceDp(prisma, invoice) : Promise.resolve(null),
  ]);
  const qs = (o: Record<string, string | undefined>) => { const p = new URLSearchParams(); for (const [k, v] of Object.entries({ category, invoice, open: open ? "1" : undefined, proof, ...o })) if (v) p.set(k, v); return `/cash/payment-checks?${p}`; };
  return (
    <div>
      <PageHeader title="Pemeriksaan pembayaran" description="Memeriksa SEMUA pembayaran lama: tanpa akun, rekening yang mungkin salah, sebelum/tepat saldo awal, yang punya pembalikan atau refund, dan yang mungkin sudah dicatat juga sebagai penerimaan lain. Tidak ada tombol timpa: yang tertahan tetap tertahan." />
      <div className="mb-3"><Notice tone="info">Pengaitan hanya mengisi akun yang <strong>kosong</strong> (dan pembaliknya), dengan pratinjau dampak, pemeriksaan ulang terhadap rekening tujuan, periode tertutup, dan rekonsiliasi final, serta alasan wajib di jejak audit. Rekening yang sudah terisi tidak dipindah: dikonfirmasi dengan bukti, atau dikoreksi lewat pembalikan lalu pencatatan ulang. DP yang sudah termasuk saldo awal <strong>tidak</strong> dicatat ulang.</Notice></div>
      <section className="mb-4 grid gap-3 sm:grid-cols-3 xl:grid-cols-5" aria-label="Ringkasan" data-testid="check-summary">
        {([["NO_ACCOUNT", "Tanpa akun"], ["ACCOUNT", "Rekening belum terbukti & ada petunjuk keliru"], ["OPENING", "Sebelum/tepat saldo awal"], ["REVERSAL_REFUND", "Punya pembalikan/refund (info)"], ["DUPLICATE", "Mungkin ganda"]] as [PaymentCheckCategory, string][]).map(([c, label]) => (
          <Link key={c} href={qs({ category: c, open: c === "REVERSAL_REFUND" ? undefined : "1", page: undefined })} className="rounded-lg border border-line bg-surface p-3 shadow-sm hover:bg-canvas">
            <p className="text-xs font-medium uppercase tracking-wide text-muted">{label}</p>
            <p className="tabular mt-1 text-xl font-semibold" data-testid={`sum-${c}`}>{c === "REVERSAL_REFUND" ? res.summary.flaggedByCategory[c] : res.summary.openByCategory[c]}</p>
            <p className="text-xs text-muted">{c === "REVERSAL_REFUND" ? "pembayaran, hanya informasi" : "perlu tindakan"}</p>
          </Link>
        ))}
      </section>
      <nav className="mb-4 flex flex-wrap gap-2 text-sm" aria-label="Kelompok">
        {CATS.map(([c, label]) => <Link key={c || "all"} href={qs({ category: c || undefined, page: undefined })} className={`rounded-full px-3 py-1 ${(category ?? "") === c ? "bg-ink text-surface" : "bg-stone-100 text-stone-700 hover:bg-stone-200"}`}>{label}</Link>)}
        <Link href={qs({ open: open ? undefined : "1", page: undefined })} className={`rounded-full px-3 py-1 ${open ? "bg-ink text-surface" : "bg-stone-100 text-stone-700 hover:bg-stone-200"}`}>Hanya yang perlu tindakan</Link>
        <Link href={qs({ proof: proof ? undefined : "NONE", page: undefined })} className={`rounded-full px-3 py-1 ${proof ? "bg-ink text-surface" : "bg-stone-100 text-stone-700 hover:bg-stone-200"}`}>Rekening belum terbukti</Link>
      </nav>
      {invoice && <p className="mb-3 text-sm text-muted">Filter invoice: <strong>{invoice}</strong> · <Link className="underline" href={qs({ invoice: undefined })}>hapus filter</Link></p>}
      {dp && (
        <Card><div className="space-y-3 p-5 text-sm" data-testid="dp-check">
          <h2 className="text-base font-semibold">Pemeriksaan DP — invoice {dp.invoiceNumber ?? "—"} ({dp.customerName}) · DP tercantum {R(dp.dpAmount)}</h2>
          {dp.payments.length === 0 && <p className="text-muted">Tidak ada baris pembayaran DP.</p>}
          {dp.payments.map((p) => (
            <div key={p.paymentId} className="rounded-md border border-line p-3">
              <p><strong>{R(p.amount)}</strong> · {formatDateShort(p.date)} · {p.accountName ? `akun ${p.accountName} (saldo awal ${p.accountOpeningDate})` : <Badge tone="red">belum berakun</Badge>} {p.reversed && <Badge tone="blue">sudah dibalik</Badge>} {p.openingRelation === "BEFORE" && (p.confirmedInOpening ? <Badge tone="blue">dikonfirmasi Finance: sudah termasuk saldo awal</Badge> : <Badge tone="purple">sebelum saldo awal — perlu pemeriksaan</Badge>)}</p>
              <p className="mt-1 text-xs text-muted" data-testid="dp-book-effect">{p.bookEffect === "ACCOUNT_BALANCE" ? "Dampak buku: dihitung di saldo rekening." : p.bookEffect === "UNALLOCATED_ONLY" ? "Dampak buku: hanya di akun penampung 1-1450 (pendapatan) — belum masuk saldo rekening mana pun." : p.bookEffect === "SKIPPED_BEFORE_OPENING" ? "Dampak buku: tidak dihitung di saldo rekening (sebelum saldo awal akun)." : "Dampak buku: sudah dibalik."}</p>
              <p className="mt-1">{p.conclusion}</p>
              {p.bankLines.length > 0 && <p className="mt-1 text-xs text-muted">Mutasi bank bernominal sama (±10 hari): {p.bankLines.map((l) => `${l.accountName} ${l.date}${l.matched ? " (tercocok)" : ""}`).join("; ")}</p>}
            </div>
          ))}
          <ul className="list-disc pl-5 text-xs text-muted">{dp.notes.map((n, i) => <li key={i}>{n}</li>)}</ul>
        </div></Card>
      )}
      {res.items.length === 0 ? <Card><EmptyState title="Tidak ada pembayaran pada filter ini" description="Ubah kelompok atau hapus filter." /></Card> : (
        <div className="mt-4 space-y-4">
          {res.items.map((it) => (
            <Card key={it.paymentId}>
              <div className="space-y-2 p-5 text-sm" data-testid="payment-check-item">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div>
                    <Link href={`/invoices/${it.invoiceId}`} className="font-semibold text-brand-700 underline">Invoice {it.invoiceNumber ?? "—"}</Link>
                    <span className="text-muted"> · {it.customerName} · {formatDateShort(it.date)} · <span className="tabular">{R(it.amount)}</span>{it.isDownPayment ? " (DP)" : ""} · {it.method}{it.reference ? ` · ${it.reference}` : ""}</span>
                  </div>
                  <div className="flex flex-wrap items-center gap-2">
                    {it.flags.map((f) => <Badge key={f} tone={FLAG[f][1]}>{FLAG[f][0]}</Badge>)}
                    {canAct && it.open.includes("NO_ACCOUNT") && <AllocateButton item={it} accounts={accounts.map((a) => ({ id: a.id, name: a.name }))} />}
                    {canAct && it.accountId && it.accountProof === "NONE" && <ConfirmCheckButton paymentId={it.paymentId} kind="CONFIRM_ACCOUNT" />}
                    {canAct && it.open.includes("OPENING") && it.accountId && it.flags.includes("BEFORE_OPENING") && <ConfirmCheckButton paymentId={it.paymentId} kind="CONFIRM_IN_OPENING" />}
                    {canAct && it.open.includes("OPENING") && it.accountId && it.flags.includes("AT_OPENING") && <ConfirmCheckButton paymentId={it.paymentId} kind="CONFIRM_OPENING_EXCLUDES" />}
                    {canAct && it.open.includes("DUPLICATE") && <ConfirmCheckButton paymentId={it.paymentId} kind="CONFIRM_NOT_DUPLICATE" />}
                  </div>
                </div>
                <p className="text-xs text-muted">Akun: {it.accountName ?? "— (belum berakun)"} · bukti rekening: {it.accountProof === "BANK_MATCHED" ? "tercocok mutasi bank" : it.accountProof === "CONFIRMED" ? "dikonfirmasi Finance" : it.accountProof === "NONE" ? "belum terbukti" : "—"}</p>
                <ul className="list-disc pl-5 text-xs">{it.notes.map((n, i) => <li key={i}>{n}</li>)}</ul>
                {it.checks.length > 0 && (
                  <details className="text-xs"><summary className="cursor-pointer text-muted">Jejak pemeriksaan ({it.checks.length})</summary>
                    <ul className="mt-1 list-disc pl-5">{it.checks.map((c, i) => <li key={i}>{c.at.slice(0, 16).replace("T", " ")} — {c.byName}: {c.kind}{c.accountName ? ` (${c.accountName})` : ""} — “{c.reason}”</li>)}</ul>
                  </details>
                )}
              </div>
            </Card>
          ))}
          <nav className="flex items-center justify-between text-sm" aria-label="Halaman">
            <span className="text-muted">{res.filtered} pembayaran · halaman {res.page}</span>
            <span className="flex gap-3">{res.page > 1 && <Link className="underline" href={qs({ page: String(res.page - 1) })}>Sebelumnya</Link>}{res.page * res.pageSize < res.filtered && <Link className="underline" href={qs({ page: String(res.page + 1) })}>Berikutnya</Link>}</span>
          </nav>
        </div>
      )}
    </div>
  );
}
