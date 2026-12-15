"use client";
import { useRouter } from "next/navigation";
import { useEffect, useState } from "react";
import { Button } from "@/components/ui/button";
import { Dialog } from "@/components/ui/dialog";
import { TextAreaField, TextField } from "@/components/ui/field";
import { MoneyInput } from "@/components/ui/money-input";
import { Notice } from "@/components/ui/card";
import { Table, TableWrap, Td, Th } from "@/components/ui/table";
import { useToast } from "@/components/ui/toast";
import { ApiClientError, api, errorMessage } from "@/lib/api-client";
import { ACCRUAL_MATERIALITY } from "@/lib/accounting/limits";
import { formatRupiah } from "@/lib/finance/money";
import { formatDateLong, formatDateShort } from "@/lib/format";
import type { CashEntryDto } from "@/lib/finance-types";
import type { PrepaidScheduleDto } from "@/server/services/prepaid";

const rp = (n: number) => formatRupiah(n, "PLAIN");
const KIND = { PREPAY: "Dicatat sebagai dibayar di muka", AMORTIZE: "Amortisasi (dibebankan)", ADJUST: "Penyesuaian nominal", REVERSE: "Entri dibalik — sisa dikembalikan" } as const;

/** Entri yang dapat diberi jadwal prabayar dari daftar (kelayakan akhir diperiksa server). */
export const prepaidEligible = (e: CashEntryDto) =>
  e.entryType === "ENTRY" && e.direction === "OUT" && e.counterType === "BEBAN" && (e.status === "PENDING" || e.status === "APPROVED") && !e.reversedByEntryId && !e.billLinked;

/**
 * Isian "Apakah pembayaran ini untuk manfaat lebih dari 1 bulan?" pada formulir pengeluaran (WP-08). Ditampilkan bila buku akrual aktif dan
 * nominal ≥ batas materialitas. `value.answer` "" = belum dijawab.
 */
export interface PrepaidAnswer { answer: "" | "yes" | "no"; coverageStart: string; coverageEnd: string; amount: number | null }
export const blankPrepaid = (): PrepaidAnswer => ({ answer: "", coverageStart: "", coverageEnd: "", amount: null });

export function PrepaidQuestion({ value, onChange, entryAmount, fe }: { value: PrepaidAnswer; onChange: (v: PrepaidAnswer) => void; entryAmount: number; fe: Record<string, string> }) {
  return (
    <fieldset className="rounded-md border border-line p-3 sm:col-span-2" data-testid="prepaid-question">
      <legend className="px-1 text-sm font-medium text-ink-soft">Apakah pembayaran ini untuk manfaat lebih dari 1 bulan?<span className="text-brand-600" aria-hidden> *</span></legend>
      <div className="flex flex-wrap gap-4 text-sm">
        <label className="flex items-center gap-2"><input type="radio" name="prepaid-answer" checked={value.answer === "no"} onChange={() => onChange({ ...value, answer: "no" })} />Tidak</label>
        <label className="flex items-center gap-2"><input type="radio" name="prepaid-answer" checked={value.answer === "yes"} onChange={() => onChange({ ...value, answer: "yes" })} />Ya (mis. sewa, asuransi, langganan tahunan)</label>
      </div>
      {fe.prepaid && <p role="alert" className="mt-1 text-xs font-medium text-brand-700">{fe.prepaid}</p>}
      {value.answer === "yes" && (
        <div className="mt-3 grid gap-3 sm:grid-cols-3">
          <TextField label="Awal manfaat" type="date" required value={value.coverageStart} onChange={(e) => onChange({ ...value, coverageStart: e.target.value })} error={fe.coverageStart} />
          <TextField label="Akhir manfaat" type="date" required value={value.coverageEnd} onChange={(e) => onChange({ ...value, coverageEnd: e.target.value })} error={fe.coverageEnd} />
          <MoneyInput label="Nominal dijadwalkan" value={value.amount} onChange={(v) => onChange({ ...value, amount: v })} error={fe.prepaidAmount}
            hint={`Kosong = seluruh ${rp(entryAmount)}`} />
          <p className="text-xs text-muted sm:col-span-3">Dibebankan bertahap per bulan sesuai hari manfaat (buku akrual). Buku kas tidak berubah. Jadwal ikut disetujui bersama pengeluaran.</p>
        </div>
      )}
    </fieldset>
  );
}

