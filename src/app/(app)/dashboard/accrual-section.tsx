import { cache } from "react";
import Link from "next/link";
import { BookCheck, CalendarClock } from "lucide-react";
import type { Actor } from "@/server/actor";
import { getDashboardAccrual, type DashboardAccrual } from "@/server/services/dashboard-accrual";
import { Notice } from "@/components/ui/card";
import { TrendChart, type TrendPoint } from "@/components/trend-chart";
import { formatRupiah } from "@/lib/finance/money";
import { formatDateShort } from "@/lib/format";
import { contraNote } from "@/lib/accounting/accrual/dashboard";

/**
 * Keputusan #94 (WP-11): "Ringkasan buku akrual" — dua tile (Pendapatan diakui, Pendapatan diterima di muka) dan garis tren ketiga. Komponen
 * server async yang dibungkus <Suspense> di halaman: tile lama tampil lebih dulu. Satu pemuatan buku akrual per permintaan (`cache`).
 * Tile sengaja di section TERSENDIRI (section "Ringkasan keuangan" tetap tepat tiga tile; tanpa `kpi-extra`/`diff-link`).
 */
const load = cache((actor: Actor, raw: string, months: string) => getDashboardAccrual(actor, JSON.parse(raw) as unknown, months ? months.split(",") : []));
const R = (n: number) => formatRupiah(n, "PLAIN");

export interface AccrualArgs { actor: Actor; query: Record<string, string>; months: string[] }
const get = (a: AccrualArgs) => load(a.actor, JSON.stringify(a.query), a.months.join(","));

function Tile({ icon: Icon, label, value, hint, extra, href, testId }: { icon: typeof BookCheck; label: string; value: string; hint: string; extra?: string; href: string; testId: string }) {
  return (
    <Link href={href} data-testid={testId} className="group flex items-center gap-5 rounded-2xl border border-line bg-surface p-5 shadow-sm transition-colors hover:border-brand-200">
      <span aria-hidden className="flex size-16 shrink-0 items-center justify-center rounded-2xl bg-emerald-50 text-emerald-700"><Icon className="size-8" strokeWidth={1.75} /></span>
      <span className="min-w-0">
        <span className="block text-sm font-medium text-ink-soft">{label}</span>
        <span className="tabular mt-1 block truncate text-[1.65rem] font-extrabold leading-tight tracking-tight text-ink">{value}</span>
        <span className="mt-1 block text-xs text-muted">{hint}</span>
        {extra && <span className="mt-1 block text-xs text-muted">{extra}</span>}
      </span>
    </Link>
  );
}

function statusText(d: Exclude<DashboardAccrual, { status: "ok" } | { status: "inactive" }>): { tone: "info" | "danger"; text: string } {
  switch (d.status) {
    case "before-start": return { tone: "info", text: `Buku akrual dimulai ${formatDateShort(d.startDate)}; angka basis akrual sebelum tanggal itu tidak tersedia.` };
    case "future": return { tone: "info", text: "Belum ada data buku akrual untuk rentang ini." };
    case "filtered": return { tone: "info", text: "Angka buku akrual tidak tersedia saat filter pelanggan atau nomor invoice aktif (buku akrual disusun untuk seluruh perusahaan)." };
    case "error": return { tone: "danger", text: `Ringkasan buku akrual tidak dapat dimuat: ${d.message}` };
  }
}

export async function AccrualTiles(a: AccrualArgs) {
  const d = await get(a);
  if (d.status === "inactive") return null;
  if (d.status !== "ok") {
    const s = statusText(d);
    return <section aria-label="Ringkasan buku akrual" className="mb-5" data-testid="accrual-summary"><Notice tone={s.tone}>{s.text}</Notice></section>;
  }
  const period = `${formatDateShort(d.from)} – ${formatDateShort(d.to)}`;
  const q = (o: Record<string, string>) => new URLSearchParams({ basis: "accrual", ...o }).toString();
  return (
    <section aria-label="Ringkasan buku akrual" className="mb-5" data-testid="accrual-summary">
      {d.alert && <div className="mb-3"><Notice tone="warn">{d.alert}</Notice></div>}
      <div className="grid gap-4 md:grid-cols-2 xl:grid-cols-3">
        <Tile testId="accrual-recognized" icon={BookCheck} label="Pendapatan Diakui (Akrual)" value={R(d.recognized)} href={`/statements?${q({ type: "income-statement", from: d.from, to: d.to })}`}
          hint={`Buku akrual resmi · tanpa PPN · ${period}`}
          extra={[contraNote(d.contra, R), d.clamped ? `buku akrual dimulai ${formatDateShort(d.startDate)}` : ""].filter(Boolean).join(" · ") || undefined} />
        <Tile testId="accrual-deferred" icon={CalendarClock} label="Pendapatan Diterima di Muka" value={R(d.deferred)} href={`/statements?${q({ type: "deferred-revenue", to: d.to })}`}
          hint={`Sisa per ${formatDateShort(d.to)} · program belum terlaksana`} />
      </div>
    </section>
  );
}

/** Grafik tren dengan garis ketiga "diakui" (bila tersedia); selain itu grafik lama apa adanya. */
export async function AccrualTrend(a: AccrualArgs & { data: TrendPoint[] }) {
  const d = await get(a);
  return <TrendChart data={a.data} accrual={d.status === "ok" ? d.trend : undefined} />;
}
