"use client";
import { CODE_ACCRUED_EXPENSE, CODE_ACCRUED_REVENUE, CODE_REVENUE_CONTRA } from "@/lib/accounting/accrual/accounts";
import { useRouter } from "next/navigation";
import { useState } from "react";
import { Plus, Trash2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { ConfirmDialog, Dialog } from "@/components/ui/dialog";
import { SelectField, TextAreaField, TextField } from "@/components/ui/field";
import { MoneyInput } from "@/components/ui/money-input";
import { Notice } from "@/components/ui/card";
import { useToast } from "@/components/ui/toast";
import { ApiClientError, api, errorMessage } from "@/lib/api-client";
import { formatRupiah } from "@/lib/finance/money";
import { newRequestId } from "@/lib/request-id";
import { ACCRUAL_MATERIALITY } from "@/lib/accounting/limits";
import { ACCRUAL_JOURNAL_KIND_LABEL, AUTO_REVERSE_DEFAULT, autoReverseDate } from "@/lib/accounting/accrual/adjustments";
import type { AccrualJournalKind } from "@/lib/accounting/accrual/types";
import type { AccrualJournalDto, AccrualTemplateDto, SimilarAccrualJournalDto } from "@/server/services/accrual-journals";
import type { CoaAccountDto } from "@/lib/finance-types";

const today = () => new Date(Date.now() + 7 * 3_600_000).toISOString().slice(0, 10);
const MATERIALITY_TEXT = "Di bawah batas materialitas; boleh dicatat sebagai pengeluaran kas saat dibayar.";
interface Row { key: number; accountId: string; debit: number | null; credit: number | null; memo: string }
let k = 0;
const blank = (): Row => ({ key: ++k, accountId: "", debit: null, credit: null, memo: "" });
const ACCRUED_EXPENSE = CODE_ACCRUED_EXPENSE, ACCRUED_REVENUE = CODE_ACCRUED_REVENUE;
/** Akun penyesuaian (sama dengan pagar service/trigger): pendapatan/beban selain 4-1900, 1-1310, 2-1400. */
const adjustable = (a: CoaAccountDto) => a.code === ACCRUED_EXPENSE || a.code === ACCRUED_REVENUE || ((a.type === "PENDAPATAN" || a.type === "BEBAN") && a.code !== CODE_REVENUE_CONTRA);

export interface AccrualFormProps { accounts: CoaAccountDto[]; startDate: string; templates: AccrualTemplateDto[] }

/** Tombol + dialog jurnal penyesuaian akrual; `template` (opsional) mengisi formulir dari templat berulang. */
export function AccrualJournalCreate(props: AccrualFormProps & { template?: AccrualTemplateDto; month?: string; label?: string; size?: "sm" }) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <Button variant={props.template ? "secondary" : "primary"} size={props.size} onClick={() => setOpen(true)}><Plus className="size-4" />{props.label ?? "Catat jurnal akrual"}</Button>
      {open && <AccrualJournalDialog {...props} onClose={() => setOpen(false)} />}
    </>
  );
}

function initialRows(t: AccrualTemplateDto | undefined, accounts: CoaAccountDto[]): Row[] {
  if (!t) return [blank(), blank()];
  const exp = accounts.find((a) => a.code === ACCRUED_EXPENSE)?.id ?? "", rev = accounts.find((a) => a.code === ACCRUED_REVENUE)?.id ?? "";
  return t.kind === "ACCRUED_EXPENSE"
    ? [{ ...blank(), accountId: t.accountId, debit: t.estimatedAmount }, { ...blank(), accountId: exp, credit: t.estimatedAmount }]
    : [{ ...blank(), accountId: rev, debit: t.estimatedAmount }, { ...blank(), accountId: t.accountId, credit: t.estimatedAmount }];
}

