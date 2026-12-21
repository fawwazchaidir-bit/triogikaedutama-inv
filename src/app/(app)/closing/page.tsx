import type { Metadata } from "next";
import Link from "next/link";
import { requirePagePermission } from "@/server/auth/current";
import { listPeriods } from "@/server/services/periods";
import { Card, CardHeader, EmptyState, Notice, PageHeader } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Table, TableWrap, Td, Th } from "@/components/ui/table";
import { BooksLockPanel } from "@/components/books-lock-panel";
import { ClosePeriodButton, FreezeAccrualButton, ReopenPeriodButton, ViewChecklistButton } from "@/components/closing-forms";
import { can } from "@/lib/permissions";
import { formatRupiah } from "@/lib/finance/money";
import { formatDateLong, formatDateShort } from "@/lib/format";
import type { PeriodDto } from "@/lib/accounting/periods";

export const metadata: Metadata = { title: "Tutup Buku" };
export const dynamic = "force-dynamic";

const R = (n: number) => formatRupiah(n, "PLAIN");
const STATE: Record<PeriodDto["state"], { label: string; tone: "green" | "gray" | "amber" | "blue" }> = {
  CLOSED: { label: "Ditutup", tone: "green" }, REOPENED: { label: "Dibuka kembali", tone: "amber" }, OPEN: { label: "Belum ditutup", tone: "gray" },
  CURRENT: { label: "Berjalan", tone: "blue" }, BEFORE_START: { label: "Sebelum pembukuan", tone: "gray" },
};

