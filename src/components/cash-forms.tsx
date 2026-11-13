"use client";
import { useRouter } from "next/navigation";
import { useState } from "react";
import { ArrowLeftRight } from "lucide-react";
import { Button } from "@/components/ui/button";
import { ConfirmDialog, Dialog } from "@/components/ui/dialog";
import { SelectField, TextAreaField, TextField } from "@/components/ui/field";
import { MoneyInput } from "@/components/ui/money-input";
import { Notice } from "@/components/ui/card";
import { useToast } from "@/components/ui/toast";
import { ApiClientError, api, errorMessage } from "@/lib/api-client";
import { newRequestId } from "@/lib/request-id";
import { clearPending, loadPending, savePending, type PendingBase } from "@/lib/pending-request";
import { PendingRequestNotices } from "@/components/pending-request-notices";
import { formatRupiah } from "@/lib/finance/money";
import { formatDateLong } from "@/lib/format";
import type { CashAccountOptionDto, CashTransferDto } from "@/lib/finance-types";

const today = () => new Date(Date.now() + 7 * 3_600_000).toISOString().slice(0, 10);

/** Transfer antar akun kas/bank (tidak memengaruhi laba rugi). */
export function TransferCreate({ accounts }: { accounts: CashAccountOptionDto[] }) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <Button onClick={() => setOpen(true)} disabled={accounts.length < 2}><ArrowLeftRight className="size-4" />Transfer antar akun</Button>
      {open && <TransferDialog accounts={accounts} onClose={() => setOpen(false)} />}
    </>
  );
}

interface TransferForm { date: string; from: string; to: string; amount: number | null; description: string }
interface PendingTransfer extends PendingBase { form: TransferForm }
interface SimilarTransfer { id: string; transferDate: string; amount: number; fromName: string; toName: string; reference: string | null; description: string | null; createdByName: string; createdAt: string }
const PENDING_TRANSFER = "fms:pending-transfer";
const jam = (iso: string) => new Date(iso).toLocaleTimeString("id-ID", { timeZone: "Asia/Jakarta", hour: "2-digit", minute: "2-digit", hour12: false });

