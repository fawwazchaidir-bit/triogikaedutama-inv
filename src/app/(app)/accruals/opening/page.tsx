import type { Metadata } from "next";
import Link from "next/link";
import { requirePagePermission } from "@/server/auth/current";
import { getAccrualOpeningWizard, k9SopText, type InventoryLineDto } from "@/server/services/accrual-opening";
import { Card, CardHeader, EmptyState, Notice, PageHeader } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Table, TableWrap, Td, Th } from "@/components/ui/table";
import { InventoryEditButton, LockOpeningButton, OpeningImportButton, ReopenOpeningButton } from "@/components/accrual-opening-forms";
import { formatRupiah } from "@/lib/finance/money";
import { formatDateLong, formatDateShort } from "@/lib/format";
import { cn } from "@/lib/cn";

export const metadata: Metadata = { title: "Saldo Awal Akrual" };
export const dynamic = "force-dynamic";

const rp = (n: number) => formatRupiah(n, "PLAIN");
/** Saldo bersih (debit +) ditampilkan dengan sisi: D/K. */
const side = (net: number) => (net === 0 ? "0" : net > 0 ? `${rp(net)} D` : `${rp(-net)} K`);
const INV_FILTERS = { missing: "Tanpa periode", deferred: "Ditangguhkan per tanggal mulai", all: "Semua" } as const;
type InvFilter = keyof typeof INV_FILTERS;
const MAX_ROWS = 300;

function Section({ n, title, description, actions, children }: { n: number; title: string; description?: string; actions?: React.ReactNode; children: React.ReactNode }) {
  return (
    <Card className="mb-6">
      <CardHeader title={<span><span className="mr-2 text-muted">{n}.</span>{title}</span>} description={description} actions={actions} />
      <div className="px-5 py-4">{children}</div>
    </Card>
  );
}
const Total = ({ label, value, strong }: { label: string; value: React.ReactNode; strong?: boolean }) => (
  <p className={cn("flex justify-between gap-4 text-sm", strong && "font-semibold")}><span>{label}</span><span className="tabular">{value}</span></p>
);

