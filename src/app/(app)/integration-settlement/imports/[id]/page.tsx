import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { z } from "zod";
import { requirePagePermission } from "@/server/auth/current";
import { getSettlementBatch } from "@/server/services/integration-settlement";
import { AppError } from "@/server/errors";
import { Card, CardHeader, EmptyState, Notice, PageHeader } from "@/components/ui/card";
import { Pagination } from "@/components/ui/pagination";
import { SettlementRowsTable } from "@/components/integration-settlement";
import { OUTCOME_LABEL, OUTCOME_ORDER } from "@/lib/integration/settlement-labels";
import { ROLE_LABELS as COLUMN_LABELS, type SettlementColumnRole } from "@/lib/integration/settlement-csv";
import { buildQuery } from "@/lib/invoice-can";
import { formatDateTime } from "@/lib/format";

export const metadata: Metadata = { title: "Rincian impor settlement" };
export const dynamic = "force-dynamic";

const one = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v) || undefined;
const PAGE_SIZE = 100;

export default async function SettlementBatchPage({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const user = await requirePagePermission("integration:settlement");
  const { id } = await params;
  const sp = await searchParams;
  const outcome = z.enum(["COCOK", "SELISIH", "SUDAH_COCOK", "TAK_DIKENAL", "DUPLIKAT", "AMBIGU"]).optional().catch(undefined).parse(one(sp.outcome));
  const page = Math.max(1, Math.floor(Number(one(sp.page))) || 1);
  let d;
  try { d = await getSettlementBatch(user, id, { outcome, page, pageSize: PAGE_SIZE }); } catch (e) { if (e instanceof AppError && e.code === "NOT_FOUND") notFound(); throw e; }
  const b = d.batch, c = b.counts;
  const href = (over: Record<string, string | number | undefined>) => `/integration-settlement/imports/${b.id}${buildQuery({ outcome, ...over })}`;
  const mapped = Object.entries(b.mapping) as [SettlementColumnRole, string][];
  const errors = b.issues.filter((i) => i.severity === "ERROR");
  return (
    <div>
      <PageHeader title={`Impor ${b.fileName}`} description={`Diimpor ${formatDateTime(b.importedAt)} oleh ${b.importedByName}. Catatan impor bersifat tetap (tidak dapat diubah atau dihapus).`}
        actions={<Link href="/integration-settlement?tab=RIWAYAT" className="inline-flex h-10 items-center rounded-md border border-line bg-surface px-4 text-sm font-medium hover:bg-canvas">← Riwayat impor</Link>} />
      <Card className="mb-5">
        <CardHeader title="Ringkasan" description={`SHA-256 isi: ${b.fileSha256.slice(0, 16)}…`} />
        <dl className="grid grid-cols-2 gap-2 px-5 py-4 sm:grid-cols-3 lg:grid-cols-5">
          {([["Baris sah", c.rows], ["Baru cocok", c.matched], ["Selisih", c.mismatch], ["Tak dikenal (informasi)", c.unknown], ["Baris ditolak", c.errors], ["Status dibalik", c.changed], ["Sudah cocok", c.alreadyMatched], ["Baris kembar", c.duplicate], ["Ambigu", c.ambiguous]] as const).map(([label, v]) => (
            <div key={label} className="rounded-md border border-line px-3 py-2"><dt className="text-xs text-muted">{label}</dt><dd className="tabular text-lg font-semibold">{v}</dd></div>
          ))}
        </dl>
        <p className="px-5 pb-4 text-xs text-muted">Kolom terdeteksi: {mapped.length === 0 ? "—" : mapped.map(([role, header]) => `${COLUMN_LABELS[role] ?? role} = “${header}”`).join(" · ")}</p>
        {errors.length > 0 && (
          <div className="px-5 pb-4">
            <Notice tone="warn"><p><strong>{errors.length} baris ditolak</strong> saat impor (tidak ikut dicocokkan):</p>
              <ul className="mt-1 list-disc pl-5 text-xs">{errors.slice(0, 10).map((i) => <li key={`${i.row}-${i.message}`}>Baris {i.row}: {i.message}</li>)}</ul></Notice>
          </div>
        )}
      </Card>
      <nav className="mb-4 flex flex-wrap gap-2 text-sm" aria-label="Filter hasil baris">
        <Link href={`/integration-settlement/imports/${b.id}`} aria-current={!outcome ? "page" : undefined} className={`rounded-full px-3 py-1 ${!outcome ? "bg-ink text-surface" : "bg-stone-100 text-stone-700 hover:bg-stone-200"}`}>Semua</Link>
        {OUTCOME_ORDER.map((o) => (
          <Link key={o} href={`/integration-settlement/imports/${b.id}${buildQuery({ outcome: o })}`} aria-current={outcome === o ? "page" : undefined} data-testid={`outcome-${o}`}
            className={`rounded-full px-3 py-1 ${outcome === o ? "bg-ink text-surface" : "bg-stone-100 text-stone-700 hover:bg-stone-200"}`}>{OUTCOME_LABEL[o]}</Link>
        ))}
      </nav>
      <Card>
        {d.rows.length === 0 ? <EmptyState title="Tidak ada baris pada filter ini" description="Pilih hasil lain atau tampilkan semua." /> : (
          <div className="p-4"><SettlementRowsTable rows={d.rows} caption={`Baris laporan pada impor ${b.fileName}`} /></div>
        )}
        <Pagination page={d.page} pageCount={Math.max(1, Math.ceil(d.filtered / PAGE_SIZE))} total={d.filtered} hrefFor={(p) => href({ page: p })} />
      </Card>
    </div>
  );
}
