import type { Metadata } from "next";
import Link from "next/link";
import { z } from "zod";
import { requirePagePermission } from "@/server/auth/current";
import { listSettlementBatches, listSettlementMatches } from "@/server/services/integration-settlement";
import { Card, EmptyState, Notice, PageHeader } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Pagination } from "@/components/ui/pagination";
import { Table, TableWrap, Td, Th } from "@/components/ui/table";
import { FilterBar, FilterField, filterInput } from "@/components/filter-bar";
import { SettlementImportButton, SettlementReviewButton } from "@/components/integration-settlement";
import { SETTLEMENT_REASONS } from "@/lib/integration/settlement-match";
import { reviewKeyLabel } from "@/lib/integration/settlement-review";
import { STATUS_HELP, STATUS_LABEL, STATUS_TONE, ageLabel } from "@/lib/integration/settlement-labels";
import { buildQuery } from "@/lib/invoice-can";
import { formatRupiah } from "@/lib/finance/money";
import { formatDateShort, formatDateTime } from "@/lib/format";
import { cn } from "@/lib/cn";

export const metadata: Metadata = { title: "Pencocokan settlement" };
export const dynamic = "force-dynamic";

const R = (n: number) => formatRupiah(n, "PLAIN");
const one = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v) || undefined;
const TABS = ["BELUM_DICOCOKKAN", "SELISIH", "COCOK", "RIWAYAT"] as const;
type Tab = (typeof TABS)[number];
const PAGE_SIZE = 30;