function TransferDialog({ accounts, onClose }: { accounts: CashAccountOptionDto[]; onClose: () => void }) {
  const router = useRouter();
  const toast = useToast();
  const blank = (): TransferForm => ({ date: today(), from: accounts[0]?.id ?? "", to: accounts[1]?.id ?? "", amount: null, description: "" });
  // Pengiriman sebelumnya yang belum terkonfirmasi (koneksi putus / halaman dimuat ulang) → ID permintaan & isian dipulihkan.
  const [restored, setRestored] = useState<PendingTransfer | null>(() => loadPending<PendingTransfer>(PENDING_TRANSFER));
  const [key, setKey] = useState<string>(() => restored?.key ?? newRequestId());
  const [f, setFRaw] = useState<TransferForm>(() => restored?.form ?? blank());
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [netErr, setNetErr] = useState(false);
  const [fe, setFe] = useState<Record<string, string>>({});
  const [dup, setDup] = useState<SimilarTransfer | null>(null);
  const [confirmDup, setConfirmDup] = useState(false);
  const [dupReason, setDupReason] = useState("");
  const [recovery, setRecovery] = useState<{ state: "checking" | "notsaved" | "saved"; transfer?: CashTransferDto } | null>(null);
  // Mengubah isian membatalkan peringatan "serupa" (isi permintaan sudah berbeda).
  const setF = (v: TransferForm) => { setFRaw(v); setDup(null); setConfirmDup(false); };

  async function checkStatus() {
    setRecovery({ state: "checking" });
    try {
      const t = await api<CashTransferDto | null>(`/api/finance/transfers/request/${key}`);
      setRecovery(t ? { state: "saved", transfer: t } : { state: "notsaved" });
    } catch (e) { setRecovery(null); setError(errorMessage(e)); }
  }
  function startFresh() {
    clearPending(PENDING_TRANSFER);
    setRestored(null); setKey(newRequestId()); setFRaw(blank());
    setRecovery(null); setError(null); setNetErr(false); setDup(null); setConfirmDup(false); setDupReason("");
  }
  async function submit(confirm = false) {
    setBusy(true); setError(null); setFe({}); setNetErr(false);
    try {
      // Simpan dulu: bila respons hilang di jalan, pengiriman ini dapat diperiksa/dikirim ulang dengan ID yang sama.
      savePending<PendingTransfer>(PENDING_TRANSFER, { key, savedAt: Date.now(), form: f });
      await api("/api/finance/transfers", { body: { transferDate: f.date, fromAccountId: f.from, toAccountId: f.to, amount: f.amount ?? 0, description: f.description, requestKey: key, confirmDuplicate: confirm, duplicateReason: confirm ? dupReason : undefined } });
      clearPending(PENDING_TRANSFER);
      toast.success("Transfer dicatat."); onClose(); router.refresh();
    } catch (e) {
      if (e instanceof ApiClientError) {
        const unknownOutcome = e.status === 0 || e.status >= 500 || e.details.reason === "REQUEST_KEY_MISMATCH"; // mungkin sudah tersimpan
        if (!unknownOutcome) clearPending(PENDING_TRANSFER);
        if (e.code === "DUPLICATE_SUSPECTED") { setDup(e.details.similar as SimilarTransfer); setConfirmDup(false); setDupReason(""); return; }
        if (e.status === 0 || e.status >= 500) setNetErr(true);
        setFe(e.fieldErrors);
        setError(Object.keys(e.fieldErrors).length ? null : errorMessage(e));
      } else setError(errorMessage(e));
    } finally { setBusy(false); }
  }
  const saved = recovery?.state === "saved" ? recovery.transfer! : null;
  const primary = saved
    ? <Button variant="primary" onClick={() => { clearPending(PENDING_TRANSFER); onClose(); router.refresh(); }}>Selesai</Button>
    : confirmDup
      ? <Button variant="primary" loading={busy} disabled={dupReason.trim().length < 5} onClick={() => void submit(true)}>Simpan sebagai transfer terpisah</Button>
      : <Button variant="primary" loading={busy} disabled={!!dup} onClick={() => void submit(false)}>Simpan transfer</Button>;
  return (
    <Dialog open onClose={() => !busy && onClose()} title="Transfer antar akun" size="md"
      description="Memindahkan dana antar kas/bank. Total kas tidak berubah dan laba rugi tidak terpengaruh."
      footer={<><Button onClick={onClose} disabled={busy}>Batal</Button>{primary}</>}>
      <PendingRequestNotices noun="transfer" recovery={recovery} networkError={netErr} onCheck={() => void checkStatus()} onFresh={startFresh}
        restoredSummary={restored ? <>Pengiriman {formatRupiah(restored.form.amount ?? 0, "PLAIN")} tanggal {formatDateLong(restored.form.date)}</> : null}
        savedDetail={saved ? <>{formatRupiah(saved.amount, "PLAIN")} dari {saved.fromName} ke {saved.toName} tanggal {formatDateLong(saved.transferDate)}, dicatat oleh {saved.createdByName}{saved.reversedByTransferId ? " — sudah DIBALIK oleh Finance Manager" : ""}.</> : null} />
      <div className={saved ? "pointer-events-none grid gap-4 opacity-50 sm:grid-cols-2" : "grid gap-4 sm:grid-cols-2"} aria-disabled={!!saved}>
        {error && !dup && !netErr && <div className="sm:col-span-2"><Notice tone="danger">{error}</Notice></div>}
        <TextField label="Tanggal" type="date" required value={f.date} max={today()} onChange={(e) => setF({ ...f, date: e.target.value })} error={fe.transferDate} />
        <MoneyInput label="Nominal" required value={f.amount} onChange={(v) => setF({ ...f, amount: v })} error={fe.amount} />
        <SelectField label="Dari akun" required value={f.from} onChange={(e) => setF({ ...f, from: e.target.value })} error={fe.fromAccountId}>
          {accounts.map((a) => <option key={a.id} value={a.id}>{a.name}</option>)}
        </SelectField>
        <SelectField label="Ke akun" required value={f.to} onChange={(e) => setF({ ...f, to: e.target.value })} error={fe.toAccountId}>
          {accounts.map((a) => <option key={a.id} value={a.id}>{a.name}</option>)}
        </SelectField>
        <TextField label="Keterangan" className="sm:col-span-2" value={f.description} onChange={(e) => setF({ ...f, description: e.target.value })} placeholder="Opsional, mis. Isi kas kecil" error={fe.description} />
      </div>
      {dup && (
        <div className="mt-4 space-y-3" data-testid="transfer-similar">
          <Notice tone="warn">
            <p className="font-semibold">Transfer serupa sudah tercatat</p>
            <p className="mt-1">{formatRupiah(dup.amount, "PLAIN")} dari {dup.fromName} ke {dup.toName} pada {formatDateLong(dup.transferDate)}, dicatat oleh {dup.createdByName} pukul {jam(dup.createdAt)} WIB{dup.reference ? ` (referensi ${dup.reference})` : ""}{dup.description ? ` — ${dup.description}` : ""}.</p>
            <p className="mt-1">Periksa apakah ini transfer yang sama sebelum melanjutkan.</p>
            <div className="mt-2 flex flex-wrap gap-2">
              <a href="/cash" target="_blank" rel="noopener noreferrer" className="inline-flex h-8 items-center rounded-md border border-line bg-surface px-3 text-sm font-medium hover:bg-canvas">Lihat transfer sebelumnya</a>
              {!confirmDup && <Button size="sm" onClick={() => setConfirmDup(true)}>Tetap catat sebagai transfer terpisah</Button>}
            </div>
          </Notice>
          {confirmDup && <TextAreaField label="Alasan transfer terpisah" required rows={2} value={dupReason} onChange={(e) => setDupReason(e.target.value)} error={fe.duplicateReason} hint="Mis. dua isi ulang kas kecil pada hari yang sama. Alasan tercatat di audit log." />}
        </div>
      )}
    </Dialog>
  );
}