/** Tanggal & nama bulan bawaan: bulan yang dipilih di daftar templat (akhir bulan itu, paling lambat hari ini), atau hari ini. */
function defaultDateFor(month: string | undefined, startDate: string): { date: string; monthLabel: string } {
  const t = today();
  let d = t;
  if (month) {
    const y = Number(month.slice(0, 4)), m = Number(month.slice(5, 7));
    const eom = new Date(Date.UTC(y, m, 0)).toISOString().slice(0, 10);
    d = eom < t ? eom : t;
  }
  if (d < startDate) d = startDate;
  const ym = month ?? d.slice(0, 7), y = Number(ym.slice(0, 4)), m = Number(ym.slice(5, 7));
  return { date: d, monthLabel: new Date(Date.UTC(y, m - 1, 1)).toLocaleDateString("id-ID", { month: "long", year: "numeric", timeZone: "UTC" }) };
}

function AccrualJournalDialog({ accounts, startDate, templates, template, month, onClose }: AccrualFormProps & { template?: AccrualTemplateDto; month?: string; onClose: () => void }) {
  const initial = defaultDateFor(month, startDate);
  const router = useRouter();
  const toast = useToast();
  const [kind, setKind] = useState<AccrualJournalKind>(template?.kind ?? "ACCRUED_EXPENSE");
  const [autoReverse, setAutoReverse] = useState<boolean>(AUTO_REVERSE_DEFAULT[template?.kind ?? "ACCRUED_EXPENSE"]);
  const [date, setDate] = useState(initial.date);
  const [description, setDescription] = useState(template ? `${template.name} ${initial.monthLabel}` : "");
  const [reference, setReference] = useState("");
  const [templateId, setTemplateId] = useState<string>(template?.id ?? "");
  const [rows, setRows] = useState<Row[]>(() => initialRows(template, accounts));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [fe, setFe] = useState<Record<string, string>>({});
  const [reqKey, setReqKey] = useState<string>(() => newRequestId());
  const [similar, setSimilar] = useState<SimilarAccrualJournalDto | null>(null);
  const [confirmDup, setConfirmDup] = useState(false);
  const [dupReason, setDupReason] = useState("");
  const [netErr, setNetErr] = useState(false);
  const [checking, setChecking] = useState(false);
  const fresh = () => { setReqKey(newRequestId()); setSimilar(null); setConfirmDup(false); setDupReason(""); setNetErr(false); };
  const usable = accounts.filter((a) => a.isActive && adjustable(a));
  const totalDebit = rows.reduce((s, r) => s + (r.debit ?? 0), 0);
  const totalCredit = rows.reduce((s, r) => s + (r.credit ?? 0), 0);
  const diff = totalDebit - totalCredit;
  const set = (key: number, patch: Partial<Row>) => { setRows((rs) => rs.map((r) => (r.key === key ? { ...r, ...patch } : r))); fresh(); };
  const effDate = kind === "OPENING" ? startDate : date;
  const kindTemplates = templates.filter((t) => t.active && t.kind === kind);
  const changeKind = (v: AccrualJournalKind) => { setKind(v); setAutoReverse(AUTO_REVERSE_DEFAULT[v]); setTemplateId(""); fresh(); };
  const pickTemplate = (id: string) => {
    setTemplateId(id); fresh();
    const t = templates.find((x) => x.id === id);
    if (t) { setRows(initialRows(t, accounts)); if (!description) setDescription(t.name); }
  };

  async function submit(confirm = false) {
    setBusy(true); setError(null); setFe({}); setNetErr(false);
    try {
      const r = await api<AccrualJournalDto & { replayed?: boolean }>("/api/finance/accrual-journals", { body: {
        requestKey: reqKey, kind, ...(kind === "OPENING" ? {} : { journalDate: date, autoReverse }), description, reference,
        ...(templateId ? { templateId } : {}),
        lines: rows.filter((r) => r.accountId || r.debit || r.credit).map((r) => ({ accountId: r.accountId, debit: r.debit ?? 0, credit: r.credit ?? 0, memo: r.memo })),
        ...(confirm ? { confirmDuplicate: true, duplicateReason: dupReason } : {}),
      } });
      toast.success(r.replayed ? `Jurnal ${r.number} sudah tercatat sebelumnya (pengiriman ulang diabaikan).` : `Jurnal akrual ${r.number} dicatat.`); onClose(); router.refresh();
    } catch (e) {
      if (e instanceof ApiClientError && e.code === "DUPLICATE_SUSPECTED" && e.details.reason === "SIMILAR_JOURNAL") { setSimilar(e.details.similar as SimilarAccrualJournalDto); setConfirmDup(false); setDupReason(""); setError(null); return; }
      const f = e instanceof ApiClientError ? e.fieldErrors : {};
      setFe(f);
      if (e instanceof ApiClientError && (e.status === 0 || e.status >= 500)) setNetErr(true);
      setError(Object.keys(f).length ? null : errorMessage(e));
    } finally { setBusy(false); }
  }
  async function checkStatus() {
    setChecking(true);
    try {
      const j = await api<AccrualJournalDto | null>(`/api/finance/accrual-journals/request/${reqKey}`);
      if (j) { toast.success(`Jurnal ${j.number} sudah tersimpan.`); onClose(); router.refresh(); } else { setError("Belum tersimpan. Aman untuk menekan Simpan lagi (ID yang sama dipakai)."); }
    } catch (e) { setError(errorMessage(e)); } finally { setChecking(false); }
  }

  const kindHint: Record<AccrualJournalKind, string> = {
    ACCRUED_EXPENSE: `Dr beban / Cr ${ACCRUED_EXPENSE}`,
    ACCRUED_REVENUE: `Dr ${ACCRUED_REVENUE} / Cr pendapatan`,
    OPENING: `Dr beban / Cr ${ACCRUED_EXPENSE}, bertanggal ${startDate}; dibalik otomatis pada tanggal yang sama`,
    OTHER: "Hanya akun pendapatan/beban, 1-1310, 2-1400",
  };
  return (
    <Dialog open onClose={() => !busy && onClose()} title="Catat jurnal penyesuaian akrual" size="xl"
      description="Hanya memengaruhi buku akrual (buku kas tidak berubah). Debit harus sama dengan kredit. Setelah dicatat jurnal tidak dapat diubah (koreksi lewat pembalikan)."
      footer={<><Button onClick={onClose} disabled={busy}>Batal</Button>{similar && confirmDup
        ? <Button variant="primary" loading={busy} disabled={dupReason.trim().length < 5} onClick={() => void submit(true)}>Simpan sebagai jurnal terpisah</Button>
        : <Button variant="primary" loading={busy} disabled={diff !== 0 || totalDebit === 0 || !!similar} onClick={() => void submit()}>Simpan jurnal</Button>}</>}>
      <div className="space-y-4">
        {error && !similar && (
          <Notice tone="danger">
            {error}
            {netErr && <span className="mt-2 flex flex-wrap items-center gap-2"><span>Jurnal mungkin sudah tersimpan. Klik Simpan lagi (aman) atau</span><Button size="sm" loading={checking} onClick={() => void checkStatus()}>Periksa status</Button></span>}
          </Notice>
        )}
        {similar && (
          <div className="space-y-3" data-testid="accrual-similar">
            <Notice tone="warn">
              <p className="font-semibold">{similar.matchedBy === "TEMPLAT_SUDAH_DICATAT" ? "Templat ini sudah dicatat bulan ini" : similar.matchedBy === "SALDO_AWAL_AKUN_SAMA" ? "Beban pembuka akun ini sudah dicatat" : similar.matchedBy === "REFERENSI_SAMA" ? "Nomor referensi ini sudah dipakai" : "Jurnal dengan isi yang sama sudah tercatat"}</p>
              <p className="mt-1">{similar.number} · {similar.journalDate} · {formatRupiah(similar.total, "PLAIN")} — {similar.description}, dicatat oleh {similar.createdByName}.</p>
              <div className="mt-2 flex flex-wrap gap-2">
                {!confirmDup && <Button size="sm" onClick={() => setConfirmDup(true)}>Tetap catat sebagai jurnal terpisah</Button>}
                <Button size="sm" onClick={fresh}>Ubah isian</Button>
              </div>
            </Notice>
            {confirmDup && <TextAreaField label="Alasan pencatatan terpisah" required rows={2} value={dupReason} onChange={(e) => setDupReason(e.target.value)} error={fe.duplicateReason} />}
          </div>
        )}
        <div className="grid gap-4 sm:grid-cols-3">
          <SelectField label="Jenis" value={kind} onChange={(e) => changeKind(e.target.value as AccrualJournalKind)} hint={kindHint[kind]}>
            {(["ACCRUED_EXPENSE", "ACCRUED_REVENUE", "OTHER", "OPENING"] as const).map((v) => <option key={v} value={v}>{ACCRUAL_JOURNAL_KIND_LABEL[v]}</option>)}
          </SelectField>
          <TextField label="Tanggal" type="date" required value={effDate} disabled={kind === "OPENING"} max={today()} min={startDate} onChange={(e) => { setDate(e.target.value); fresh(); }} error={fe.journalDate} />
          <TextField label="Referensi" value={reference} onChange={(e) => { setReference(e.target.value); fresh(); }} placeholder="Opsional" error={fe.reference} />
        </div>
        <div className="grid gap-4 sm:grid-cols-2">
          {kind !== "OPENING" && kind !== "OTHER" && kindTemplates.length > 0 && (
            <SelectField label="Templat berulang" value={templateId} onChange={(e) => pickTemplate(e.target.value)} error={fe.templateId}>
              <option value="">Tanpa templat</option>
              {kindTemplates.map((t) => <option key={t.id} value={t.id}>{t.name}</option>)}
            </SelectField>
          )}
          <label className="flex items-start gap-2 text-sm">
            <input type="checkbox" className="mt-1" checked={kind === "OPENING" ? true : autoReverse} disabled={kind === "OPENING"} onChange={(e) => { setAutoReverse(e.target.checked); fresh(); }} />
            <span>Balik otomatis {kind === "OPENING" ? `pada ${startDate}` : `pada ${autoReverseDate(effDate)}`}<span className="block text-xs text-muted">Biasanya ya untuk beban/pendapatan masih harus dibayar/diterima: dinetralkan saat kas/invoice dicatat bulan berikutnya.</span></span>
          </label>
        </div>
        <TextAreaField label="Keterangan" required rows={2} value={description} onChange={(e) => { setDescription(e.target.value); fresh(); }} error={fe.description} placeholder="mis. Gaji Desember 2026 dibayar Januari" />
        {fe.lines && <p role="alert" className="text-xs font-medium text-brand-700">{fe.lines}</p>}
        {totalDebit > 0 && totalDebit < ACCRUAL_MATERIALITY && <div data-testid="materiality-warning"><Notice tone="warn">{MATERIALITY_TEXT}</Notice></div>}
        <div className="overflow-x-auto">
          <table className="w-full min-w-[44rem] text-sm">
            <thead><tr className="text-left text-xs uppercase tracking-wide text-muted"><th className="py-1 pr-2">Akun</th><th className="py-1 pr-2 w-44">Debit</th><th className="py-1 pr-2 w-44">Kredit</th><th className="py-1 pr-2">Catatan</th><th className="w-8" /></tr></thead>
            <tbody>
              {rows.map((r, i) => (
                <tr key={r.key} className="align-top">
                  <td className="py-1 pr-2">
                    <select aria-label={`Akun baris ${i + 1}`} value={r.accountId} onChange={(e) => set(r.key, { accountId: e.target.value })} className="h-10 w-full rounded-md border border-line bg-surface px-2 text-sm">
                      <option value="">Pilih akun…</option>
                      {usable.map((a) => <option key={a.id} value={a.id}>{a.code} — {a.name}</option>)}
                    </select>
                    {fe[`lines.${i}.accountId`] && <p role="alert" className="mt-1 text-xs font-medium text-brand-700">{fe[`lines.${i}.accountId`]}</p>}
                    {fe[`lines.${i}`] && <p role="alert" className="mt-1 text-xs font-medium text-brand-700">{fe[`lines.${i}`]}</p>}
                  </td>
                  <td className="py-1 pr-2"><MoneyInput label={`Debit baris ${i + 1}`} className="[&>label]:sr-only" value={r.debit} onChange={(v) => set(r.key, { debit: v, ...(v ? { credit: null } : {}) })} /></td>
                  <td className="py-1 pr-2"><MoneyInput label={`Kredit baris ${i + 1}`} className="[&>label]:sr-only" value={r.credit} onChange={(v) => set(r.key, { credit: v, ...(v ? { debit: null } : {}) })} /></td>
                  <td className="py-1 pr-2"><input aria-label={`Catatan baris ${i + 1}`} value={r.memo} onChange={(e) => set(r.key, { memo: e.target.value })} className="h-10 w-full rounded-md border border-line bg-surface px-2 text-sm" placeholder="Opsional" /></td>
                  <td className="py-1"><button type="button" aria-label={`Hapus baris ${i + 1}`} disabled={rows.length <= 2} onClick={() => { setRows((rs) => rs.filter((x) => x.key !== r.key)); fresh(); }} className="rounded p-2 text-brand-700 hover:bg-brand-50 disabled:opacity-30"><Trash2 className="size-4" /></button></td>
                </tr>
              ))}
            </tbody>
            <tfoot>
              <tr className="border-t border-line font-semibold">
                <td className="py-2"><Button size="sm" onClick={() => { setRows((rs) => [...rs, blank()]); }}><Plus className="size-4" />Tambah baris</Button></td>
                <td className="tabular py-2 pr-2" aria-label="Total debit">{formatRupiah(totalDebit, "PLAIN")}</td>
                <td className="tabular py-2 pr-2" aria-label="Total kredit">{formatRupiah(totalCredit, "PLAIN")}</td>
                <td colSpan={2} className={diff === 0 && totalDebit > 0 ? "py-2 text-emerald-700" : "py-2 text-brand-700"} role="status">
                  {totalDebit === 0 ? "Isi nominal" : diff === 0 ? "Seimbang ✓" : `Selisih ${formatRupiah(Math.abs(diff), "PLAIN")} (${diff > 0 ? "debit lebih besar" : "kredit lebih besar"})`}
                </td>
              </tr>
            </tfoot>
          </table>
        </div>
      </div>
    </Dialog>
  );
}

