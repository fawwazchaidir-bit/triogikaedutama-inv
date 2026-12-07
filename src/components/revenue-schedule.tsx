"use client";
import { useRouter } from "next/navigation";
import { useState } from "react";
import { Button } from "@/components/ui/button";
import { Card, CardHeader, Notice } from "@/components/ui/card";
import { Dialog } from "@/components/ui/dialog";
import { TextAreaField, TextField } from "@/components/ui/field";
import { Badge } from "@/components/ui/badge";
import { Table, TableWrap, Td, Th } from "@/components/ui/table";
import { useToast } from "@/components/ui/toast";
import { api, ApiClientError, errorMessage } from "@/lib/api-client";
import { formatRupiah } from "@/lib/finance/money";
import { formatDateShort, formatDateTime } from "@/lib/format";
import { programPeriodErrors } from "@/lib/accounting/accrual/program-period";
import type { RevenueScheduleDto, RevenueScheduleLineDto } from "@/lib/types";

const R = (n: number) => formatRupiah(n, "PLAIN");
const period = (l: { programStart: string | null; programEnd: string | null; recognition: string } | null) =>
  !l ? "—" : l.recognition === "AT_ISSUE" ? "Diakui saat terbit" : `${formatDateShort(l.programStart!)} – ${formatDateShort(l.programEnd!)}`;
const KIND: Record<RevenueScheduleLineDto["entries"][number]["kind"], string> = {
  ISSUE_RECOGNIZED: "Diakui saat terbit", RECOGNIZE: "Diakui", CREDIT_NOTE: "Nota kredit", CREDIT_NOTE_CANCEL: "Nota kredit dibatalkan (ditangguhkan kembali)", CANCEL: "Pembatalan",
};

/**
 * Panel "Jadwal pengakuan pendapatan" (buku akrual, WP-03): per baris — periode berlaku, porsi DPP, sudah diakui, sisa ditangguhkan,
 * segmen bulanan, dan riwayat perubahan jadwal. Angka berasal dari mesin buku akrual yang sama (src/lib/accounting/accrual/schedule.ts).
 */
export function RevenueSchedulePanel({ schedule, invoiceId, canReschedule }: { schedule: RevenueScheduleDto; invoiceId: string; canReschedule: boolean }) {
  const [open, setOpen] = useState<string | null>(null);
  const t = schedule.totals;
  const reschedulable = schedule.lines.filter((l) => l.current?.recognition === "PROGRAM");
  return (
    <Card>
      <CardHeader title="Jadwal pengakuan pendapatan"
        description={`Buku akrual: pendapatan diakui per hari selama pelaksanaan program, dibukukan per akhir bulan. Posisi per ${formatDateShort(schedule.asOf)}. Tidak tercetak di invoice.`}
        actions={canReschedule && reschedulable.length > 0 ? <RescheduleButton invoiceId={invoiceId} lines={reschedulable} from={schedule.rescheduleFrom} /> : undefined} />
      <div className="space-y-3 p-5" data-testid="revenue-schedule">
        {schedule.warnings.map((w) => <Notice key={w} tone="warn">{w}</Notice>)}
        <TableWrap>
          <Table>
            <thead><tr><Th>Baris</Th><Th>Periode berlaku</Th><Th align="right">Nilai (DPP)</Th><Th align="right">Sudah diakui</Th><Th align="right">Sisa ditangguhkan</Th><Th align="right">Rincian</Th></tr></thead>
            <tbody>
              {schedule.lines.map((l) => (
                <tr key={l.itemId}>
                  <Td>{l.lineNo}</Td>
                  <Td>{period(l.current)}{l.plans.length > 1 && <Badge tone="amber" className="ml-1">Diubah {l.plans.length - 1}×</Badge>}</Td>
                  <Td align="right">{R(l.dpp)}</Td>
                  <Td align="right">{R(l.recognized)}</Td>
                  <Td align="right" className="font-medium">{R(l.deferred)}</Td>
                  <Td align="right"><button type="button" className="text-sm underline" onClick={() => setOpen(open === l.itemId ? null : l.itemId)} aria-expanded={open === l.itemId}>{open === l.itemId ? "Tutup" : "Lihat"}</button></Td>
                </tr>
              ))}
              <tr className="font-semibold"><Td>Total</Td><Td>{t.reduced ? `Nota kredit/pembatalan ${R(t.reduced)}` : ""}</Td><Td align="right">{R(t.dpp)}</Td><Td align="right">{R(t.recognized)}</Td><Td align="right">{R(t.deferred)}</Td><Td /></tr>
            </tbody>
          </Table>
        </TableWrap>
        {schedule.lines.filter((l) => l.itemId === open).map((l) => (
          <div key={l.itemId} className="grid gap-4 rounded-md border border-line p-4 md:grid-cols-2" data-testid={`schedule-line-${l.lineNo}`}>
            <div>
              <p className="mb-2 text-sm font-semibold">Segmen baris {l.lineNo}</p>
              {l.entries.length === 0 ? <p className="text-sm text-muted">Belum ada segmen.</p> : (
                <ol className="space-y-1 text-sm">
                  {l.entries.map((e, k) => (
                    <li key={k} className="flex justify-between gap-3">
                      <span>{formatDateShort(e.date)} · {KIND[e.kind]}{!e.done && <span className="text-muted"> (terjadwal)</span>}</span>
                      <span className="tabular">{R(e.amount)}</span>
                    </li>
                  ))}
                </ol>
              )}
            </div>
            <div>
              <p className="mb-2 text-sm font-semibold">Riwayat jadwal</p>
              <ol className="space-y-2 text-sm">
                {l.plans.length === 0 && <li className="text-muted">Belum ada rencana pengakuan.</li>}
                {l.plans.map((p) => (
                  <li key={p.seq}>
                    <p>{p.seq === 1 ? "Saat terbit" : `Perubahan ke-${p.seq - 1}, berlaku ${formatDateShort(p.effectiveFrom)}`}: <strong>{period(p)}</strong></p>
                    <p className="text-xs text-muted">{formatDateTime(p.createdAt)} · {p.createdByName}{p.reason ? ` — ${p.reason}` : ""}</p>
                  </li>
                ))}
              </ol>
            </div>
          </div>
        ))}
      </div>
    </Card>
  );
}