export default async function ClosingPage() {
  const user = await requirePagePermission("finance:view");
  const { periods, lockedThrough, lockConsistent, accrualStartDate, accrualLockedThrough, accrualOpeningLocked } = await listPeriods(user);
  const canLock = can(user.role, "books:lock");
  const tampered = periods.filter((p) => p.verified === false);
  const accrualTampered = periods.filter((p) => p.accrual?.verified === false);
  const hasAccrual = accrualStartDate !== null;
  return (
    <div>
      <PageHeader title="Tutup Buku" description="Tutup bulan satu per satu secara berurutan setelah pembukuannya final. Penutupan menyimpan foto neraca saldo + hash dan mengunci transaksi bertanggal sampai akhir bulan itu." />
      {hasAccrual ? (
        <div className="mb-4" data-testid="accrual-lock-panel">
          <Notice tone={accrualLockedThrough ? "info" : "warn"}>
            <strong>Buku akrual</strong> dimulai {formatDateLong(accrualStartDate)}.{" "}
            {accrualLockedThrough ? <>Dibekukan sampai <strong>{formatDateLong(accrualLockedThrough)}</strong>: jadwal program, nota kredit, tagihan pemasok, jadwal prabayar, dan jurnal akrual bertanggal sampai tanggal itu ditolak; perubahan jadwal berlaku mulai hari berikutnya.</> : "Belum ada bulan yang dibekukan."}{" "}
            {accrualOpeningLocked
              ? "Saldo awal akrual sudah dikunci: menutup bulan sekaligus membekukan buku akrualnya (satu tombol). Bulan yang buku kasnya sudah ditutup lebih dulu dibekukan lewat tombol “Bekukan buku akrual”."
              : <>Saldo awal akrual belum dikunci (<Link className="underline" href="/accruals/opening">Saldo Awal Akrual</Link>): bulan boleh ditutup buku kasnya dulu; buku akrualnya dibekukan setelah saldo awal dikunci.</>}
          </Notice>
        </div>
      ) : (
        <p className="-mt-2 mb-4 text-sm text-muted">Pembukaan buku akrual (setelah Desember 2026 ditutup): <Link className="underline" href="/accruals/opening">Saldo Awal Akrual</Link>.</p>
      )}
      <div className="mb-4"><BooksLockPanel lockedThrough={lockedThrough} /></div>
      {!lockConsistent && (
        <div className="mb-4"><Notice tone="danger">Tanggal kunci buku tidak sesuai dengan periode yang ditutup — kunci diubah di luar prosedur. Periksa audit log dan jalankan <code>npm run db:reconcile</code>.</Notice></div>
      )}
      {tampered.length > 0 && (
        <div className="mb-4"><Notice tone="danger">Foto penutupan {tampered.map((p) => p.label).join(", ")} TIDAK cocok dengan perhitungan ulang buku besar. Angka periode tertutup berubah di luar prosedur — periksa audit log dan jalankan <code>npm run db:reconcile</code>.</Notice></div>
      )}
      {accrualTampered.length > 0 && (
        <div className="mb-4"><Notice tone="danger">Foto buku akrual {accrualTampered.map((p) => p.label).join(", ")} TIDAK cocok dengan perhitungan ulang buku akrual. Angka periode akrual yang dibekukan berubah di luar prosedur — periksa audit log dan jalankan <code>npm run db:reconcile</code>.</Notice></div>
      )}
      <Card>
        <CardHeader title="Periode" description="Urut dari terbaru. Bulan baru dapat ditutup bila bulan sebelumnya sudah ditutup dan bulan itu telah berakhir." />
        {periods.length === 0 ? <EmptyState title="Belum ada periode" description="Tambahkan akun kas/bank beserta saldo awal di Pengaturan → Keuangan; periode dimulai dari bulan saldo awal paling awal." /> : (
          <TableWrap>
            <Table>
              <thead><tr><Th>Periode</Th><Th>Status</Th><Th align="right">Total aset</Th><Th align="right">Laba sebelum pajak</Th><Th>Penutupan</Th>{hasAccrual && <Th>Buku akrual</Th>}<Th align="right">Aksi</Th></tr></thead>
              <tbody>
                {periods.map((p) => {
                  const s = STATE[p.state];
                  return (
                    <tr key={p.key} data-testid="period-row" data-period={p.key} data-state={p.state}>
                      <Td className="font-medium">{p.label}</Td>
                      <Td>
                        <div className="flex flex-col items-start gap-1">
                          <Badge tone={s.tone}>{s.label}</Badge>
                          {p.verified !== null && (p.verified ? <Badge tone="green">Foto cocok</Badge> : <Badge tone="red">Foto berubah!</Badge>)}
                        </div>
                      </Td>
                      <Td align="right">{p.snapshot ? R(p.snapshot.assets) : "—"}</Td>
                      <Td align="right">{p.snapshot ? R(p.snapshot.profitBeforeTax) : "—"}</Td>
                      <Td className="max-w-64 text-xs text-ink-soft">
                        {p.state === "CLOSED" && <>
                          <p>{p.closedByName ?? "—"} · {p.closedAt ? formatDateShort(p.closedAt.slice(0, 10)) : "—"}</p>
                          {p.note && <p className="text-muted">{p.note}</p>}
                          {p.acknowledged.length > 0 && <p className="text-amber-700">Diakui: {p.acknowledged.map((a) => a.label).join("; ")}</p>}
                        </>}
                        {p.state === "REOPENED" && <p>Dibuka kembali{p.reopenedAt ? ` ${formatDateShort(p.reopenedAt.slice(0, 10))}` : ""}: {p.reopenReason}</p>}
                      </Td>
                      {hasAccrual && (
                        <Td className="max-w-56 text-xs text-ink-soft">
                          <div data-testid="accrual-cell" data-frozen={p.accrual ? String(p.accrual.frozen) : ""}>
                          {p.accrual === null ? <span className="text-muted">—</span> : p.accrual.frozen ? (
                            <div className="flex flex-col items-start gap-1">
                              <Badge tone="green">Buku akrual dibekukan</Badge>
                              {p.accrual.verified !== null && (p.accrual.verified ? <Badge tone="green">Foto akrual cocok</Badge> : <Badge tone="red">Foto akrual berubah!</Badge>)}
                              {p.accrual.snapshot && <p>Laba sebelum pajak (akrual): {R(p.accrual.snapshot.profitBeforeTax)}</p>}
                              <p>{p.accrual.source === "FREEZE" ? "Dibekukan menyusul" : "Bersama tutup buku"} · {p.accrual.frozenByName ?? "—"}{p.accrual.frozenAt ? ` · ${formatDateShort(p.accrual.frozenAt.slice(0, 10))}` : ""}</p>
                              {p.accrual.source === "FREEZE" && p.accrual.note && <p className="text-muted">{p.accrual.note}</p>}
                              {p.accrual.acknowledged.length > 0 && <p className="text-amber-700">Diakui: {p.accrual.acknowledged.map((x) => x.label).join("; ")}</p>}
                            </div>
                          ) : <Badge tone="gray">Belum dibekukan</Badge>}
                          </div>
                        </Td>
                      )}
                      <Td align="right">
                        <div className="flex justify-end gap-2">
                          {canLock && p.canClose && <ClosePeriodButton year={p.year} month={p.month} label={p.label} />}
                          {canLock && p.accrual?.canFreeze && <FreezeAccrualButton year={p.year} month={p.month} label={p.label} />}
                          {canLock && p.canReopen && <ReopenPeriodButton year={p.year} month={p.month} label={p.label} accrualFrozen={!!p.accrual?.frozen} />}
                          {!canLock && p.canClose && <ViewChecklistButton year={p.year} month={p.month} label={p.label} kind="close" />}
                          {!canLock && p.accrual?.canFreeze && <ViewChecklistButton year={p.year} month={p.month} label={p.label} kind="freeze" />}
                        </div>
                      </Td>
                    </tr>
                  );
                })}
              </tbody>
            </Table>
          </TableWrap>
        )}
      </Card>
    </div>
  );
}