export function AccrualJournalReverseButton({ id, label, opening }: { id: string; label: string; opening: boolean }) {
  const router = useRouter();
  const toast = useToast();
  const [open, setOpen] = useState(false);
  const [reason, setReason] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [fe, setFe] = useState<Record<string, string>>({});
  async function submit() {
    setBusy(true); setError(null); setFe({});
    try { await api(`/api/finance/accrual-journals/${id}/reverse`, { body: { reason } }); toast.success("Jurnal akrual dibalikkan."); setOpen(false); setReason(""); router.refresh(); }
    catch (e) { const f = e instanceof ApiClientError ? e.fieldErrors : {}; setFe(f); setError(Object.keys(f).length ? null : errorMessage(e)); } finally { setBusy(false); }
  }
  return (
    <>
      <Button size="sm" variant="danger" onClick={() => setOpen(true)}>Balikkan</Button>
      <ConfirmDialog open={open} onClose={() => !busy && setOpen(false)} onConfirm={() => void submit()} loading={busy} tone="danger" confirmLabel="Balikkan jurnal"
        title="Balikkan jurnal akrual?" description={`${label} — dibuat jurnal pembalik bertanggal ${opening ? "tanggal mulai buku akrual" : "hari ini"} (debit ↔ kredit) dan pembalik otomatisnya dibatalkan; jurnal asli tetap tercatat.`}>
        <div className="space-y-3">
          <TextAreaField label="Alasan pembalikan" required rows={3} value={reason} onChange={(e) => setReason(e.target.value)} error={fe.reason} />
          {error && <Notice tone="danger">{error}</Notice>}
        </div>
      </ConfirmDialog>
    </>
  );
}

