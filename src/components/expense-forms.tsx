"use client";
import { useRouter } from "next/navigation";
import { FILE_INPUT } from "@/components/ui/styles";
import { useState } from "react";
import { Plus } from "lucide-react";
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
import { formatDateLong } from "@/lib/format";
import { ACCRUAL_MATERIALITY, PROOF_REQUIRED_ABOVE } from "@/lib/accounting/limits";
import { blankPrepaid, prepaidEligible, PrepaidDialog, PrepaidQuestion, type PrepaidAnswer } from "@/components/prepaid-forms";
import { formatRupiah } from "@/lib/finance/money";
import type { SimilarReceiptDto } from "@/server/services/receipt-dup";
import type { CashAccountOptionDto, CashEntryDto, CoaAccountDto } from "@/lib/finance-types";

const today = () => new Date(Date.now() + 7 * 3_600_000).toISOString().slice(0, 10);

/**
 * Dialog pencatatan entri kas. `mode="expense"` = pengeluaran (kategori beban, arah keluar); `mode="other"` = penerimaan lain,
 * investasi, pendanaan (hanya Finance Manager/Admin). Isi dialog dipasang HANYA saat terbuka agar state selalu bersih.
 */
/** `incomeOnly` (mode "other"): pencatat hanya boleh penerimaan lain (kategori pendapatan, selalu masuk) — menunggu persetujuan bila bukan penyetuju. */
/** `accrualActive` (mode "expense", WP-08): buku akrual aktif → pertanyaan beban dibayar di muka untuk nominal ≥ batas materialitas. */
export function EntryCreate({ mode, accounts, categories, label, incomeOnly = false, accrualActive = false }: { mode: "expense" | "other"; accounts: CashAccountOptionDto[]; categories: CoaAccountDto[]; label?: string; incomeOnly?: boolean; accrualActive?: boolean }) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <Button variant="primary" onClick={() => setOpen(true)}><Plus className="size-4" />{label ?? (mode === "expense" ? "Catat pengeluaran" : incomeOnly ? "Catat penerimaan lain" : "Catat penerimaan / non-operasional")}</Button>
      {open && <EntryDialog mode={mode} incomeOnly={incomeOnly} accounts={accounts} categories={categories} accrualActive={accrualActive} onClose={() => setOpen(false)} />}
    </>
  );
}

interface EntryForm { date: string; cashAccountId: string; counterAccountId: string; direction: "IN" | "OUT"; amount: number | null; payee: string; description: string; reference: string; prepaid: PrepaidAnswer }
interface PendingEntry extends PendingBase { form: EntryForm; proofId: string | null; proofName: string | null }
type EntryRequestStatus = { state: "SAVED"; entry: CashEntryDto } | { state: "CANCELLED"; cancelledAt: string; summary: string };
interface SimilarEntry {
  id: string; entryDate: string; amount: number; direction: "IN" | "OUT"; status: "PENDING" | "APPROVED"; counterCode: string; counterName: string; cashAccountName: string;
  payee: string | null; reference: string | null; description: string; createdByName: string; createdAt: string; matchedBy: "NO_BUKTI" | "TANGGAL_KATEGORI";
}
const jam = (iso: string) => new Date(iso).toLocaleTimeString("id-ID", { timeZone: "Asia/Jakarta", hour: "2-digit", minute: "2-digit", hour12: false });