/** Dialog "Jadwal prabayar" per entri: versi jadwal, rencana amortisasi, dan isian isi/ubah jadwal. */
export function PrepaidDialog({ entry, onClose }: { entry: CashEntryDto; onClose: () => void }) {
  const router = useRouter();
  const toast = useToast();
  const [data, setData] = useState<PrepaidScheduleDto | null>(null);
  const [loadErr, setLoadErr] = useState<string | null>(null);
  const [form, setForm] = useState({ coverageStart: "", coverageEnd: "", amount: null as number | null, reason: "" });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [fe, setFe] = useState<Record<string, string>>({});

  const [reload, setReload] = useState(0);
  useEffect(() => {
    let live = true;
    api<PrepaidScheduleDto>(`/api/finance/entries/${entry.id}/prepaid`).then((d) => {
      if (!live) return;
      setData(d);
      const last = d.versions.at(-1);
      setForm({ coverageStart: last?.coverageStart ?? entry.entryDate, coverageEnd: last?.coverageEnd ?? "", amount: last?.amount ?? null, reason: "" });
    }).catch((e) => { if (live) setLoadErr(errorMessage(e)); });
    return () => { live = false; };
  }, [entry.id, entry.entryDate, reload]);

  const seq = data?.versions.length ?? 0;
  const amount = form.amount ?? entry.amount;
  async function save() {
    setBusy(true); setError(null); setFe({});
    try {
      const d = await api<PrepaidScheduleDto>(`/api/finance/entries/${entry.id}/prepaid`, {
        body: { coverageStart: form.coverageStart, coverageEnd: form.coverageEnd, amount: form.amount, reason: seq > 0 ? form.reason : null, expectedSeq: seq },
      });
      toast.success(seq === 0 ? "Jadwal prabayar disimpan." : "Jadwal prabayar diubah.");
      setData(d); router.refresh(); onClose();
    } catch (e) {
      const f = e instanceof ApiClientError ? e.fieldErrors : {};
      const shown = ["coverageStart", "coverageEnd", "prepaidAmount", "reason"];
      setFe(f); setError(Object.keys(f).some((k) => shown.includes(k)) ? null : errorMessage(e)); // galat kolom lain → tampilkan sebagai pesan umum
      if (e instanceof ApiClientError && e.details.reason === "PREPAID_CHANGED") setReload((n) => n + 1);
    } finally { setBusy(false); }
  }

  const footer = data?.canEdit
    ? <><Button onClick={onClose} disabled={busy}>Tutup</Button><Button variant="primary" loading={busy} disabled={seq > 0 && form.reason.trim().length < 5} onClick={() => void save()}>{seq === 0 ? "Simpan jadwal" : "Simpan perubahan"}</Button></>
    : <Button onClick={onClose}>Tutup</Button>;
  return (
    <Dialog open onClose={() => !busy && onClose()} title="Jadwal beban dibayar di muka" size="lg"
      description={`${entry.counterCode} ${entry.counterName} — ${entry.description}: ${rp(entry.amount)} tanggal ${formatDateLong(entry.entryDate)}. Hanya buku akrual; buku kas tidak berubah.`}
      footer={footer}>
      {loadErr && <Notice tone="danger">{loadErr}</Notice>}
      {!data && !loadErr && <p className="text-sm text-muted">Memuat…</p>}
      {data && (
        <div className="space-y-4" data-testid="prepaid-dialog">
          {data.blockedReason && <Notice tone="warn">{data.blockedReason}</Notice>}
          {data.versions.length > 0 && (
            <div>
              <h3 className="mb-1 text-sm font-semibold">Riwayat jadwal</h3>
              <TableWrap><Table>
                <thead><tr><Th>Urutan</Th><Th>Periode manfaat</Th><Th align="right">Nominal</Th><Th>Alasan</Th><Th>Oleh</Th></tr></thead>
                <tbody>{data.versions.map((v) => (
                  <tr key={v.seq}><Td>{v.seq}</Td><Td>{formatDateShort(v.coverageStart)} – {formatDateShort(v.coverageEnd)}</Td><Td align="right" className="tabular">{rp(v.amount)}</Td><Td>{v.reason ?? "—"}</Td><Td>{v.createdByName}</Td></tr>
                ))}</tbody>
              </Table></TableWrap>
            </div>
          )}
          {data.plan && (
            <div>
              <h3 className="mb-1 text-sm font-semibold">Rencana amortisasi (jadwal berlaku)</h3>
              <p className="mb-2 text-xs text-muted">Langsung dibebankan pada tanggal bayar: {rp(data.plan.expensedAtEntry)}. {entry.status === "APPROVED" ? `Sisa dibayar di muka hari ini: ${rp(data.plan.remainingToday)}.` : "Belum dibukukan sampai pengeluaran disetujui."}</p>
              <TableWrap><Table>
                <thead><tr><Th>Tanggal</Th><Th>Mutasi</Th><Th align="right">Nilai</Th><Th align="right">Sisa dibayar di muka</Th><Th>Status</Th></tr></thead>
                <tbody>{data.plan.segments.map((s, i) => (
                  <tr key={i}><Td>{formatDateShort(s.date)}</Td><Td>{KIND[s.kind]}</Td><Td align="right" className="tabular">{rp(s.amount)}</Td><Td align="right" className="tabular">{rp(s.remaining)}</Td><Td>{s.booked ? "Dibukukan" : "Terjadwal"}</Td></tr>
                ))}</tbody>
              </Table></TableWrap>
            </div>
          )}
          {data.canEdit && (
            <div className="grid gap-3 rounded-md border border-line p-3 sm:grid-cols-3">
              <h3 className="text-sm font-semibold sm:col-span-3">{seq === 0 ? "Isi jadwal" : "Ubah jadwal (menggantikan jadwal sebelumnya sejak tanggal bayar)"}</h3>
              <TextField label="Awal manfaat" type="date" required value={form.coverageStart} onChange={(e) => setForm({ ...form, coverageStart: e.target.value })} error={fe.coverageStart} />
              <TextField label="Akhir manfaat" type="date" required value={form.coverageEnd} onChange={(e) => setForm({ ...form, coverageEnd: e.target.value })} error={fe.coverageEnd}
                hint={seq > 0 ? "Hentikan jadwal: isi akhir yang lebih awal. Jadwal baru berlaku sejak tanggal bayar, jadi amortisasi bulan-bulan sebelumnya dihitung ulang." : undefined} />
              <MoneyInput label="Nominal dijadwalkan" value={form.amount} onChange={(v) => setForm({ ...form, amount: v })} error={fe.prepaidAmount} hint={`Kosong = seluruh ${rp(entry.amount)}`} />
              {amount < ACCRUAL_MATERIALITY && <div className="sm:col-span-3"><Notice tone="warn">Nominal di bawah batas materialitas ({rp(ACCRUAL_MATERIALITY)}): biasanya cukup dicatat sebagai beban biasa. Tetap boleh dijadwalkan.</Notice></div>}
              {seq > 0 && <TextAreaField label="Alasan perubahan" required rows={2} className="sm:col-span-3" value={form.reason} onChange={(e) => setForm({ ...form, reason: e.target.value })} error={fe.reason} hint="Minimal 5 karakter; tercatat di audit log." />}
              {entry.status === "APPROVED" && <p className="text-xs text-muted sm:col-span-3">Pengeluaran ini sudah berlaku: jadwal {seq === 0 ? "baru" : "perubahan"} langsung berlaku di buku akrual.</p>}
            </div>
          )}
          {error && <Notice tone="danger">{error}</Notice>}
        </div>
      )}
    </Dialog>
  );
}