/** Ubah jadwal program (Administrator/Finance Manager): periode baru per baris + satu alasan; hanya mengatur sisa yang belum diakui. */
function RescheduleButton({ invoiceId, lines, from }: { invoiceId: string; lines: RevenueScheduleLineDto[]; from: string }) {
  const router = useRouter();
  const toast = useToast();
  const init = () => Object.fromEntries(lines.map((l) => [l.itemId, { programStart: l.current!.programStart!, programEnd: l.current!.programEnd! }]));
  const [open, setOpen] = useState(false);
  const [values, setValues] = useState<Record<string, { programStart: string; programEnd: string }>>(init);
  const [reason, setReason] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [fe, setFe] = useState<Record<string, string>>({});
  const changed = lines.filter((l) => values[l.itemId]!.programStart !== l.current!.programStart || values[l.itemId]!.programEnd !== l.current!.programEnd);
  const set = (id: string, p: Partial<{ programStart: string; programEnd: string }>) => setValues((v) => ({ ...v, [id]: { ...v[id]!, ...p } }));

  async function submit() {
    setError(null); setFe({});
    const body = { reason, lines: changed.map((l) => ({ itemId: l.itemId, ...values[l.itemId]! })) };
    const local: Record<string, string> = {};
    body.lines.forEach((l, i) => { for (const [k, m] of Object.entries(programPeriodErrors(l))) local[`lines.${i}.${k}`] = m; });
    if (Object.keys(local).length) { setFe(local); setError("Periksa periode baru."); return; }
    setBusy(true);
    try {
      await api(`/api/invoices/${invoiceId}/schedule`, { body });
      toast.success("Jadwal program diperbarui.");
      setOpen(false); setReason("");
      router.refresh();
    } catch (e) {
      setError(errorMessage(e));
      if (e instanceof ApiClientError) setFe(e.fieldErrors);
    } finally { setBusy(false); }
  }
  const errFor = (itemId: string, k: "programStart" | "programEnd") => { const i = changed.findIndex((l) => l.itemId === itemId); return i < 0 ? undefined : fe[`lines.${i}.${k}`]; };
  return (
    <>
      <Button size="sm" onClick={() => { setValues(init()); setError(null); setFe({}); setOpen(true); }}>Ubah jadwal</Button>
      <Dialog open={open} onClose={() => !busy && setOpen(false)} size="lg" title="Ubah jadwal program"
        description={`Perubahan berlaku mulai ${formatDateShort(from)} dan hanya mengatur pendapatan yang BELUM diakui; jadwal lama tetap tersimpan di riwayat.`}
        footer={<><Button onClick={() => setOpen(false)} disabled={busy}>Batal</Button><Button variant="primary" loading={busy} disabled={changed.length === 0 || reason.trim().length < 5} onClick={() => void submit()}>Simpan jadwal baru</Button></>}>
        <div className="space-y-4">
          {error && <Notice tone="danger">{error}</Notice>}
          {lines.map((l) => (
            <div key={l.itemId} className="grid gap-3 sm:grid-cols-2">
              <p className="text-sm font-medium sm:col-span-2">Baris {l.lineNo} <span className="font-normal text-muted">— sekarang {period(l.current)}</span></p>
              <TextField label="Mulai" type="date" value={values[l.itemId]!.programStart} aria-label={`Mulai baru baris ${l.lineNo}`} onChange={(e) => set(l.itemId, { programStart: e.target.value })} error={errFor(l.itemId, "programStart")} />
              <TextField label="Selesai" type="date" value={values[l.itemId]!.programEnd} aria-label={`Selesai baru baris ${l.lineNo}`} onChange={(e) => set(l.itemId, { programEnd: e.target.value })} error={errFor(l.itemId, "programEnd")} />
            </div>
          ))}
          <TextAreaField label="Alasan perubahan" required rows={2} value={reason} onChange={(e) => setReason(e.target.value)} error={fe.reason} hint="Mis. program diundur atas permintaan klien (minimal 5 karakter)." />
        </div>
      </Dialog>
    </>
  );
}
