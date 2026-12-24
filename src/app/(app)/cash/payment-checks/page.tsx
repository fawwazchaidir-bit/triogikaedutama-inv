import type { Metadata } from "next";
import Link from "next/link";
import { requirePagePermission } from "@/server/auth/current";
import { checkInvoiceDp, listPaymentChecks } from "@/server/services/payment-checks";
import { listCashAccountOptions } from "@/server/services/cash-accounts";
import { prisma } from "@/server/db";
import { Card, EmptyState, Notice, PageHeader } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { AllocateButton, ConfirmCheckButton, ReopenTestDataButton, TestDataButton } from "@/components/payment-checks";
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
  SETTLEMENT_PENDING: ["Web: menunggu settlement Midtrans — belum terbukti", "amber"], SETTLEMENT_MISMATCH: ["Web: SELISIH dengan laporan settlement — tinjau", "red"],
};

export default async function PaymentChecksPage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const user = await requirePagePermission("finance:view");
  const sp = await searchParams;
  const one = (k: string) => (Array.isArray(sp[k]) ? sp[k]![0] : sp[k]) || undefined;
  const category = (CATS.some(([c]) => c === one("category")) ? one("category") : undefined) as PaymentCheckCategory | undefined;
  const invoice = one("invoice");
  const open = one("open") === "1";
  const reviewed = one("reviewed") === "1";
  const proof = one("proof") === "NONE" ? "NONE" : one("proof") === "SETTLEMENT" ? "SETTLEMENT" : undefined;
  const page = Math.max(1, Number(one("page") ?? 1) || 1);
  const canAct = can(user.role, "payment:reverse");
  const [res, accounts, dp] = await Promise.all([
    listPaymentChecks(user, { ...(category ? { category } : {}), ...(invoice ? { invoice } : {}), ...(open ? { open: true } : {}), ...(reviewed ? { reviewed: true } : {}), ...(proof ? { proof } : {}), page, pageSize: 25 }),
    canAct ? listCashAccountOptions(user) : Promise.resolve([]),
    invoice ? checkInvoiceDp(prisma, invoice) : Promise.resolve(null),
  ]);
  const qs = (o: Record<string, string | undefined>) => { const p = new URLSearchParams(); for (const [k, v] of Object.entries({ category, invoice, open: open ? "1" : undefined, reviewed: reviewed ? "1" : undefined, proof, ...o })) if (v) p.set(k, v); return `/cash/payment-checks?${p}`; };
  return (
    <div>
      <PageHeader title="Pemeriksaan pembayaran" description="Memeriksa SEMUA pembayaran lama: tanpa akun, rekening yang mungkin salah, sebelum/tepat saldo awal, yang punya pembalikan atau refund, dan yang mungkin sudah dicatat juga sebagai penerimaan lain. Tidak ada tombol timpa: yang tertahan tetap tertahan." />
      <div className="mb-3"><Notice tone="info">Pengaitan hanya mengisi akun yang <strong>kosong</strong> (dan pembaliknya), dengan pratinjau dampak, pemeriksaan ulang terhadap rekening tujuan, periode tertutup, dan rekonsiliasi final, serta alasan wajib di jejak audit. Rekening yang sudah terisi tidak dipindah: dikonfirmasi dengan bukti, atau dikoreksi lewat pembalikan lalu pencatatan ulang. DP yang sudah termasuk saldo awal <strong>tidak</strong> dicatat ulang.</Notice></div>
      <section className="mb-4 grid gap-3 sm:grid-cols-3 xl:grid-cols-6" aria-label="Ringkasan" data-testid="check-summary">
        {([["NO_ACCOUNT", "Tanpa akun"], ["ACCOUNT", "Rekening belum terbukti & ada petunjuk keliru"], ["OPENING", "Sebelum/tepat saldo awal"], ["REVERSAL_REFUND", "Punya pembalikan/refund (info)"], ["DUPLICATE", "Mungkin ganda"]] as [PaymentCheckCategory, string][]).map(([c, label]) => (
          <Link key={c} href={qs({ category: c, open: c === "REVERSAL_REFUND" ? undefined : "1", page: undefined })} className="rounded-lg border border-line bg-surface p-3 shadow-sm hover:bg-canvas">
            <p className="text-xs font-medium uppercase tracking-wide text-muted">{label}</p>
            <p className="tabular mt-1 text-xl font-semibold" data-testid={`sum-${c}`}>{c === "REVERSAL_REFUND" ? res.summary.flaggedByCategory[c] : res.summary.openByCategory[c]}</p>
            <p className="text-xs text-muted">{c === "REVERSAL_REFUND" ? "pembayaran, hanya informasi" : "perlu tindakan"}</p>
          </Link>
        ))}
        <Link href={qs({ reviewed: "1", open: undefined, category: undefined, page: undefined })} className="rounded-lg border border-line bg-surface p-3 shadow-sm hover:bg-canvas" data-testid="sum-link-reviewed">
          <p className="text-xs font-medium uppercase tracking-wide text-muted">Data uji — sudah ditinjau</p>
          <p className="tabular mt-1 text-xl font-semibold" data-testid="sum-TEST_DATA">{res.summary.testData.reviewed}</p>
          <p className="text-xs text-muted">selesai diperiksa; riwayat tetap tersedia</p>
        </Link>
      </section>
      {res.summary.testData.stale > 0 && (
        <div className="mb-3"><Notice tone="danger"><span data-testid="stale-notice"><strong>{res.summary.testData.stale} penandaan data uji tidak berlaku lagi</strong> karena keadaan transaksinya berubah sejak ditandai. Transaksi itu dianggap BELUM selesai diperiksa: tinjau, lalu buka kembali penandaannya.</span></Notice></div>
      )}
      <nav className="mb-4 flex flex-wrap gap-2 text-sm" aria-label="Kelompok">
        {CATS.map(([c, label]) => <Link key={c || "all"} href={qs({ category: c || undefined, page: undefined })} className={`rounded-full px-3 py-1 ${(category ?? "") === c ? "bg-ink text-surface" : "bg-stone-100 text-stone-700 hover:bg-stone-200"}`}>{label}</Link>)}
        <Link href={qs({ open: open ? undefined : "1", page: undefined })} className={`rounded-full px-3 py-1 ${open ? "bg-ink text-surface" : "bg-stone-100 text-stone-700 hover:bg-stone-200"}`}>Hanya yang perlu tindakan</Link>
        <Link href={qs({ proof: proof === "NONE" ? undefined : "NONE", page: undefined })} className={`rounded-full px-3 py-1 ${proof === "NONE" ? "bg-ink text-surface" : "bg-stone-100 text-stone-700 hover:bg-stone-200"}`}>Rekening belum terbukti</Link>
        <Link href={qs({ proof: proof === "SETTLEMENT" ? undefined : "SETTLEMENT", page: undefined })} data-testid="filter-settlement" className={`rounded-full px-3 py-1 ${proof === "SETTLEMENT" ? "bg-ink text-surface" : "bg-stone-100 text-stone-700 hover:bg-stone-200"}`}>Web belum terbukti (settlement)</Link>
        <Link href={qs({ reviewed: reviewed ? undefined : "1", open: undefined, page: undefined })} data-testid="filter-reviewed" className={`rounded-full px-3 py-1 ${reviewed ? "bg-ink text-surface" : "bg-stone-100 text-stone-700 hover:bg-stone-200"}`}>Sudah ditinjau (data uji)</Link>
      </nav>
      <p className="mb-3 text-xs text-muted" data-testid="view-explainer">
        {reviewed
          ? "Tampilan “Sudah ditinjau”: transaksi yang dinyatakan data uji oleh Finance Manager/Administrator. Pembayaran dan pembaliknya tetap tersimpan apa adanya; penandaan hanya menutup pemeriksaan."
          : "“Semua” menampilkan juga transaksi yang sudah ditinjau (bertanda “Data uji”); “Hanya yang perlu tindakan” menyembunyikannya, dan “Sudah ditinjau (data uji)” hanya menampilkannya."}
      </p>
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
                    {it.testData.state === "REVIEWED" && <Badge tone="green"><span data-testid="badge-test-data">Data uji — sudah diperiksa</span></Badge>}
                    {it.testData.state === "STALE" && <Badge tone="red"><span data-testid="badge-test-data-stale">Penandaan data uji tidak berlaku lagi</span></Badge>}
                    {it.testData.state === "REOPENED" && <Badge tone="gray"><span data-testid="badge-test-data-reopened">Penandaan data uji dibuka kembali</span></Badge>}
                    {canAct && it.open.includes("NO_ACCOUNT") && it.testData.state !== "STALE" && <AllocateButton item={it} accounts={accounts.map((a) => ({ id: a.id, name: a.name }))} />}
                    {canAct && it.testData.eligibility.eligible && (it.testData.state === "NONE" || it.testData.state === "REOPENED") && <TestDataButton item={it} />}
                    {canAct && (it.testData.state === "REVIEWED" || it.testData.state === "STALE") && <ReopenTestDataButton item={it} />}
                    {canAct && it.accountId && it.accountProof === "NONE" && <ConfirmCheckButton paymentId={it.paymentId} kind="CONFIRM_ACCOUNT" />}
                    {canAct && it.open.includes("OPENING") && it.accountId && it.flags.includes("BEFORE_OPENING") && <ConfirmCheckButton paymentId={it.paymentId} kind="CONFIRM_IN_OPENING" />}
                    {canAct && it.open.includes("OPENING") && it.accountId && it.flags.includes("AT_OPENING") && <ConfirmCheckButton paymentId={it.paymentId} kind="CONFIRM_OPENING_EXCLUDES" />}
                    {canAct && it.open.includes("DUPLICATE") && <ConfirmCheckButton paymentId={it.paymentId} kind="CONFIRM_NOT_DUPLICATE" />}
                  </div>
                </div>
                <p className="text-xs text-muted">Akun: {it.accountName ?? "— (belum berakun)"} · bukti rekening: {it.accountProof === "BANK_MATCHED" ? "tercocok mutasi bank" : it.accountProof === "CONFIRMED" ? "dikonfirmasi Finance" : it.accountProof === "EXTERNAL" ? "terbukti: cocok dengan laporan settlement Midtrans" : it.accountProof === "EXTERNAL_PENDING" ? "belum terbukti (menunggu laporan settlement Midtrans)" : it.accountProof === "EXTERNAL_MISMATCH" ? "SELISIH dengan laporan settlement Midtrans (tinjau)" : it.accountProof === "NONE" ? "belum terbukti" : "—"}</p>
                <ul className="list-disc pl-5 text-xs">{it.notes.map((n, i) => <li key={i}>{n}</li>)}</ul>
                {it.testData.current && (
                  <p className="rounded-md border border-line bg-canvas p-2 text-xs" data-testid="test-data-current">
                    <strong>{it.testData.state === "STALE" ? "Penandaan data uji (tidak berlaku lagi)" : "Ditandai sebagai data uji"}</strong> oleh {it.testData.current.byName} pada {it.testData.current.at.slice(0, 16).replace("T", " ")} — alasan: “{it.testData.current.reason}”
                    <span className="block text-muted">Pembayaran tetap {it.accountId ? `berakun ${it.accountName}` : "tanpa akun"}{it.testData.reversal ? ` dan sudah dibalik ${it.testData.reversal.date} (${R(it.testData.reversal.amount)}, pembalik ${it.testData.reversal.hasAccount ? "berakun" : "tanpa akun"})` : ""}; tidak ada angka pembukuan yang berubah.</span>
                  </p>
                )}
                {canAct && !it.accountId && it.testData.reversal && !it.testData.eligibility.eligible && (it.testData.state === "NONE" || it.testData.state === "REOPENED") && (
                  <details className="text-xs" data-testid="test-data-unmet"><summary className="cursor-pointer text-muted">Belum memenuhi syarat data uji ({it.testData.eligibility.checks.filter((c) => !c.ok).length} syarat)</summary>
                    <ul className="mt-1 list-disc pl-5">{it.testData.eligibility.checks.filter((c) => !c.ok).map((c) => <li key={c.code}>{c.label} — {c.detail}</li>)}</ul>
                  </details>
                )}
                {it.testData.decisions.length > 0 && (
                  <details className="text-xs" data-testid="test-data-history"><summary className="cursor-pointer text-muted">Riwayat penandaan data uji ({it.testData.decisions.length})</summary>
                    <ul className="mt-1 list-disc pl-5">{it.testData.decisions.map((d, i) => <li key={i}>{d.at.slice(0, 16).replace("T", " ")} — {d.byName}: {d.action === "MARK" ? "DITANDAI data uji" : "DIBUKA KEMBALI"} — “{d.reason}”</li>)}</ul>
                  </details>
                )}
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
