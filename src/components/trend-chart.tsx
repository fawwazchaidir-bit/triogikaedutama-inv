"use client";
import { useEffect, useId, useMemo, useRef, useState } from "react";
import { formatNumberId, formatRupiah } from "@/lib/finance/money";
import { monthLabel } from "@/lib/format";

/**
 * Grafik garis + area: Nilai invoice terbit vs pembayaran invoice (riwayat) per bulan; tabel menambah kolom "dihitung sebagai kas" menurut buku. Satu sumbu (tidak ada dual-axis); dua seri → legenda wajib.
 * Warna seri memakai token tema (`series-a` raspberry, `series-b` emas) sehingga kontras terjaga di tema terang & gelap; seluruh
 * garis bantu/teks juga token (tanpa hex tetap). Tooltip, fokus keyboard, dan tombol "Tampilkan tabel" menjamin nilai tak bergantung hover.
 */
export interface TrendPoint { month: string; invoiced: number; /** neto RIWAYAT pembayaran invoice (bukan angka buku kas) */ received: number; /** bagian yang dihitung sebagai kas di buku (opsional) */ cashCounted?: number }

const SERIES = [
  { key: "invoiced", label: "Invoice Terbit", cls: { stroke: "stroke-series-a", fill: "fill-series-a", bg: "bg-series-a" } },
  { key: "received", label: "Pembayaran Invoice (riwayat)", cls: { stroke: "stroke-series-b", fill: "fill-series-b", bg: "bg-series-b" } },
] as const;

/** WP-11 (#94): seri opsional ketiga — pendapatan diakui basis akrual per bulan (null = belum/tidak tersedia; boleh negatif). */
export interface AccrualTrendPoint { month: string; recognized: number | null }
const ACCRUAL_SERIES = { label: "Pendapatan Diakui (akrual)", cls: { stroke: "stroke-series-c", bg: "bg-series-c" } } as const;

/** Rentang sumbu dengan nilai negatif (hanya bila seri akrual punya nilai < 0): langkah dari `niceScale` atas lebar rentang. */
export function niceRange(minValue: number, maxValue: number): { bottom: number; top: number; ticks: number[] } {
  if (minValue >= 0) { const s = niceScale(maxValue); return { bottom: 0, top: s.top, ticks: s.ticks }; }
  const { ticks: t } = niceScale(maxValue - minValue);
  const step = t[1]! - t[0]!;
  const bottom = Math.floor(minValue / step) * step, top = Math.max(step, Math.ceil(Math.max(0, maxValue) / step) * step);
  return { bottom, top, ticks: Array.from({ length: Math.round((top - bottom) / step) + 1 }, (_, i) => bottom + i * step) };
}

const dec = (v: number) => String(+v.toFixed(1)).replace(".", ",");

/** Label sumbu ringkas gaya Indonesia: 0 · 500 Rb · 10 Jt · 1,5 M. */
export function compactRupiah(n: number): string {
  if (n < 0) return `−${compactRupiah(-n)}`; // WP-11: sumbu bisa negatif (seri akrual)
  if (n >= 1_000_000_000) return `${dec(n / 1_000_000_000)} M`;
  if (n >= 1_000_000) return `${dec(n / 1_000_000)} Jt`;
  if (n >= 1_000) return `${dec(n / 1_000)} Rb`;
  return String(n);
}

/** Skala "bulat": langkah 1/2/5 × 10^k (mis. 0 · 10 Jt · 20 Jt · 30 Jt) sehingga label sumbu mudah dibaca. */
export function niceScale(maxValue: number): { top: number; ticks: number[] } {
  if (maxValue <= 0) return { top: 4_000_000, ticks: [0, 1_000_000, 2_000_000, 3_000_000, 4_000_000] };
  const raw = maxValue / 4;
  const pow = 10 ** Math.floor(Math.log10(raw));
  const f = raw / pow;
  const step = (f <= 1 ? 1 : f <= 2 ? 2 : f <= 5 ? 5 : 10) * pow;
  const count = Math.ceil(maxValue / step);
  return { top: count * step, ticks: Array.from({ length: count + 1 }, (_, i) => i * step) };
}