function EntryDialog({ mode, incomeOnly, accounts, categories, accrualActive, onClose }: { mode: "expense" | "other"; incomeOnly: boolean; accounts: CashAccountOptionDto[]; categories: CoaAccountDto[]; accrualActive: boolean; onClose: () => void }) {
  const router = useRouter();
  const toast = useToast();
  const storageKey = `fms:pending-entry:${mode}${incomeOnly ? ":income" : ""}`;
  const cats = categories.filter((c) => c.isActive && c.manualEntry && (mode === "expense" ? c.type === "BEBAN" : incomeOnly ? c.type === "PENDAPATAN" : c.type !== "BEBAN"));
  const blank = (): EntryForm => ({
    date: today(), cashAccountId: accounts.find((a) => a.isDefault && a.kind === "BANK")?.id ?? accounts[0]?.id ?? "", counterAccountId: "",
    direction: "OUT", amount: null, payee: "", description: "", reference: "", prepaid: blankPrepaid(),
  });
  // Pengiriman sebelumnya yang belum terkonfirmasi (koneksi putus / halaman dimuat ulang) → ID permintaan, isian, dan bukti yang sudah terunggah dipulihkan.
  const [restored, setRestored] = useState<PendingEntry | null>(() => loadPending<PendingEntry>(storageKey));
  const [key, setKey] = useState<string>(() => restored?.key ?? newRequestId());
  const [f, setFRaw] = useState<EntryForm>(() => (restored ? { ...blank(), ...restored.form, prepaid: restored.form.prepaid ?? blankPrepaid() } : blank())); // isian lama (sebelum WP-08) tanpa kolom prabayar
  const [proof, setProof] = useState<File | null>(null);
  const [proofId, setProofId] = useState<string | null>(restored?.proofId ?? null); // berkas yang sudah terunggah (dipakai ulang saat kirim ulang)
  const [proofName, setProofName] = useState<string | null>(restored?.proofName ?? null);
  const [uploadedSig, setUploadedSig] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [netErr, setNetErr] = useState(false);
  const [fe, setFe] = useState<Record<string, string>>({});
  const [dup, setDup] = useState<SimilarEntry | null>(null);
  const [dupPay, setDupPay] = useState<SimilarReceiptDto | null>(null); // uang yang sama sudah dibukukan sebagai DP / pembayaran invoice
  const [confirmDup, setConfirmDup] = useState(false);
  const [dupReason, setDupReason] = useState("");
  const [recovery, setRecovery] = useState<{ state: "checking" | "notsaved" | "saved" | "cancelled"; entry?: CashEntryDto; summary?: string } | null>(null);
  // Mengubah isian membatalkan peringatan "serupa" (isi permintaan sudah berbeda).
  const setF = (v: EntryForm) => { setFRaw(v); setDup(null); setDupPay(null); setConfirmDup(false); };
  const counter = cats.find((c) => c.id === f.counterAccountId);
  const lockedDirection = mode === "expense" ? "OUT" : counter?.type === "PENDAPATAN" ? "IN" : null;
  const direction = lockedDirection ?? f.direction;
  const proofRequired = direction === "OUT" && (f.amount ?? 0) > PROOF_REQUIRED_ABOVE;
  const noun = mode === "expense" ? "pengeluaran" : "penerimaan";
  // WP-08: pertanyaan beban dibayar di muka (buku akrual aktif, pengeluaran ≥ batas materialitas). Disembunyikan → tidak dikirim.
  const askPrepaid = mode === "expense" && accrualActive && (f.amount ?? 0) >= ACCRUAL_MATERIALITY;
  const prepaidBody = askPrepaid && f.prepaid.answer === "yes" ? { coverageStart: f.prepaid.coverageStart, coverageEnd: f.prepaid.coverageEnd, amount: f.prepaid.amount } : undefined;

  async function checkStatus() {
    setRecovery({ state: "checking" });
    try {
      const r = await api<EntryRequestStatus | null>(`/api/finance/entries/request/${key}`);
      if (!r) setRecovery({ state: "notsaved" });
      else if (r.state === "SAVED") setRecovery({ state: "saved", entry: r.entry });
      else { clearPending(storageKey); setRecovery({ state: "cancelled", summary: r.summary }); }
    } catch (e) { setRecovery(null); setError(errorMessage(e)); }
  }
  function startFresh() {
    clearPending(storageKey);
    setRestored(null); setKey(newRequestId()); setFRaw(blank()); setProof(null); setProofId(null); setProofName(null); setUploadedSig(null);
    setRecovery(null); setError(null); setNetErr(false); setDup(null); setDupPay(null); setConfirmDup(false); setDupReason("");
  }
  /** Pengajuan dengan ID lama sudah dibatalkan: pakai isian yang sama dengan ID BARU. */
  function resubmitWithNewKey() {
    clearPending(storageKey);
    setRestored(null); setKey(newRequestId()); setRecovery(null); setError(null); setNetErr(false); setDup(null); setDupPay(null); setConfirmDup(false); setDupReason("");
  }

  async function submit(confirm = false) {
    setError(null); setFe({}); setNetErr(false);
    if (proofRequired && !proof && !proofId) {
      setFe({ proofFileId: `Bukti wajib untuk pengeluaran di atas ${formatRupiah(PROOF_REQUIRED_ABOVE, "PLAIN")}` });
      return;
    }
    if (askPrepaid && f.prepaid.answer === "") { setFe({ prepaid: "Pilih Ya atau Tidak" }); return; }
    setBusy(true);
    try {
      let proofFileId = proofId;
      if (proof) {
        const sig = `${proof.name}:${proof.size}:${proof.lastModified}`;
        if (uploadedSig !== sig || !proofFileId) { // berkas yang sama tidak diunggah ulang saat kirim ulang
          const fd = new FormData(); fd.append("file", proof);
          let res: Response;
          try { res = await fetch("/api/finance/proof", { method: "POST", body: fd }); } catch { throw new ApiClientError("Tidak dapat terhubung ke server. Periksa koneksi Anda.", 0, "NETWORK"); }
          const j = await res.json();
          if (!res.ok) throw new ApiClientError(j.error?.message ?? "Gagal mengunggah bukti.", res.status, j.error?.code ?? "UNKNOWN", j.error?.fieldErrors);
          proofFileId = j.data.id as string;
          setProofId(proofFileId); setProofName(proof.name); setUploadedSig(sig);
        }
      }
      // Simpan dulu: bila respons hilang di jalan, pengiriman ini dapat diperiksa/dikirim ulang dengan ID yang sama.
      savePending<PendingEntry>(storageKey, { key, savedAt: Date.now(), form: f, proofId: proofFileId, proofName: proof?.name ?? proofName });
      const e = await api<CashEntryDto>("/api/finance/entries", {
        body: {
          entryDate: f.date, cashAccountId: f.cashAccountId, counterAccountId: f.counterAccountId, direction, amount: f.amount ?? 0, description: f.description, payee: f.payee, reference: f.reference, proofFileId,
          requestKey: key, confirmDuplicate: confirm, duplicateReason: confirm ? dupReason : undefined, ...(prepaidBody ? { prepaid: prepaidBody } : {}),
        },
      });
      clearPending(storageKey);
      toast.success((e.status === "PENDING" ? `${mode === "expense" ? "Pengeluaran" : "Penerimaan"} diajukan; menunggu persetujuan Finance Manager.` : "Entri kas dicatat.") + (e.prepaid ? " Jadwal prabayar tersimpan." : ""));
      onClose(); router.refresh();
    } catch (e) {
      if (e instanceof ApiClientError) {
        if (e.details.reason === "REQUEST_CANCELLED") { clearPending(storageKey); setRecovery({ state: "cancelled" }); return; }
        const unknownOutcome = e.status === 0 || e.status >= 500 || e.details.reason === "REQUEST_KEY_MISMATCH"; // mungkin sudah tersimpan
        if (!unknownOutcome) clearPending(storageKey);
        if (e.code === "DUPLICATE_SUSPECTED") {
          if (e.details.reason === "SIMILAR_INVOICE_PAYMENT") { setDup(null); setDupPay(e.details.similarPayment as SimilarReceiptDto); } else { setDupPay(null); setDup(e.details.similar as SimilarEntry); }
          setConfirmDup(false); setDupReason(""); return;
        }
        if (e.status === 0 || e.status >= 500) setNetErr(true);
        setFe(e.fieldErrors);
        setError(Object.keys(e.fieldErrors).length ? null : errorMessage(e));
      } else setError(errorMessage(e));
    } finally { setBusy(false); }
  }

  const saved = recovery?.state === "saved" ? recovery.entry! : null;
  const cancelled = recovery?.state === "cancelled";
  const primary = saved
    ? <Button variant="primary" onClick={() => { clearPending(storageKey); router.refresh(); onClose(); }}>Selesai</Button>
    : confirmDup
      ? <Button variant="primary" loading={busy} disabled={dupReason.trim().length < 5} onClick={() => void submit(true)}>Simpan sebagai entri terpisah</Button>
      : <Button variant="primary" loading={busy} disabled={!!dup || !!dupPay || cancelled} onClick={() => void submit(false)}>Simpan</Button>;

  return (
    <Dialog open onClose={() => !busy && onClose()} title={mode === "expense" ? "Catat pengeluaran" : incomeOnly ? "Catat penerimaan lain" : "Catat penerimaan / non-operasional"}
      description={mode === "expense" ? "Pengeluaran oleh staf menunggu persetujuan Finance Manager sebelum masuk saldo dan laporan." : incomeOnly ? "Penerimaan lain (mis. bunga, jasa giro, hibah). Menunggu persetujuan Finance Manager sebelum masuk saldo dan laporan." : "Penerimaan lain, pembelian/penjualan aset, modal, prive, dan pinjaman. Langsung berlaku."}
      footer={<><Button onClick={onClose} disabled={busy}>Batal</Button>{primary}</>}>
      <PendingRequestNotices noun={noun} recovery={recovery} networkError={netErr} onCheck={() => void checkStatus()} onFresh={startFresh}
        restoredSummary={restored ? <>Pengiriman {formatRupiah(restored.form.amount ?? 0, "PLAIN")} tanggal {formatDateLong(restored.form.date)} ({restored.form.description || "tanpa keterangan"})</> : null}
        savedDetail={saved ? <>{saved.description}: {formatRupiah(saved.amount, "PLAIN")} ({saved.counterCode} {saved.counterName}) tanggal {formatDateLong(saved.entryDate)}, dicatat oleh {saved.createdByName} — status: {saved.status === "PENDING" ? "menunggu persetujuan" : saved.status === "APPROVED" ? "berlaku" : "ditolak"}{saved.reversedByEntryId ? " dan sudah DIBALIK" : ""}.</> : null}
        cancelledDetail={recovery?.summary ? <>{recovery.summary} sudah dibatalkan oleh pencatat, jadi tidak dikirim ulang.</> : null} onResubmitNew={resubmitWithNewKey} />
      <div className={saved || cancelled ? "pointer-events-none grid gap-4 opacity-50 sm:grid-cols-2" : "grid gap-4 sm:grid-cols-2"} aria-disabled={!!saved || cancelled}>
        {error && !dup && !dupPay && !netErr && <div className="sm:col-span-2"><Notice tone="danger">{error}</Notice></div>}
        <TextField label="Tanggal" type="date" required value={f.date} max={today()} onChange={(e) => setF({ ...f, date: e.target.value })} error={fe.entryDate} />
        <SelectField label={mode === "expense" ? "Dibayar dari" : "Akun kas/bank"} required value={f.cashAccountId} onChange={(e) => setF({ ...f, cashAccountId: e.target.value })} error={fe.cashAccountId}>
          {accounts.length === 0 && <option value="">Belum ada akun kas/bank</option>}
          {accounts.map((a) => <option key={a.id} value={a.id}>{a.name}</option>)}
        </SelectField>
        <SelectField label="Kategori" required className="sm:col-span-2" value={f.counterAccountId} onChange={(e) => setF({ ...f, counterAccountId: e.target.value })} error={fe.counterAccountId}>
          <option value="">Pilih kategori…</option>
          {cats.map((c) => <option key={c.id} value={c.id}>{c.code} — {c.name}</option>)}
        </SelectField>
        {mode === "other" && (
          <SelectField label="Arah" value={direction} disabled={!!lockedDirection} onChange={(e) => setF({ ...f, direction: e.target.value as "IN" | "OUT" })} error={fe.direction}
            hint={lockedDirection ? "Pendapatan selalu masuk" : "Masuk = uang diterima; Keluar = uang dibayarkan"}>
            <option value="IN">Masuk (uang diterima)</option><option value="OUT">Keluar (uang dibayarkan)</option>
          </SelectField>
        )}
        <MoneyInput label="Nominal" required value={f.amount} onChange={(v) => setF({ ...f, amount: v })} error={fe.amount} />
        <TextField label={direction === "IN" ? "Pemberi" : "Penerima"} value={f.payee} onChange={(e) => setF({ ...f, payee: e.target.value })} error={fe.payee} placeholder="Opsional" />
        <TextField label="No. bukti / kuitansi" value={f.reference} onChange={(e) => setF({ ...f, reference: e.target.value })} error={fe.reference} placeholder="Opsional" />
        <TextAreaField label="Keterangan" required rows={2} className="sm:col-span-2" value={f.description} onChange={(e) => setF({ ...f, description: e.target.value })} error={fe.description} placeholder="mis. Honor asesor uji kompetensi Demi Chef" />
        {askPrepaid && <PrepaidQuestion value={f.prepaid} onChange={(v) => setF({ ...f, prepaid: v })} entryAmount={f.amount ?? 0} fe={fe} />}
        <div className="sm:col-span-2">
          <label className="block text-sm font-medium text-ink-soft" htmlFor="expense-proof">{proofRequired ? "Bukti transaksi" : "Bukti (opsional)"}{proofRequired && <span className="text-brand-600" aria-hidden> *</span>}</label>
          <input id="expense-proof" type="file" accept="image/png,image/jpeg,application/pdf" onChange={(e) => { setProof(e.target.files?.[0] ?? null); setDup(null); setDupPay(null); setConfirmDup(false); if (e.target.files?.[0]) { setProofId(null); setProofName(null); setUploadedSig(null); } }} className={`mt-1.5 ${FILE_INPUT}`} />
          {!proof && proofId && <p className="mt-1 text-xs text-emerald-700">Bukti terlampir{proofName ? `: ${proofName}` : ""} (sudah terunggah; dipakai kembali saat kirim ulang).</p>}
          {fe.proofFileId && <p role="alert" className="mt-1 text-xs font-medium text-brand-700">{fe.proofFileId}</p>}
          <p className="mt-1 text-xs text-muted">PNG, JPEG, atau PDF. <strong>Wajib</strong> untuk pengeluaran di atas {formatRupiah(PROOF_REQUIRED_ABOVE, "PLAIN")}.</p>
        </div>
      </div>
      {dupPay && (
        <div className="mt-4 space-y-3" data-testid="entry-similar-payment">
          <Notice tone="warn">
            <p className="font-semibold">Uang yang sama sudah dibukukan sebagai {dupPay.isDownPayment ? "DP" : "pembayaran"} invoice</p>
            <p className="mt-1">{dupPay.label}: {formatRupiah(dupPay.amount, "PLAIN")} pada {formatDateLong(dupPay.date)}{dupPay.reference ? ` (referensi ${dupPay.reference})` : ""}, dicatat oleh {dupPay.recordedByName} pukul {jam(dupPay.createdAt)} WIB.</p>
            <p className="mt-1">Akun dan nominal sama dalam ±7 hari. Bila ini uang yang sama, <strong>jangan dicatat lagi</strong> sebagai penerimaan lain — pembayaran invoice sudah masuk laporan.</p>
            <div className="mt-2 flex flex-wrap gap-2">
              <a href={dupPay.invoiceNumber ? `/payments?q=${encodeURIComponent(dupPay.invoiceNumber)}` : "/payments"} target="_blank" rel="noopener noreferrer" className="inline-flex h-8 items-center rounded-md border border-line bg-surface px-3 text-sm font-medium hover:bg-canvas">Lihat pembayaran</a>
              {!confirmDup && <Button size="sm" onClick={() => setConfirmDup(true)}>Tetap catat sebagai penerimaan terpisah</Button>}
            </div>
          </Notice>
          {confirmDup && <TextAreaField label="Alasan pencatatan terpisah" required rows={2} value={dupReason} onChange={(e) => setDupReason(e.target.value)} error={fe.duplicateReason} hint="Mis. setoran sponsor berbeda dari DP peserta, nominal kebetulan sama. Alasan tercatat di audit log." />}
        </div>
      )}
      {dup && (
        <div className="mt-4 space-y-3" data-testid="entry-similar">
          <Notice tone="warn">
            <p className="font-semibold">{dup.matchedBy === "NO_BUKTI" ? "Nomor bukti ini sudah tercatat" : "Entri serupa sudah tercatat"}</p>
            <p className="mt-1">{dup.description}: {formatRupiah(dup.amount, "PLAIN")} ({dup.counterCode} {dup.counterName}) dari {dup.cashAccountName} pada {formatDateLong(dup.entryDate)}, dicatat oleh {dup.createdByName} pukul {jam(dup.createdAt)} WIB{dup.reference ? ` (no. bukti ${dup.reference})` : ""}{dup.payee ? ` — ${dup.payee}` : ""}. Status: {dup.status === "PENDING" ? "menunggu persetujuan" : "berlaku"}.</p>
            <p className="mt-1">{dup.matchedBy === "NO_BUKTI" ? "Nomor bukti yang sama pada nominal dan akun yang sama hampir pasti transaksi yang sama." : "Tanggal, kategori, penerima/pemberi, dan nominal sama persis."} Periksa sebelum melanjutkan.</p>
            <div className="mt-2 flex flex-wrap gap-2">
              <a href="/expenses" target="_blank" rel="noopener noreferrer" className="inline-flex h-8 items-center rounded-md border border-line bg-surface px-3 text-sm font-medium hover:bg-canvas">Lihat entri sebelumnya</a>
              {!confirmDup && <Button size="sm" onClick={() => setConfirmDup(true)}>Tetap catat sebagai entri terpisah</Button>}
            </div>
          </Notice>
          {confirmDup && <TextAreaField label="Alasan pencatatan terpisah" required rows={2} value={dupReason} onChange={(e) => setDupReason(e.target.value)} error={fe.duplicateReason} hint="Mis. dua kali parkir dengan nominal sama pada hari yang sama. Alasan tercatat di audit log." />}
        </div>
      )}
    </Dialog>
  );
}