export default async function IntegrationSettlementPage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const user = await requirePagePermission("integration:settlement");
  const sp = await searchParams;
  const tab: Tab = z.enum(TABS).catch("BELUM_DICOCOKKAN").parse(one(sp.tab) ?? "BELUM_DICOCOKKAN");
  const stale = tab === "BELUM_DICOCOKKAN" && one(sp.stale) === "1";
  const q = tab === "RIWAYAT" ? undefined : one(sp.q)?.slice(0, 100);
  // Saringan tinjauan (R7-E8, #121) hanya pada tab yang dapat ditinjau; tab status tetap menampilkan SEMUANYA bila tidak disaring.
  const review = tab === "BELUM_DICOCOKKAN" || tab === "SELISIH" ? z.enum(["belum", "sudah"]).optional().catch(undefined).parse(one(sp.review)) : undefined;
  const page = Math.max(1, Math.floor(Number(one(sp.page))) || 1);
  const [list, latest, history] = await Promise.all([
    listSettlementMatches(user, tab === "RIWAYAT" ? { pageSize: 1 } : { status: tab, staleOnly: stale || undefined, review, q, page, pageSize: PAGE_SIZE }),
    listSettlementBatches(user, { pageSize: 1 }), // impor terakhir + jumlah seluruh impor (hitungan tab)
    tab === "RIWAYAT" ? listSettlementBatches(user, { page, pageSize: 20 }) : Promise.resolve(null),
  ]);
  const s = list.summary;
  const st = tab === "RIWAYAT" ? null : tab; // tab status (null = riwayat impor)
  const href = (over: Record<string, string | number | undefined>) => `/integration-settlement${buildQuery({ tab, stale: stale ? "1" : undefined, review, q, ...over })}`;
  const tabHref = (t: Tab) => `/integration-settlement${buildQuery({ tab: t })}`;
  const counts: Record<Tab, number> = { BELUM_DICOCOKKAN: s.belumDicocokkan, SELISIH: s.selisih, COCOK: s.cocok, RIWAYAT: latest.total };
  const TAB_LABEL: Record<Tab, string> = { BELUM_DICOCOKKAN: "Belum dicocokkan", SELISIH: "Selisih", COCOK: "Cocok", RIWAYAT: "Riwayat impor" };
  const matchPageCount = Math.max(1, Math.ceil(list.filtered / PAGE_SIZE));
  const batchPageCount = Math.max(1, Math.ceil((history?.total ?? 0) / 20));
  const card = (label: string, value: number, to: string, testId: string, tone: "plain" | "warn" | "bad", sub?: { text: string; testId: string }) => (
    <Link href={to} className={cn("rounded-lg border bg-surface p-4 shadow-sm hover:bg-canvas/60", tone === "bad" && value > 0 ? "border-brand-300" : tone === "warn" && value > 0 ? "border-amber-400" : "border-line")}>
      <span className="block text-xs font-medium text-muted">{label}</span>
      <span className={cn("tabular mt-1 block text-2xl font-semibold", tone === "bad" && value > 0 && "text-brand-700", tone === "warn" && value > 0 && "text-amber-800")} data-testid={testId}>{value}</span>
      {sub && <span className="mt-0.5 block text-xs text-muted" data-testid={sub.testId}>{sub.text}</span>}
    </Link>
  );
  return (
    <div>
      <PageHeader title="Pencocokan settlement Midtrans"
        description="Pembayaran peserta dari web berstatus Belum dicocokkan sampai muncul di laporan settlement Midtrans. Impor laporan (CSV dari dashboard Midtrans) setiap hari kerja; nominal bruto harus sama persis. Pencocokan hanya bukti: tidak membuat jurnal."
        actions={<SettlementImportButton />} />
      <div className="mb-4 grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
        {card("Belum dicocokkan", s.belumDicocokkan, tabHref("BELUM_DICOCOKKAN"), "sum-belum", "plain")}
        {card(`Belum dicocokkan lebih dari ${s.staleDays} hari`, s.belumLebihDari2Hari, `/integration-settlement${buildQuery({ tab: "BELUM_DICOCOKKAN", stale: "1" })}`, "sum-stale", "warn",
          { text: `${s.belumLebihDari2HariBelumDitinjau} belum ditinjau (angka lonceng)`, testId: "sum-stale-unreviewed" })}
        {card("Selisih", s.selisih, tabHref("SELISIH"), "sum-selisih", "bad", { text: `${s.selisihBelumDitinjau} belum ditinjau (angka lonceng)`, testId: "sum-selisih-unreviewed" })}
        {card("Cocok (terbukti)", s.cocok, tabHref("COCOK"), "sum-cocok", "plain")}
      </div>
      <div className="mb-3 space-y-2">
        <p className="text-xs text-muted" data-testid="settlement-last-import">
          {latest.items[0] ? <>Laporan terakhir diimpor {formatDateTime(latest.items[0].importedAt)} oleh {latest.items[0].importedByName} ({latest.items[0].fileName}).</> : <>Belum pernah ada impor laporan settlement.</>}
        </p>
        {s.missingRows > 0 && (
          <Notice tone="warn"><span data-testid="settlement-missing">{s.missingRows} pembayaran web belum punya baris pencocokan (dicatat sebelum fitur ini ada); baris dibuat otomatis pada impor berikutnya. Sebelum itu pembayaran tersebut belum tampil di daftar di bawah.</span></Notice>
        )}
      </div>
      <nav className="mb-4 flex flex-wrap gap-2 text-sm" aria-label="Filter status pencocokan">
        {TABS.map((t) => (
          <Link key={t} href={tabHref(t)} data-testid={`tab-${t}`} aria-current={tab === t ? "page" : undefined}
            className={`rounded-full px-3 py-1 ${tab === t ? "bg-ink text-surface" : "bg-stone-100 text-stone-700 hover:bg-stone-200"}`}>
            {TAB_LABEL[t]} <span className="tabular opacity-80" data-testid={`count-${t}`}>({counts[t]})</span>
          </Link>
        ))}
      </nav>
      {history ? (
        <Card>
          {history.items.length === 0 ? (
            <EmptyState title="Belum ada impor" description="Klik Impor laporan settlement untuk mengunggah CSV dari dashboard Midtrans." />
          ) : (
            <TableWrap>
              <Table>
                <caption className="sr-only">Riwayat impor laporan settlement Midtrans, terbaru dahulu</caption>
                <thead><tr><Th>Waktu impor</Th><Th>Berkas</Th><Th>Oleh</Th><Th align="right">Baris sah</Th><Th align="right">Baru cocok</Th><Th align="right">Selisih</Th><Th align="right">Tak dikenal</Th><Th align="right">Dibalik</Th><Th align="right">Ditolak</Th></tr></thead>
                <tbody>
                  {history.items.map((b) => (
                    <tr key={b.id} className="hover:bg-canvas/60" data-testid="batch-row">
                      <Td className="whitespace-nowrap">{formatDateTime(b.importedAt)}</Td>
                      <Td className="max-w-xs"><Link href={`/integration-settlement/imports/${b.id}`} className="font-medium text-brand-700 underline" data-testid="batch-link">{b.fileName}</Link></Td>
                      <Td>{b.importedByName}</Td>
                      <Td align="right">{b.counts.rows}</Td><Td align="right">{b.counts.matched}</Td>
                      <Td align="right" className={b.counts.mismatch > 0 ? "font-medium text-brand-700" : ""}>{b.counts.mismatch}</Td>
                      <Td align="right">{b.counts.unknown}</Td>
                      <Td align="right" className={b.counts.changed > 0 ? "font-medium text-amber-800" : ""}>{b.counts.changed}</Td>
                      <Td align="right" className={b.counts.errors > 0 ? "font-medium text-brand-700" : ""}>{b.counts.errors}</Td>
                    </tr>
                  ))}
                </tbody>
              </Table>
            </TableWrap>
          )}
          <Pagination page={history.page} pageCount={batchPageCount} total={history.total} hrefFor={(p) => href({ page: p })} />
        </Card>
      ) : st ? (
        <>
          <div className="mb-3"><Notice tone="info"><strong>{STATUS_LABEL[st]}:</strong> {STATUS_HELP[st]}{tab === "BELUM_DICOCOKKAN" ? <> Umur dihitung sejak tanggal dibayar; lebih dari {s.staleDays} hari ditandai terlambat dan ikut lonceng harian.</> : null}{tab === "SELISIH" ? <> Status selisih berubah hanya oleh laporan berikutnya yang memuat bukti yang sah; selisih pencairan akibat biaya dibereskan Finance saat pencairan, bukan di sini.</> : null}{tab === "BELUM_DICOCOKKAN" || tab === "SELISIH" ? <> <strong>Tinjau</strong> memberi catatan tinjauan (alasan ≥ 5 karakter): pembayaran yang sudah ditinjau tetap tampil di sini dan tetap berstatus sama, tetapi tidak lagi dihitung di lonceng dan ringkasan harian — sampai laporan berikutnya mengubah alasan atau membalik keputusan.</> : null}</Notice></div>
          <FilterBar action="/integration-settlement" resetHref={`/integration-settlement?tab=${tab}`}>
            <input type="hidden" name="tab" value={tab} />
            {tab === "BELUM_DICOCOKKAN" && (
              <FilterField label="Umur">
                <select name="stale" defaultValue={stale ? "1" : ""} className={filterInput}>
                  <option value="">Semua yang belum dicocokkan</option>
                  <option value="1">Hanya yang lebih dari {s.staleDays} hari</option>
                </select>
              </FilterField>
            )}
            {(tab === "BELUM_DICOCOKKAN" || tab === "SELISIH") && (
              <FilterField label="Tinjauan">
                <select name="review" defaultValue={review ?? ""} className={filterInput} data-testid="filter-review">
                  <option value="">Semua</option>
                  <option value="belum">Belum ditinjau</option>
                  <option value="sudah">Sudah ditinjau</option>
                </select>
              </FilterField>
            )}
            <FilterField label="Order ID / ID transaksi / invoice / pelanggan"><input type="search" name="q" defaultValue={q} placeholder="Cari…" className={cn(filterInput, "w-64")} /></FilterField>
          </FilterBar>
          <Card>
            {list.items.length === 0 ? (
              <EmptyState title={q || stale ? "Tidak ada data pada filter ini" : tab === "BELUM_DICOCOKKAN" ? "Tidak ada pembayaran web yang menunggu pencocokan" : tab === "SELISIH" ? "Tidak ada selisih" : "Belum ada pembayaran yang cocok"}
                description={q || stale ? "Ubah filter atau kata kunci." : tab === "BELUM_DICOCOKKAN" ? "Pembayaran web baru muncul di sini sampai ditemukan di laporan settlement Midtrans." : tab === "SELISIH" ? "Pembayaran yang berbeda dari laporan Midtrans akan muncul di sini beserta alasannya." : "Impor laporan settlement agar pembayaran web yang cocok terbukti."} />
            ) : (
              <TableWrap>
                <Table>
                  <caption className="sr-only">Pembayaran web berstatus {STATUS_LABEL[st]} beserta umur sejak dibayar</caption>
                  <thead><tr><Th>Dibayar</Th><Th align="right">Umur</Th><Th>Invoice &amp; pelanggan</Th><Th>Midtrans</Th><Th align="right">Dicharge (bruto)</Th><Th>Status &amp; keterangan</Th></tr></thead>
                  <tbody>
                    {list.items.map((m) => (
                      <tr key={m.id} className="hover:bg-canvas/60" data-testid="match-row" data-status={m.status} data-order={m.midtransOrderId} data-stale={m.stale ? "1" : "0"}>
                        <Td className="whitespace-nowrap">{m.paidAt ? formatDateTime(m.paidAt) : "—"}</Td>
                        <Td align="right" className="whitespace-nowrap">
                          <span data-testid="match-age" data-days={m.ageDays ?? ""}>{ageLabel(m.ageDays)}</span>
                          {m.stale && <span className="mt-0.5 block"><Badge tone="amber">Terlambat</Badge></span>}
                        </Td>
                        <Td className="max-w-64">
                          <Link href={`/invoices/${m.invoiceId}`} className="font-medium text-brand-700 underline">Invoice {m.invoiceNumber ?? "—"}</Link>
                          <span className="block truncate text-xs text-muted">{m.customerName}</span>
                        </Td>
                        <Td className="max-w-56 text-xs">
                          <span className="block font-mono">{m.midtransOrderId}</span>
                          <span className="block truncate font-mono text-muted">{m.midtransTransactionId}</span>
                        </Td>
                        <Td align="right" className="whitespace-nowrap">
                          {R(m.expectedAmount)}
                          <span className="block text-xs text-muted">program {R(m.amount)}</span>
                        </Td>
                        <Td className="max-w-md">
                          <Badge tone={STATUS_TONE[m.status]}>{STATUS_LABEL[m.status]}</Badge>
                          {m.status === "COCOK" && (
                            <p className="mt-1 text-xs text-muted" data-testid="match-cocok-info">
                              Cocok {m.matchedAt ? formatDateTime(m.matchedAt) : ""}{m.settlementDate ? ` · settlement ${formatDateShort(m.settlementDate)}` : ""}{m.reportAmount !== null ? ` · laporan ${R(m.reportAmount)}` : ""}
                            </p>
                          )}
                          {m.status === "SELISIH" && (
                            <details className="mt-1 text-xs" open data-testid="match-selisih-detail">
                              <summary className="cursor-pointer font-medium">{m.reasonLabel ?? "Selisih"}</summary>
                              {m.reasonDetail && <p className="mt-1" data-testid="match-reason-detail">{m.reasonDetail}</p>}
                              <dl className="mt-1 grid grid-cols-[auto_1fr] gap-x-3 gap-y-0.5 text-muted">
                                <dt>Dicharge menurut web</dt><dd className="tabular text-ink">{R(m.expectedAmount)}</dd>
                                <dt>Nominal di laporan</dt><dd className="tabular text-ink">{m.reportAmount !== null ? R(m.reportAmount) : "—"}</dd>
                                {m.reportAmount !== null && <><dt>Selisih</dt><dd className="tabular text-ink">{R(m.reportAmount - m.expectedAmount)}</dd></>}
                                {m.settlementDate && <><dt>Tanggal settlement</dt><dd className="text-ink">{formatDateShort(m.settlementDate)}</dd></>}
                              </dl>
                              {m.reason && <p className="mt-1"><strong>Tindak lanjut:</strong> {SETTLEMENT_REASONS[m.reason].hint}</p>}
                            </details>
                          )}
                          {m.status === "BELUM_DICOCOKKAN" && <p className="mt-1 text-xs text-muted">{m.stale ? `Sudah lebih dari ${s.staleDays} hari belum muncul di laporan: periksa dashboard Midtrans.` : "Menunggu muncul di laporan settlement."}</p>}
                          {m.reviewable && m.reviewKey && (
                            <div className="mt-2 border-t border-line/70 pt-2 text-xs" data-testid="match-review" data-reviewed={m.reviewed ? "1" : "0"}>
                              {m.review ? (
                                <p data-testid="match-review-badge"><Badge tone="blue">Ditinjau</Badge>{" "}oleh {m.review.reviewedByName} pada {formatDateTime(m.review.reviewedAt)} &mdash; <span data-testid="match-review-reason">&ldquo;{m.review.reason}&rdquo;</span></p>
                              ) : (
                                <p data-testid="match-review-none"><Badge tone="amber">Belum ditinjau</Badge>{m.reviews.length > 0 && <span className="ml-1 text-muted">(catatan sebelumnya tidak berlaku lagi: keadaan pencocokan berubah)</span>}</p>
                              )}
                              <div className="mt-1.5 flex flex-wrap items-center gap-2">
                                <SettlementReviewButton paymentId={m.paymentId} reviewKey={m.reviewKey} reviewed={m.reviewed} stateLabel={reviewKeyLabel(m.reviewKey)} orderId={m.midtransOrderId}
                                  summary={`Invoice ${m.invoiceNumber ?? "—"} · ${m.customerName} · ${m.midtransOrderId} · ${R(m.expectedAmount)}`} />
                              </div>
                              {m.reviews.length > 0 && (
                                <details className="mt-1.5" data-testid="match-review-history">
                                  <summary className="cursor-pointer font-medium">Riwayat tinjauan ({m.reviews.length})</summary>
                                  <ol className="mt-1 space-y-1">
                                    {m.reviews.map((r) => (
                                      <li key={r.id} data-testid="match-review-entry" data-current={r.current ? "1" : "0"}>
                                        <span className="tabular text-muted">#{r.seq}</span> {formatDateTime(r.reviewedAt)} &middot; {r.reviewedByName} &middot; {r.reasonAtReviewLabel}: &ldquo;{r.reason}&rdquo;
                                        {r.current ? <span className="ml-1 font-medium">(berlaku)</span> : <span className="ml-1 text-muted">(tidak berlaku lagi{r.seq === m.reviews[0]!.seq ? ": keadaan berubah" : ": diganti catatan lebih baru"})</span>}
                                      </li>
                                    ))}
                                  </ol>
                                </details>
                              )}
                            </div>
                          )}
                        </Td>
                      </tr>
                    ))}
                  </tbody>
                </Table>
              </TableWrap>
            )}
            <Pagination page={list.page} pageCount={matchPageCount} total={list.filtered} hrefFor={(p) => href({ page: p })} />
          </Card>
        </>
      ) : null}
    </div>
  );
}