export function TrendChart({ data, accrual }: { data: TrendPoint[]; accrual?: AccrualTrendPoint[] }) {
  const wrap = useRef<HTMLDivElement>(null);
  const gid = useId().replace(/:/g, "");
  const [width, setWidth] = useState(720);
  const [active, setActive] = useState<number | null>(null);
  const [table, setTable] = useState(false);

  useEffect(() => {
    const el = wrap.current;
    if (!el) return;
    const ro = new ResizeObserver(([e]) => e && setWidth(Math.max(300, Math.floor(e.contentRect.width))));
    ro.observe(el);
    return () => ro.disconnect();
  }, [table]);

  const H = 300;
  const m = { top: 14, right: 18, bottom: 40, left: 62 };
  const innerW = width - m.left - m.right;
  const innerH = H - m.top - m.bottom;
  const acc = useMemo(() => (accrual ? new Map(accrual.map((p) => [p.month, p.recognized])) : null), [accrual]);
  const accVals = useMemo(() => (acc ? data.map((d) => acc.get(d.month) ?? null) : []), [acc, data]);
  const { bottom: min, top: max, ticks } = useMemo(() => {
    const top = Math.max(0, ...data.flatMap((d) => [d.invoiced, d.received]), ...accVals.map((v) => v ?? 0));
    if (!acc) { const s = niceScale(top); return { bottom: 0, top: s.top, ticks: s.ticks }; }
    return niceRange(Math.min(0, ...accVals.map((v) => v ?? 0)), top);
  }, [data, acc, accVals]);
  const band = data.length ? innerW / data.length : innerW;
  const y = (v: number) => m.top + innerH - ((v - min) / (max - min)) * innerH;
  const x = (i: number) => m.left + band * i + band / 2;
  const showEvery = Math.ceil(data.length / Math.max(1, Math.floor(innerW / 74)));
  const hasData = data.some((d) => d.invoiced || d.received) || accVals.some((v) => v !== null && v !== 0);
  const base = y(0);

  const line = (k: "invoiced" | "received") => data.map((d, i) => `${i === 0 ? "M" : "L"}${x(i).toFixed(1)},${y(d[k]).toFixed(1)}`).join(" ");
  const area = (k: "invoiced" | "received") =>
    data.length < 2 ? "" : `${line(k)} L${x(data.length - 1).toFixed(1)},${base} L${x(0).toFixed(1)},${base} Z`;

  // Garis akrual terputus pada bulan null (sebelum buku akrual dimulai / sesudah hari ini).
  const accPath = acc ? accVals.map((v, i) => (v === null ? "" : `${i === 0 || accVals[i - 1] === null ? "M" : "L"}${x(i).toFixed(1)},${y(v).toFixed(1)}`)).join(" ").trim() : "";
  const a = active !== null ? data[active] : null;
  const tipLeft = active !== null ? Math.min(Math.max(x(active) - 95, 4), Math.max(4, width - 200)) : 0;

  return (
    <div>
      <div className="mb-3 flex flex-wrap items-center justify-between gap-3">
        <button type="button" onClick={() => setTable((t) => !t)} aria-pressed={table} className="rounded-md border border-line bg-surface px-2.5 py-1 text-xs font-medium text-ink-soft hover:bg-hover">
          {table ? "Tampilkan grafik" : "Tampilkan tabel"}
        </button>
        <ul className="flex flex-wrap items-center gap-x-6 gap-y-1 text-sm text-ink-soft" aria-label="Legenda">
          {SERIES.map((s) => (
            <li key={s.key} className="flex items-center gap-2">
              <span aria-hidden className="relative inline-flex w-6 items-center justify-center"><span className={`h-0.5 w-6 rounded ${s.cls.bg}`} /><span className={`absolute size-2 rounded-full ${s.cls.bg}`} /></span>
              {s.label}
            </li>
          ))}
          {acc && (
            <li className="flex items-center gap-2" data-testid="legend-accrual">
              <span aria-hidden className="relative inline-flex w-6 items-center justify-center"><span className={`h-0.5 w-6 rounded ${ACCRUAL_SERIES.cls.bg}`} /></span>
              {ACCRUAL_SERIES.label}
            </li>
          )}
        </ul>
      </div>

      {table ? (
        <div className="overflow-x-auto">
          <table className="w-full min-w-[560px] border-collapse text-sm">
            <caption className="sr-only">Nilai invoice terbit, pembayaran invoice (riwayat), dan bagian yang dihitung sebagai kas per bulan</caption>
            <thead>
              <tr className="border-b border-line text-left text-xs uppercase tracking-wide text-muted">
                <th scope="col" className="py-2 pr-4">Bulan</th>
                <th scope="col" className="py-2 pr-4 text-right">Invoice Terbit</th>
                <th scope="col" className="py-2 pr-4 text-right">Pembayaran Invoice (riwayat)</th>
                <th scope="col" className="py-2 text-right">Dihitung sebagai Kas (buku)</th>
                {acc && <th scope="col" className="py-2 pl-4 text-right">{ACCRUAL_SERIES.label}</th>}
              </tr>
            </thead>
            <tbody>
              {data.map((d) => (
                <tr key={d.month} className="border-b border-line/60">
                  <th scope="row" className="py-2 pr-4 text-left font-normal">{monthLabel(d.month)}</th>
                  <td className="tabular py-2 pr-4 text-right">{formatRupiah(d.invoiced, "PLAIN")}</td>
                  <td className="tabular py-2 pr-4 text-right">{formatRupiah(d.received, "PLAIN")}</td>
                  <td className="tabular py-2 text-right">{d.cashCounted === undefined ? "—" : formatRupiah(d.cashCounted, "PLAIN")}</td>
                  {acc && <td className="tabular py-2 pl-4 text-right">{(acc.get(d.month) ?? null) === null ? "—" : formatRupiah(acc.get(d.month)!, "PLAIN")}</td>}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : (
        // overflow-hidden + max-w-full: lebar awal 720 px (sebelum ResizeObserver) tidak boleh melebarkan halaman di ponsel.
        <div ref={wrap} className="relative w-full min-w-0 max-w-full overflow-hidden">
          <svg width={width} height={H} style={{ maxWidth: "100%" }} role="img" aria-label={`Grafik garis nilai invoice terbit dan pembayaran invoice (riwayat) per bulan, ${data.length} bulan${acc ? "; garis ketiga: pendapatan diakui basis akrual" : ""}`} onPointerLeave={() => setActive(null)}>
            <defs>
              {SERIES.map((s) => (
                <linearGradient key={s.key} id={`${gid}-${s.key}`} x1="0" y1="0" x2="0" y2="1">
                  <stop offset="0%" style={{ stopColor: s.key === "invoiced" ? "var(--color-series-a)" : "var(--color-series-b)" }} stopOpacity={0.28} />
                  <stop offset="100%" style={{ stopColor: s.key === "invoiced" ? "var(--color-series-a)" : "var(--color-series-b)" }} stopOpacity={0.02} />
                </linearGradient>
              ))}
            </defs>
            {ticks.map((t) => (
              <g key={t}>
                <line x1={m.left} x2={width - m.right} y1={y(t)} y2={y(t)} className="stroke-line" strokeWidth={1} strokeDasharray={t === 0 ? undefined : "3 4"} />
                <text x={m.left - 10} y={y(t) + 4} textAnchor="end" fontSize={12} className="fill-muted">{compactRupiah(t)}</text>
              </g>
            ))}
            {active !== null && <line x1={x(active)} x2={x(active)} y1={m.top} y2={base} className="stroke-muted" strokeOpacity={0.5} strokeWidth={1} />}
            {SERIES.map((s) => (
              <g key={s.key}>
                {data.length > 1 && <path d={area(s.key)} fill={`url(#${gid}-${s.key})`} />}
                {data.length > 1 && <path d={line(s.key)} fill="none" className={s.cls.stroke} strokeWidth={2.5} strokeLinejoin="round" strokeLinecap="round" />}
                {data.map((d, i) => (
                  <circle key={d.month} cx={x(i)} cy={y(d[s.key])} r={active === i ? 5.5 : 4} className={`fill-surface ${s.cls.stroke}`} strokeWidth={2.5} />
                ))}
              </g>
            ))}
            {acc && accPath && <path d={accPath} fill="none" className={ACCRUAL_SERIES.cls.stroke} strokeWidth={2.5} strokeDasharray="6 4" strokeLinejoin="round" strokeLinecap="round" data-testid="accrual-line" />}
            {acc && accVals.map((v, i) => v === null ? null : <circle key={`acc-${data[i]!.month}`} cx={x(i)} cy={y(v)} r={active === i ? 5 : 3.5} className={`fill-surface ${ACCRUAL_SERIES.cls.stroke}`} strokeWidth={2.5} />)}
            {data.map((d, i) => (
              <g key={d.month}>
                {i % showEvery === 0 && (
                  <text x={x(i)} y={H - 14} textAnchor="middle" fontSize={12} className="fill-muted">{monthLabel(d.month, true)}</text>
                )}
                {/* Area sentuh sebesar seluruh pita bulan (lebih besar dari tanda), juga fokus keyboard. */}
                <rect
                  x={m.left + band * i} y={m.top} width={band} height={innerH + 26} fill="transparent" tabIndex={0}
                  aria-label={`${monthLabel(d.month)}: nilai invoice ${formatRupiah(d.invoiced, "PLAIN")}, pembayaran invoice (riwayat) ${formatRupiah(d.received, "PLAIN")}${d.cashCounted === undefined ? "" : `, dihitung sebagai kas ${formatRupiah(d.cashCounted, "PLAIN")}`}${acc ? `, pendapatan diakui (akrual) ${accVals[i] === null ? "belum tersedia" : formatRupiah(accVals[i]!, "PLAIN")}` : ""}`}
                  onPointerEnter={() => setActive(i)} onPointerMove={() => setActive(i)} onFocus={() => setActive(i)} onBlur={() => setActive(null)}
                />
              </g>
            ))}
          </svg>
          {a && (
            <div role="status" className="pointer-events-none absolute top-2 z-10 w-[190px] rounded-lg border border-line bg-surface p-3 text-xs shadow-lg" style={{ left: tipLeft }}>
              <p className="mb-1.5 font-semibold text-ink">{monthLabel(a.month)}</p>
              {SERIES.map((s) => (
                <p key={s.key} className="flex items-center justify-between gap-2 py-0.5">
                  <span className="flex items-center gap-1.5 text-muted"><span aria-hidden className={`inline-block size-2 rounded-full ${s.cls.bg}`} />{s.label}</span>
                  <span className="tabular font-semibold text-ink">{formatNumberId(a[s.key])}</span>
                </p>
              ))}
              {acc && (
                <p className="flex items-center justify-between gap-2 py-0.5">
                  <span className="flex items-center gap-1.5 text-muted"><span aria-hidden className={`inline-block size-2 rounded-full ${ACCRUAL_SERIES.cls.bg}`} />Diakui (akrual)</span>
                  <span className="tabular font-semibold text-ink">{accVals[active!] === null ? "—" : formatNumberId(accVals[active!]!)}</span>
                </p>
              )}
            </div>
          )}
          {!hasData && <p className="pointer-events-none absolute inset-x-0 top-1/2 text-center text-sm text-muted">Belum ada data pada periode ini.</p>}
        </div>
      )}
    </div>
  );
}