/** Tambah / ubah templat berulang. */
export function AccrualTemplateButton({ accounts, template }: { accounts: CoaAccountDto[]; template?: AccrualTemplateDto }) {
  const router = useRouter();
  const toast = useToast();
  const [open, setOpen] = useState(false);
  const [kind, setKind] = useState<"ACCRUED_EXPENSE" | "ACCRUED_REVENUE">(template?.kind ?? "ACCRUED_EXPENSE");
  const [name, setName] = useState(template?.name ?? "");
  const [accountId, setAccountId] = useState(template?.accountId ?? "");
  const [amount, setAmount] = useState<number | null>(template?.estimatedAmount ?? null);
  const [description, setDescription] = useState(template?.description ?? "");
  const [active, setActive] = useState(template?.active ?? true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [fe, setFe] = useState<Record<string, string>>({});
  const options = accounts.filter((a) => a.isActive && (kind === "ACCRUED_EXPENSE" ? a.type === "BEBAN" : a.type === "PENDAPATAN" && a.code !== CODE_REVENUE_CONTRA));
  async function submit() {
    setBusy(true); setError(null); setFe({});
    try {
      if (template) await api(`/api/finance/accrual-templates/${template.id}`, { method: "PATCH", body: { expectedVersion: template.version, name, accountId, estimatedAmount: amount ?? 0, description, active } });
      else await api("/api/finance/accrual-templates", { body: { kind, name, accountId, estimatedAmount: amount ?? 0, description } });
      toast.success(template ? "Templat diperbarui." : "Templat dibuat."); setOpen(false); router.refresh();
    } catch (e) { const f = e instanceof ApiClientError ? e.fieldErrors : {}; setFe(f); setError(Object.keys(f).length ? null : errorMessage(e)); } finally { setBusy(false); }
  }
  return (
    <>
      <Button size="sm" variant={template ? "ghost" : "secondary"} onClick={() => setOpen(true)}>{template ? "Ubah" : <><Plus className="size-4" />Templat baru</>}</Button>
      {open && (
        <Dialog open onClose={() => !busy && setOpen(false)} title={template ? `Ubah templat "${template.name}"` : "Templat jurnal akrual berulang"}
          footer={<><Button onClick={() => setOpen(false)} disabled={busy}>Batal</Button><Button variant="primary" loading={busy} onClick={() => void submit()}>Simpan</Button></>}>
          <div className="space-y-4">
            {error && <Notice tone="danger">{error}</Notice>}
            <SelectField label="Jenis" value={kind} disabled={!!template} onChange={(e) => { setKind(e.target.value as typeof kind); setAccountId(""); }}>
              <option value="ACCRUED_EXPENSE">{ACCRUAL_JOURNAL_KIND_LABEL.ACCRUED_EXPENSE}</option><option value="ACCRUED_REVENUE">{ACCRUAL_JOURNAL_KIND_LABEL.ACCRUED_REVENUE}</option>
            </SelectField>
            <TextField label="Nama" required value={name} onChange={(e) => setName(e.target.value)} error={fe.name} placeholder="mis. Gaji karyawan" />
            <SelectField label={kind === "ACCRUED_EXPENSE" ? "Akun beban" : "Akun pendapatan"} value={accountId} onChange={(e) => setAccountId(e.target.value)} error={fe.accountId}>
              <option value="">Pilih akun…</option>
              {options.map((a) => <option key={a.id} value={a.id}>{a.code} — {a.name}</option>)}
            </SelectField>
            <MoneyInput label="Perkiraan nominal per bulan" value={amount} onChange={setAmount} error={fe.estimatedAmount} />
            {amount !== null && amount > 0 && amount < ACCRUAL_MATERIALITY && <Notice tone="warn">{MATERIALITY_TEXT}</Notice>}
            <TextAreaField label="Keterangan" rows={2} value={description} onChange={(e) => setDescription(e.target.value)} error={fe.description} />
            {template && <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={active} onChange={(e) => setActive(e.target.checked)} />Aktif (tampil di daftar periksa bulanan)</label>}
          </div>
        </Dialog>
      )}
    </>
  );
}