export function TransferReverseButton({ id, label }: { id: string; label: string }) {
  const router = useRouter();
  const toast = useToast();
  const [open, setOpen] = useState(false);
  const [reason, setReason] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [fe, setFe] = useState<Record<string, string>>({});
  async function submit() {
    setBusy(true); setError(null); setFe({});
    try { await api(`/api/finance/transfers/${id}/reverse`, { body: { reason } }); toast.success("Transfer dibalikkan."); setOpen(false); setReason(""); router.refresh(); }
    catch (e) { const fieldErrs = e instanceof ApiClientError ? e.fieldErrors : {}; setFe(fieldErrs); setError(Object.keys(fieldErrs).length ? null : errorMessage(e)); } finally { setBusy(false); }
  }
  return (
    <>
      <Button size="sm" variant="danger" onClick={() => setOpen(true)}>Balikkan</Button>
      <ConfirmDialog open={open} onClose={() => !busy && setOpen(false)} onConfirm={() => void submit()} loading={busy} tone="danger" confirmLabel="Balikkan transfer"
        title="Balikkan transfer?" description={`${label} — dibuat transfer pembalik bertanggal hari ini; transfer asli tetap tercatat.`}>
        <div className="space-y-3">
          <TextAreaField label="Alasan pembalikan" required rows={3} value={reason} onChange={(e) => setReason(e.target.value)} error={fe.reason} />
          {error && <Notice tone="danger">{error}</Notice>}
        </div>
      </ConfirmDialog>
    </>
  );
}