/** Wizard saldo awal akrual (WP-09): pratinjau kapan saja; Staf hanya-baca; kunci butuh `accrual:open`. */
export default async function AccrualOpeningPage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const user = await requirePagePermission("finance:view");
  const sp = await searchParams;
  const invFilter: InvFilter = (["missing", "deferred", "all"] as const).find((f) => f === sp.inv) ?? "missing";
  const w = await getAccrualOpeningWizard(user);
  const S = w.startDate;

  if (w.unavailable || !S) {
    return (
      <div>
        <PageHeader title="Saldo Awal Akrual" />
        <Notice tone="warn">{w.unavailable ?? "Buku akrual belum diaktifkan."}</Notice>
      </div>
    );
  }
  const eve = w.eve!;
  const locked = !!w.lock;
  const canImport = w.can.prepare && !locked;
  const inv = w.inventory!;
  const invRows: InventoryLineDto[] = inv.lines.filter((l) => (invFilter === "missing" ? !l.plan : invFilter === "deferred" ? l.deferredAtStart > 0 : true));
  const hard = w.checks.filter((c) => !c.ok);

  return (
    <div>
      <PageHeader title="Saldo Awal Akrual"
        description={`Pembukaan buku akrual per ${formatDateLong(S)}: pindahan buku kas per ${formatDateLong(eve)} ditambah penyesuaian akrual. Buku kas tidak berubah.`}
        actions={w.can.prepare ? (locked ? <ReopenOpeningButton /> : (
          <LockOpeningButton previewHash={w.previewHash!} journals={w.subledgerJournals} disabled={!w.canLock} withoutPlan={inv.lines.filter((l) => l.group === "PRE" && !l.plan).length}
            none={{ bills: w.payables!.rows.length === 0, accrued: w.accrued!.rows.length === 0, prepaid: w.prepaid!.rows.length === 0 }} />
        )) : undefined} />

      <div className="mb-4 space-y-2" data-testid="opening-status">
        {locked ? (
          <Notice tone={w.lockVerified ? "success" : "danger"}>
            Saldo awal akrual <strong>terkunci</strong> sejak {formatDateShort(w.lock!.lockedAt.slice(0, 10))} oleh {w.lock!.lockedByName}. Hash foto <span className="font-mono">{w.lock!.snapshotHash.slice(0, 16)}…</span>{" "}
            {w.lockVerified ? "cocok dengan hitung ulang hari ini." : "TIDAK cocok dengan hitung ulang hari ini — periksa audit log dan hubungi Administrator."}
          </Notice>
        ) : (
          <Notice tone="info">
            <strong>Pratinjau</strong> — angka di bawah dihitung ulang setiap kali halaman dibuka. {hard.length === 0 ? "Semua syarat terpenuhi; saldo awal dapat dikunci." : `Tombol kunci aktif setelah ${hard.length} syarat di bagian 9 terpenuhi.`}
          </Notice>
        )}
        {!w.can.prepare && <Notice tone="info">Anda melihat wizard ini hanya-baca. Persiapan dan penguncian dilakukan Finance Manager/Administrator.</Notice>}
      </div>

      <Section n={1} title={`Pindahan buku kas per ${formatDateShort(eve)}`} description="Saldo akun neraca buku kas dipindahkan apa adanya; seluruh laba rugi sampai tanggal itu masuk 3-2100 Laba Ditahan.">
        <TableWrap><Table>
          <thead><tr><Th>Akun</Th><Th align="right">Saldo</Th></tr></thead>
          <tbody>
            {w.transfer!.rows.map((r) => <tr key={r.code}><Td mono>{r.code} <span className="font-sans">{r.name}</span></Td><Td align="right" className="tabular">{side(r.net)}</Td></tr>)}
            <tr><Td>Laba rugi buku kas s.d. {formatDateShort(eve)} → 3-2100</Td><Td align="right" className="tabular">{rp(w.transfer!.profitToEquity)}</Td></tr>
          </tbody>
        </Table></TableWrap>
      </Section>

      <Section n={2} title="Piutang usaha per invoice" description="Piutang = total invoice − pembayaran sebelum tanggal mulai, untuk invoice terbit sebelum tanggal mulai yang tidak batal sebelumnya. Saldo 1-1300 buku kas diganti saldo sub-buku ini.">
        <div className="mb-3 space-y-1">
          <Total label="Piutang menurut sub-buku invoice" value={rp(w.receivable!.total)} />
          <Total label="Saldo 1-1300 buku kas (dari jurnal manual)" value={side(w.receivable!.cashBookBalance)} />
          <Total label="Penyesuaian 1-1300" value={rp(w.receivable!.adjustment)} strong />
          <Total label="PPN keluaran belum dibayar (Cr 2-1210)" value={rp(w.receivable!.vatUnpaid)} />
        </div>
        {w.subledgerJournals.length > 0 && (
          <div className="mb-3" data-testid="subledger-journals">
            <Notice tone="warn">{w.subledgerJournals.length} jurnal manual kas menyentuh 1-1300/2-1100. Saldonya diganti saldo sub-buku; Finance Manager mengonfirmasi satu per satu saat mengunci. <span data-testid="k9-sop">{k9SopText(S)}</span></Notice>
            <TableWrap className="mt-2"><Table>
              <thead><tr><Th>Jurnal</Th><Th>Tanggal</Th><Th>Baris 1-1300 / 2-1100</Th></tr></thead>
              <tbody>{w.subledgerJournals.map((j) => (
                <tr key={j.sourceId}><Td>{j.label}</Td><Td>{formatDateShort(j.date)}</Td><Td className="text-xs">{j.lines.map((l) => `${l.code} ${l.debit ? `D ${rp(l.debit)}` : `K ${rp(l.credit)}`}`).join("; ")}</Td></tr>
              ))}</tbody>
            </Table></TableWrap>
          </div>
        )}
        <details><summary className="cursor-pointer text-sm text-muted">Rincian {w.receivable!.rows.length} invoice</summary>
          <TableWrap className="mt-2"><Table>
            <thead><tr><Th>Invoice</Th><Th>Pelanggan</Th><Th>Tanggal</Th><Th align="right">Total</Th><Th align="right">Dibayar</Th><Th align="right">Piutang</Th><Th align="right">PPN belum dibayar</Th></tr></thead>
            <tbody>{w.receivable!.rows.map((r) => (
              <tr key={r.invoiceId}><Td><Link className="underline" href={`/invoices/${r.invoiceId}`}>{r.number}</Link></Td><Td>{r.customer}</Td><Td>{formatDateShort(r.invoiceDate)}</Td>
                <Td align="right" className="tabular">{rp(r.total)}</Td><Td align="right" className="tabular">{rp(r.settled)}</Td><Td align="right" className="tabular">{rp(r.receivable)}</Td><Td align="right" className="tabular">{rp(r.vatUnpaid)}</Td></tr>
            ))}</tbody>
          </Table></TableWrap>
        </details>
      </Section>

      <Section n={3} title="Inventarisasi periode program"
        description={`Baris invoice sebelum ${formatDateShort(S)} yang programnya berlangsung pada/setelah tanggal itu, dan invoice ${formatDateShort(S)} dst. yang terbit tanpa periode. Baris sebelum tanggal mulai tanpa periode dianggap selesai di buku kas.`}
        actions={w.can.inventory && !locked ? <OpeningImportButton kind="programs" label="Impor G0-1" /> : undefined}>
        <div className="mb-3 space-y-1">
          <Total label="Pendapatan diterima di muka per tanggal mulai (Cr 2-1300)" value={rp(inv.deferredTotal)} strong />
          <Total label="Baris tanpa periode" value={inv.withoutPlan} />
        </div>
        <nav className="mb-2 flex gap-2 text-sm" aria-label="Saring inventarisasi">
          {(Object.keys(INV_FILTERS) as InvFilter[]).map((f) => (
            <Link key={f} href={`/accruals/opening?inv=${f}`} className={cn("rounded-md border border-line px-3 py-1", f === invFilter && "bg-canvas font-medium")}>{INV_FILTERS[f]}</Link>
          ))}
        </nav>
        {invRows.length === 0 ? <EmptyState title="Tidak ada baris" /> : (
          <TableWrap><Table>
            <thead><tr><Th>Invoice</Th><Th>Baris</Th><Th align="right">DPP</Th><Th>Periode program</Th><Th align="right">Ditangguhkan</Th><Th /></tr></thead>
            <tbody>{invRows.slice(0, MAX_ROWS).map((l) => (
              <tr key={l.itemId} data-testid="inventory-row">
                <Td><Link className="underline" href={`/invoices/${l.invoiceId}`}>{l.invoiceNumber}</Link><p className="text-xs text-muted">{l.customer} · {formatDateShort(l.invoiceDate)}{l.cancelDate ? ` · batal ${formatDateShort(l.cancelDate)}` : ""}</p></Td>
                <Td>{l.lineNo}. {l.description}</Td>
                <Td align="right" className="tabular">{rp(l.dpp)}</Td>
                <Td>{l.plan ? (l.plan.recognition === "PROGRAM" ? `${formatDateShort(l.plan.programStart!)} – ${formatDateShort(l.plan.programEnd!)}` : "Diakui saat terbit") : <Badge tone="amber">Belum diisi</Badge>}{l.plan && l.plan.seq > 1 ? <span className="ml-1 text-xs text-muted">(versi {l.plan.seq})</span> : null}</Td>
                <Td align="right" className="tabular">{rp(l.deferredAtStart)}</Td>
                <Td align="right">{l.editable ? <InventoryEditButton line={l} /> : null}</Td>
              </tr>
            ))}</tbody>
          </Table></TableWrap>
        )}
        {invRows.length > MAX_ROWS && <p className="mt-2 text-xs text-muted">Menampilkan {MAX_ROWS} dari {invRows.length} baris; gunakan impor G0-1 untuk mengisi sekaligus.</p>}
      </Section>

      <Section n={4} title="Uang muka pelanggan" description={`Pembayaran sebelum ${formatDateShort(S)} atas invoice bertanggal ${formatDateShort(S)} dst. (Cr 2-1310).`}>
        <Total label="Uang muka pelanggan" value={rp(w.advances!.total)} strong />
        <Total label="PPN yang sudah dibukukan buku kas (Dr 2-1210)" value={rp(w.advances!.vatBooked)} />
        {w.advances!.rows.length > 0 && (
          <TableWrap className="mt-2"><Table>
            <thead><tr><Th>Invoice</Th><Th>Pelanggan</Th><Th>Tanggal invoice</Th><Th align="right">Diterima</Th></tr></thead>
            <tbody>{w.advances!.rows.map((r) => <tr key={r.invoiceId}><Td><Link className="underline" href={`/invoices/${r.invoiceId}`}>{r.number}</Link></Td><Td>{r.customer}</Td><Td>{formatDateShort(r.invoiceDate)}</Td><Td align="right" className="tabular">{rp(r.settled)}</Td></tr>)}</tbody>
          </Table></TableWrap>
        )}
      </Section>

      <Section n={5} title="Tagihan pemasok pembuka (utang usaha)" description={`Tagihan bertanggal sebelum ${formatDateShort(S)} yang belum lunas per ${formatDateShort(eve)}. Saldo 2-1100 buku kas diganti sisa tagihan ini.`}
        actions={canImport ? <><OpeningImportButton kind="bills" label="Impor G0-3" /> <Link href="/bills" className="ml-2 text-sm underline">Tagihan Pemasok</Link></> : <Link href="/bills" className="text-sm underline">Tagihan Pemasok</Link>}>
        {w.payables!.pending > 0 && <div className="mb-2"><Notice tone="warn">{w.payables!.pending} tagihan pembuka menunggu persetujuan.</Notice></div>}
        <Total label="Sisa tagihan pembuka" value={rp(w.payables!.total)} strong />
        <Total label="Bagian PPN masukan (Dr 1-1410)" value={rp(w.payables!.vat)} />
        <Total label="Saldo 2-1100 buku kas" value={side(w.payables!.cashBookBalance)} />
        {w.payables!.rows.length > 0 && (
          <TableWrap className="mt-2"><Table>
            <thead><tr><Th>Tagihan</Th><Th>Pemasok</Th><Th>Tanggal</Th><Th align="right">Total</Th><Th align="right">Dibayar sebelum</Th><Th align="right">Sisa</Th></tr></thead>
            <tbody>{w.payables!.rows.map((r) => <tr key={r.billId}><Td><Link className="underline" href={`/bills/${r.billId}`}>{r.number}</Link><p className="text-xs text-muted">no. {r.billNumber}</p></Td><Td>{r.vendor}</Td><Td>{formatDateShort(r.billDate)}</Td><Td align="right" className="tabular">{rp(r.total)}</Td><Td align="right" className="tabular">{rp(r.paidBefore)}</Td><Td align="right" className="tabular">{rp(r.remaining)}</Td></tr>)}</tbody>
          </Table></TableWrap>
        )}
      </Section>

      <Section n={6} title="Beban masih harus dibayar pembuka" description={`Jurnal akrual pembuka (Dr 3-2100 / Cr 2-1400), dibalik otomatis pada ${formatDateShort(S)}.`}
        actions={canImport ? <><OpeningImportButton kind="accrued" label="Impor G0-4" /> <Link href="/accruals?kind=OPENING" className="ml-2 text-sm underline">Jurnal pembuka</Link></> : undefined}>
        <Total label="Beban masih harus dibayar" value={rp(w.accrued!.total)} strong />
        {w.accrued!.rows.length > 0 && (
          <TableWrap className="mt-2"><Table>
            <thead><tr><Th>Jurnal</Th><Th>Keterangan</Th><Th align="right">Nilai</Th></tr></thead>
            <tbody>{w.accrued!.rows.map((r) => <tr key={r.journalId}><Td>{r.label}</Td><Td>{r.description}</Td><Td align="right" className="tabular">{rp(r.amount)}</Td></tr>)}</tbody>
          </Table></TableWrap>
        )}
      </Section>

      <Section n={7} title="Beban dibayar di muka pembuka" description={`Jadwal prabayar pada pengeluaran sebelum ${formatDateShort(S)}: sisa yang belum teramortisasi (Dr 1-1500).`}
        actions={canImport ? <OpeningImportButton kind="prepaid" label="Impor G0-5" /> : undefined}>
        {w.prepaid!.pending > 0 && <div className="mb-2"><Notice tone="warn">{w.prepaid!.pending} pengeluaran berjadwal prabayar menunggu persetujuan.</Notice></div>}
        <Total label="Sisa beban dibayar di muka" value={rp(w.prepaid!.total)} strong />
        {w.prepaid!.rows.length > 0 && (
          <TableWrap className="mt-2"><Table>
            <thead><tr><Th>Tanggal bayar</Th><Th>Keterangan</Th><Th>Akun</Th><Th align="right">Dijadwalkan</Th><Th align="right">Teramortisasi</Th><Th align="right">Sisa</Th></tr></thead>
            <tbody>{w.prepaid!.rows.map((r) => <tr key={r.entryId}><Td>{formatDateShort(r.entryDate)}</Td><Td>{r.description}</Td><Td mono>{r.counterCode}</Td><Td align="right" className="tabular">{rp(r.amount)}</Td><Td align="right" className="tabular">{rp(r.amortizedBefore)}</Td><Td align="right" className="tabular">{rp(r.remaining)}</Td></tr>)}</tbody>
          </Table></TableWrap>
        )}
      </Section>

      <Section n={8} title="Ringkasan: neraca kas vs saldo awal akrual" description={`Neraca buku kas per ${formatDateShort(eve)} dibandingkan saldo awal akrual per ${formatDateShort(S)}. Ekuitas kas termasuk laba buku kas yang dipindah ke 3-2100.`}>
        <TableWrap><Table>
          <thead><tr><Th>Akun</Th><Th align="right">Buku kas</Th><Th align="right">Saldo awal akrual</Th><Th align="right">Selisih</Th></tr></thead>
          <tbody>{w.summary!.rows.map((r) => (
            <tr key={r.code} data-testid="summary-row"><Td mono>{r.code} <span className="font-sans">{r.name}</span></Td><Td align="right" className="tabular">{side(r.cash)}</Td><Td align="right" className="tabular">{side(r.accrual)}</Td><Td align="right" className="tabular">{side(r.difference)}</Td></tr>
          ))}</tbody>
        </Table></TableWrap>
        <h3 className="mb-1 mt-4 text-sm font-semibold">Selisih ekuitas (3-2100) per pos</h3>
        <div className="space-y-1" data-testid="equity-parts">
          {w.summary!.equityParts.map((p) => <Total key={p.part} label={p.label} value={rp(p.amount)} />)}
          <Total label="Jumlah penyesuaian ekuitas" value={rp(w.summary!.equityParts.reduce((s, p) => s + p.amount, 0))} strong />
        </div>
        <div className="mt-4 grid gap-2 sm:grid-cols-2 text-sm">
          <div><p className="font-medium">Neraca kas {formatDateShort(eve)}</p><Total label="Aset" value={rp(w.summary!.cash.assets)} /><Total label="Liabilitas" value={rp(w.summary!.cash.liabilities)} /><Total label="Ekuitas" value={rp(w.summary!.cash.equity)} /></div>
          <div><p className="font-medium">Saldo awal akrual {formatDateShort(S)} {w.summary!.accrual.balanced ? <Badge tone="green">Seimbang</Badge> : <Badge tone="red">Tidak seimbang</Badge>}</p><Total label="Aset" value={rp(w.summary!.accrual.assets)} /><Total label="Liabilitas" value={rp(w.summary!.accrual.liabilities)} /><Total label="Ekuitas" value={rp(w.summary!.accrual.equity)} /></div>
        </div>
      </Section>

      <Section n={9} title="Syarat mengunci saldo awal" description="Semua WAJIB. Pernyataan Finance Manager (jurnal manual, inventarisasi lengkap, bagian kosong) diisi di dialog kunci.">
        <ul className="space-y-1 text-sm" data-testid="opening-checks">
          {w.checks.map((c) => (
            <li key={c.id} className="flex items-start gap-2" data-check={c.id} data-ok={c.ok}>
              <span aria-hidden className={c.ok ? "text-emerald-600" : "text-brand-700"}>{c.ok ? "✓" : "✗"}</span>
              <span><span className="font-medium">{c.label}</span> — <span className="text-muted">{c.detail}</span></span>
            </li>
          ))}
        </ul>
        {w.history.length > 0 && (
          <details className="mt-4"><summary className="cursor-pointer text-sm text-muted">Riwayat kunci ({w.history.length})</summary>
            <ul className="mt-2 space-y-1 text-sm">{w.history.map((h) => (
              <li key={h.id}>Dikunci {formatDateShort(h.lockedAt.slice(0, 10))} oleh {h.lockedByName}: {h.reason}{h.reopenedAt ? ` · dibuka ${formatDateShort(h.reopenedAt.slice(0, 10))} oleh ${h.reopenedByName}: ${h.reopenReason}` : ""}</li>
            ))}</ul>
          </details>
        )}
      </Section>
    </div>
  );
}