/** Aksi per entri: setujui, tolak (alasan), batalkan pengajuan sendiri, balikkan (koreksi, alasan). */
/** `can.prepaid` (WP-08): boleh membuka "Jadwal prabayar" (buku akrual aktif; Staf hanya entri sendiri yang menunggu, Admin/FM semua). */
export function EntryActions({ entry, can }: { entry: CashEntryDto; can: { approve: boolean; cancel: boolean; reverse: boolean; prepaid?: boolean } }) {
  const router = useRouter();
  const toast = useToast();
  const [dlg, setDlg] = useState<null | "approve" | "reject" | "cancel" | "reverse" | "prepaid">(null);
  const [reason, setReason] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [fe, setFe] = useState<Record<string, string>>({});
  const close = () => { if (!busy) { setDlg(null); setError(null); setFe({}); setReason(""); } };
  async function run(fn: () => Promise<void>, ok: string) {
    setBusy(true); setError(null); setFe({});
    try { await fn(); toast.success(ok); setDlg(null); setReason(""); router.refresh(); }
    catch (e) { const fieldErrs = e instanceof ApiClientError ? e.fieldErrors : {}; setFe(fieldErrs); setError(Object.keys(fieldErrs).length ? null : errorMessage(e)); if (e instanceof ApiClientError && e.code === "CONFLICT") router.refresh(); }
    finally { setBusy(false); }
  }
  const pending = entry.status === "PENDING" && entry.entryType === "ENTRY";
  const reversible = entry.status === "APPROVED" && entry.entryType === "ENTRY" && !entry.reversedByEntryId;
  const label = `${entry.counterCode} ${entry.description}`;
  return (
    <div className="flex justify-end gap-2">
      {pending && can.approve && <Button size="sm" variant="primary" onClick={() => setDlg("approve")}>Setujui</Button>}
      {pending && can.approve && <Button size="sm" variant="danger" onClick={() => setDlg("reject")}>Tolak</Button>}
      {pending && can.cancel && <Button size="sm" onClick={() => setDlg("cancel")}>Batalkan</Button>}
      {can.prepaid && prepaidEligible(entry) && <Button size="sm" onClick={() => setDlg("prepaid")}>Jadwal prabayar</Button>}
      {reversible && can.reverse && <Button size="sm" variant="danger" onClick={() => setDlg("reverse")}>Balikkan</Button>}
      {dlg === "prepaid" && <PrepaidDialog entry={entry} onClose={() => setDlg(null)} />}

      <ConfirmDialog open={dlg === "approve"} onClose={close} title="Setujui pengeluaran?" confirmLabel="Ya, setujui" loading={busy}
        description={`${label} — setelah disetujui masuk saldo dan laporan, dan tidak dapat diubah (koreksi lewat pembalikan).${entry.prepaid ? ` Jadwal prabayar (manfaat ${formatDateLong(entry.prepaid.coverageStart)} – ${formatDateLong(entry.prepaid.coverageEnd)}, ${formatRupiah(entry.prepaid.amount, "PLAIN")}) ikut disetujui.` : ""}`}
        onConfirm={() => void run(() => api(`/api/finance/entries/${entry.id}/approve`, { body: { prepaidSeq: entry.prepaid?.seq ?? 0 } }).then(() => undefined), "Pengeluaran disetujui.")}>
        {error && <Notice tone="danger">{error}</Notice>}
      </ConfirmDialog>
      <ConfirmDialog open={dlg === "cancel"} onClose={close} title="Batalkan pengajuan?" confirmLabel="Batalkan pengajuan" tone="danger" loading={busy}
        description="Pengajuan dihapus (tercatat di audit log). Catat ulang bila perlu."
        onConfirm={() => void run(() => api(`/api/finance/entries/${entry.id}`, { method: "DELETE" }).then(() => undefined), "Pengajuan dibatalkan.")}>
        {error && <Notice tone="danger">{error}</Notice>}
      </ConfirmDialog>
      <ConfirmDialog open={dlg === "reject"} onClose={close} title="Tolak pengeluaran?" confirmLabel="Tolak pengeluaran" tone="danger" loading={busy}
        description="Alasan wajib dan akan terlihat oleh pencatat. Pengeluaran yang ditolak tidak pernah masuk saldo/laporan."
        onConfirm={() => void run(() => api(`/api/finance/entries/${entry.id}/reject`, { body: { reason } }).then(() => undefined), "Pengeluaran ditolak.")}>
        <div className="space-y-3">
          <TextAreaField label="Alasan penolakan" required rows={3} value={reason} onChange={(e) => setReason(e.target.value)} error={fe.reason} />
          {error && <Notice tone="danger">{error}</Notice>}
        </div>
      </ConfirmDialog>
      <ConfirmDialog open={dlg === "reverse"} onClose={close} title="Balikkan entri?" confirmLabel="Balikkan entri" tone="danger" loading={busy}
        description="Dibuat baris pembalik bertanggal hari ini; entri asli dan laporan periode lampau tidak berubah."
        onConfirm={() => void run(() => api(`/api/finance/entries/${entry.id}/reverse`, { body: { reason } }).then(() => undefined), "Entri dibalikkan.")}>
        <div className="space-y-3">
          <TextAreaField label="Alasan pembalikan" required rows={3} value={reason} onChange={(e) => setReason(e.target.value)} error={fe.reason} />
          {error && <Notice tone="danger">{error}</Notice>}
        </div>
      </ConfirmDialog>
    </div>
  );
}
