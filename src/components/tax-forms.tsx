"use client";
import { useRouter } from "next/navigation";
import { FILE_INPUT } from "@/components/ui/styles";
import { useEffect, useState } from "react";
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
import type { CashAccountOptionDto, CashEntryDto } from "@/lib/finance-types";

const today = () => new Date(Date.now() + 7 * 3_600_000).toISOString().slice(0, 10);

/** Pembungkus kecil: jalankan aksi API, tampilkan galat (banner atau per-kolom), segarkan halaman. */
function useAction(done: string) {
  const router = useRouter();
  const toast = useToast();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [fe, setFe] = useState<Record<string, string>>({});
  async function run(fn: () => Promise<unknown>): Promise<boolean> {
    setBusy(true); setError(null); setFe({});
    try { await fn(); toast.success(done); router.refresh(); return true; }
    catch (e) { const f = e instanceof ApiClientError ? e.fieldErrors : {}; setFe(f); setError(Object.keys(f).length ? null : errorMessage(e)); return false; }
    finally { setBusy(false); }
  }
  /** Pesan untuk dialog tanpa kolom per-field: galat umum, atau galat kolom pertama bila server menyebutnya. */
  const message = error ?? Object.values(fe)[0] ?? null;
  return { busy, error, fe, message, run, reset: () => { setError(null); setFe({}); } };
}

/** Profil pajak (Admin): status PKP, rezim PPh badan, tarif (basis poin). Tarif TIDAK diisi sistem. */
export function TaxProfileButton({ profile }: { profile: { isPkp: boolean; regime: "NONE" | "GENERAL" | "FINAL"; rateBps: number | null } }) {
  const [open, setOpen] = useState(false);
  const a = useAction("Profil pajak disimpan.");
  const [isPkp, setPkp] = useState(profile.isPkp);
  const [regime, setRegime] = useState(profile.regime);
  const [rate, setRate] = useState(profile.rateBps === null ? "" : String(profile.rateBps / 100));
  const bps = rate.trim() === "" ? null : Math.round(Number(rate.replace(",", ".")) * 100);
  return (
    <>
      <Button size="sm" onClick={() => setOpen(true)}>Ubah profil pajak</Button>
      {open && (
        <Dialog open onClose={() => !a.busy && setOpen(false)} title="Profil pajak" description="Sistem tidak mengasumsikan tarif. Isi sesuai arahan konsultan pajak; hasil hanya estimasi."
          footer={<><Button onClick={() => setOpen(false)} disabled={a.busy}>Batal</Button><Button variant="primary" loading={a.busy} onClick={async () => { if (await a.run(() => api("/api/finance/taxes/profile", { method: "PUT", body: { isPkp, regime, rateBps: regime === "NONE" && bps === null ? null : bps } }))) setOpen(false); }}>Simpan</Button></>}>
          <div className="space-y-4">
            {a.error && <Notice tone="danger">{a.error}</Notice>}
            <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={isPkp} onChange={(e) => setPkp(e.target.checked)} /> Perusahaan adalah Pengusaha Kena Pajak (PKP)</label>
            <SelectField label="Rezim PPh badan" value={regime} onChange={(e) => setRegime(e.target.value as typeof regime)} error={a.fe.regime}
              hint={regime === "GENERAL" ? "Tarif atas penghasilan kena pajak tahunan (laba + koreksi fiskal − kompensasi rugi)" : regime === "FINAL" ? "Tarif atas peredaran bruto bulanan (di luar PPN)" : "Estimasi PPh badan tidak dihitung"}>
              <option value="NONE">Tidak dihitung</option><option value="GENERAL">Tarif umum (tahunan)</option><option value="FINAL">PPh final (peredaran bruto bulanan)</option>
            </SelectField>
            {regime !== "NONE" && <TextField label="Tarif (%)" required inputMode="decimal" value={rate} onChange={(e) => setRate(e.target.value)} error={a.fe.rateBps} hint="Contoh: isi sesuai ketentuan yang berlaku bagi perusahaan Anda (2 desimal)" />}
          </div>
        </Dialog>
      )}
    </>
  );
}

/** Masukan tahunan estimasi PPh badan (koreksi fiskal, kompensasi rugi, pengurang pajak). */
export function TaxYearInputButton({ year, input }: { year: number; input: { fiscalCorrection: number; lossCompensation: number; facilityReduction: number; note: string | null } }) {
  const [open, setOpen] = useState(false);
  const a = useAction("Masukan pajak tahunan disimpan.");
  const [fc, setFc] = useState<number | null>(input.fiscalCorrection);
  const [neg, setNeg] = useState(input.fiscalCorrection < 0);
  const [lc, setLc] = useState<number | null>(input.lossCompensation);
  const [fr, setFr] = useState<number | null>(input.facilityReduction);
  const [note, setNote] = useState(input.note ?? "");
  return (
    <>
      <Button size="sm" onClick={() => setOpen(true)}>Masukan tahun {year}</Button>
      {open && (
        <Dialog open onClose={() => !a.busy && setOpen(false)} title={`Masukan pajak tahun ${year}`} description="Angka yang tidak dapat diturunkan dari pembukuan — dari akuntan/konsultan pajak. Tercatat di audit."
          footer={<><Button onClick={() => setOpen(false)} disabled={a.busy}>Batal</Button><Button variant="primary" loading={a.busy} onClick={async () => { if (await a.run(() => api("/api/finance/taxes/year-input", { method: "PUT", body: { year, fiscalCorrection: (fc ?? 0) * (neg ? -1 : 1), lossCompensation: lc ?? 0, facilityReduction: fr ?? 0, note } }))) setOpen(false); }}>Simpan</Button></>}>
          <div className="space-y-4">
            {a.error && <Notice tone="danger">{a.error}</Notice>}
            <div className="grid gap-4 sm:grid-cols-[1fr_auto]">
              <MoneyInput label="Koreksi fiskal neto" value={fc} onChange={setFc} error={a.fe.fiscalCorrection} hint="Positif menambah, negatif mengurangi penghasilan kena pajak" />
              <label className="mt-7 flex items-center gap-2 text-sm"><input type="checkbox" checked={neg} onChange={(e) => setNeg(e.target.checked)} /> Negatif (mengurangi)</label>
            </div>
            <MoneyInput label="Kompensasi kerugian fiskal yang dipakai" value={lc} onChange={setLc} error={a.fe.lossCompensation} />
            <MoneyInput label="Pengurang pajak terutang (fasilitas)" value={fr} onChange={setFr} error={a.fe.facilityReduction} hint="Dihitung akuntan; tidak melebihi pajak sebelum pengurang" />
            <TextAreaField label="Catatan" rows={2} value={note} onChange={(e) => setNote(e.target.value)} error={a.fe.note} />
          </div>
        </Dialog>
      )}
    </>
  );
}

/** Catat jurnal penyesuaian PPh badan (nominal dihitung ulang di server). */
export function PostTaxJournalButton({ year, month, description }: { year: number; month: number | null; description: string }) {
  const [open, setOpen] = useState(false);
  const a = useAction("Jurnal PPh dicatat.");
  return (
    <>
      <Button variant="primary" size="sm" onClick={() => setOpen(true)}>Catat jurnal penyesuaian</Button>
      <ConfirmDialog open={open} onClose={() => !a.busy && setOpen(false)} loading={a.busy} confirmLabel="Ya, catat jurnal" title="Catat jurnal PPh?"
        description={`${description}. Nominal dihitung ulang server dari pembukuan dan masukan terakhir. Koreksi lewat pembalikan.`}
        onConfirm={async () => { if (await a.run(() => api("/api/finance/taxes/corporate-journal", { body: { year, ...(month ? { month } : {}) } }))) setOpen(false); }}>
        {a.message && <Notice tone="danger">{a.message}</Notice>}
      </ConfirmDialog>
    </>
  );
}

/** Setoran PPN / PPh badan (kas keluar; utang pajak berkurang). */
export function TaxPaymentButton() {
  const [open, setOpen] = useState(false);
  return (
    <>
      <Button variant="primary" onClick={() => setOpen(true)}>Catat setoran pajak</Button>
      {open && <TaxPaymentDialog onClose={() => setOpen(false)} />}
    </>
  );
}
interface TaxForm { kind: string; taxPeriod: string; entryDate: string; cashAccountId: string; amount: number | null; reference: string }
interface PendingTax extends PendingBase { form: TaxForm; proofId: string | null; proofName: string | null }
interface SimilarTax { id: string; kind: "PPN" | "PPH_BADAN"; entryDate: string; amount: number; reference: string | null; description: string; accountName: string; createdByName: string; createdAt: string; matchedBy: "NTPN" | "MASA_NOMINAL_TANGGAL" }
const PENDING_TAX = "fms:pending-taxpay";
const jam = (iso: string) => new Date(iso).toLocaleTimeString("id-ID", { timeZone: "Asia/Jakarta", hour: "2-digit", minute: "2-digit", hour12: false });

function TaxPaymentDialog({ onClose }: { onClose: () => void }) {
  const router = useRouter();
  const toast = useToast();
  const [accounts, setAccounts] = useState<CashAccountOptionDto[]>([]);
  useEffect(() => { let live = true; api<CashAccountOptionDto[]>("/api/finance/cash-accounts/options").then((x) => { if (live) setAccounts(x); }, () => undefined); return () => { live = false; }; }, []);
  const blank = (): TaxForm => ({ kind: "PPN", taxPeriod: "", entryDate: today(), cashAccountId: "", amount: null, reference: "" });
  // Pengiriman sebelumnya yang belum terkonfirmasi (koneksi putus / halaman dimuat ulang) → ID permintaan, isian, dan bukti yang sudah terunggah dipulihkan.
  const [restored, setRestored] = useState<PendingTax | null>(() => loadPending<PendingTax>(PENDING_TAX));
  const [key, setKey] = useState<string>(() => restored?.key ?? newRequestId());
  const [f, setFRaw] = useState<TaxForm>(() => restored?.form ?? blank());
  const [proof, setProof] = useState<File | null>(null);
  const [proofId, setProofId] = useState<string | null>(restored?.proofId ?? null); // berkas yang sudah terunggah (dipakai ulang saat kirim ulang)
  const [proofName, setProofName] = useState<string | null>(restored?.proofName ?? null);
  const [uploadedSig, setUploadedSig] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [netErr, setNetErr] = useState(false);
  const [fe, setFe] = useState<Record<string, string>>({});
  const [dup, setDup] = useState<SimilarTax | null>(null);
  const [confirmDup, setConfirmDup] = useState(false);
  const [dupReason, setDupReason] = useState("");
  const [recovery, setRecovery] = useState<{ state: "checking" | "notsaved" | "saved"; entry?: CashEntryDto } | null>(null);
  // Mengubah isian membatalkan peringatan "serupa" (isi permintaan sudah berbeda).
  const setF = (v: TaxForm) => { setFRaw(v); setDup(null); setConfirmDup(false); };

  async function checkStatus() {
    setRecovery({ state: "checking" });
    try {
      const e = await api<CashEntryDto | null>(`/api/finance/taxes/payments/request/${key}`);
      setRecovery(e ? { state: "saved", entry: e } : { state: "notsaved" });
    } catch (e) { setRecovery(null); setError(errorMessage(e)); }
  }
  function startFresh() {
    clearPending(PENDING_TAX);
    setRestored(null); setKey(newRequestId()); setFRaw(blank()); setProof(null); setProofId(null); setProofName(null); setUploadedSig(null);
    setRecovery(null); setError(null); setNetErr(false); setDup(null); setConfirmDup(false); setDupReason("");
  }
  async function submit(confirm = false) {
    setBusy(true); setError(null); setFe({}); setNetErr(false);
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
      savePending<PendingTax>(PENDING_TAX, { key, savedAt: Date.now(), form: f, proofId: proofFileId, proofName: proof?.name ?? proofName });
      await api("/api/finance/taxes/payments", { body: { ...f, amount: f.amount ?? 0, cashAccountId: f.cashAccountId || accounts[0]?.id, proofFileId, requestKey: key, confirmDuplicate: confirm, duplicateReason: confirm ? dupReason : undefined } });
      clearPending(PENDING_TAX);
      toast.success("Setoran pajak dicatat."); router.refresh(); onClose();
    } catch (e) {
      if (e instanceof ApiClientError) {
        const unknownOutcome = e.status === 0 || e.status >= 500 || e.details.reason === "REQUEST_KEY_MISMATCH"; // mungkin sudah tersimpan
        if (!unknownOutcome) clearPending(PENDING_TAX);
        if (e.code === "DUPLICATE_SUSPECTED") { setDup(e.details.similar as SimilarTax); setConfirmDup(false); setDupReason(""); return; }
        if (e.status === 0 || e.status >= 500) setNetErr(true);
        setFe(e.fieldErrors);
        setError(Object.keys(e.fieldErrors).length ? null : errorMessage(e));
      } else setError(errorMessage(e));
    } finally { setBusy(false); }
  }
  const saved = recovery?.state === "saved" ? recovery.entry! : null;
  const primary = saved
    ? <Button variant="primary" onClick={() => { clearPending(PENDING_TAX); router.refresh(); onClose(); }}>Selesai</Button>
    : confirmDup
      ? <Button variant="primary" loading={busy} disabled={dupReason.trim().length < 5} onClick={() => void submit(true)}>Simpan sebagai setoran terpisah</Button>
      : <Button variant="primary" loading={busy} disabled={!!dup} onClick={() => void submit(false)}>Simpan</Button>;
  return (
    <Dialog open onClose={() => !busy && onClose()} title="Catat setoran pajak" description="Uang keluar untuk membayar pajak yang sudah dititipkan (bukan beban). Bukti (billing/NTPN) wajib untuk nominal di atas Rp1.000.000."
      footer={<><Button onClick={onClose} disabled={busy}>Batal</Button>{primary}</>}>
      <PendingRequestNotices noun="setoran" recovery={recovery} networkError={netErr} onCheck={() => void checkStatus()} onFresh={startFresh}
        restoredSummary={restored ? <>Pengiriman {formatRupiah(restored.form.amount ?? 0, "PLAIN")} (NTPN {restored.form.reference || "—"}) tanggal {formatDateLong(restored.form.entryDate)}</> : null}
        savedDetail={saved ? <>{saved.description}: {formatRupiah(saved.amount, "PLAIN")} dari {saved.cashAccountName} tanggal {formatDateLong(saved.entryDate)} (NTPN {saved.reference}), dicatat oleh {saved.createdByName}{saved.reversedByEntryId ? " — sudah DIBALIK" : ""}.</> : null} />
      <div className={saved ? "pointer-events-none grid gap-4 opacity-50 sm:grid-cols-2" : "grid gap-4 sm:grid-cols-2"} aria-disabled={!!saved}>
        {error && !dup && !netErr && <div className="sm:col-span-2"><Notice tone="danger">{error}</Notice></div>}
        <SelectField label="Jenis" value={f.kind} onChange={(e) => setF({ ...f, kind: e.target.value })}><option value="PPN">PPN (kurangi utang PPN)</option><option value="PPH_BADAN">PPh badan (angsuran / kurang bayar)</option></SelectField>
        <TextField label="Masa / tahun pajak" required value={f.taxPeriod} onChange={(e) => setF({ ...f, taxPeriod: e.target.value })} placeholder="2026-01 atau 2026" error={fe.taxPeriod} />
        <TextField label="Tanggal setor" type="date" required value={f.entryDate} max={today()} onChange={(e) => setF({ ...f, entryDate: e.target.value })} error={fe.entryDate} />
        <SelectField label="Dibayar dari" value={f.cashAccountId} onChange={(e) => setF({ ...f, cashAccountId: e.target.value })} error={fe.cashAccountId}>
          {accounts.map((x) => <option key={x.id} value={x.id}>{x.name}</option>)}
        </SelectField>
        <MoneyInput label="Nominal" required value={f.amount} onChange={(v) => setF({ ...f, amount: v })} error={fe.amount} />
        <TextField label="NTPN / ID billing" required value={f.reference} onChange={(e) => setF({ ...f, reference: e.target.value })} error={fe.reference} hint="Catat setelah uang benar-benar dibayarkan. NTPN terbit setelah pembayaran berhasil; kode billing saja belum membuktikan pembayaran." />
        <div className="sm:col-span-2">
          <label htmlFor="taxproof" className="mb-1.5 block text-sm font-medium text-ink-soft">Bukti setor (wajib di atas Rp 1.000.000)</label>
          <input id="taxproof" type="file" accept="image/png,image/jpeg,application/pdf" onChange={(e) => { setProof(e.target.files?.[0] ?? null); setDup(null); setConfirmDup(false); if (e.target.files?.[0]) { setProofId(null); setProofName(null); setUploadedSig(null); } }} className={FILE_INPUT} />
          {!proof && proofId && <p className="mt-1 text-xs text-emerald-700">Bukti terlampir{proofName ? `: ${proofName}` : ""} (sudah terunggah; dipakai kembali saat kirim ulang).</p>}
          {fe.proofFileId && <p role="alert" className="mt-1 text-xs font-medium text-brand-700">{fe.proofFileId}</p>}
        </div>
      </div>
      {dup && (
        <div className="mt-4 space-y-3" data-testid="tax-similar">
          <Notice tone="warn">
            <p className="font-semibold">{dup.matchedBy === "NTPN" ? "NTPN / ID billing ini sudah tercatat" : "Setoran serupa sudah tercatat"}</p>
            <p className="mt-1">{dup.description}: {formatRupiah(dup.amount, "PLAIN")} dari {dup.accountName} pada {formatDateLong(dup.entryDate)}, dicatat oleh {dup.createdByName} pukul {jam(dup.createdAt)} WIB{dup.reference ? ` (NTPN ${dup.reference})` : ""}.</p>
            <p className="mt-1">{dup.matchedBy === "NTPN" ? "Satu NTPN hanya untuk satu setoran ke negara; mencatatnya dua kali hampir pasti ganda." : "Masa pajak, nominal, dan tanggal sama persis."} Periksa sebelum melanjutkan.</p>
            <div className="mt-2 flex flex-wrap gap-2">
              <a href="/taxes" target="_blank" rel="noopener noreferrer" className="inline-flex h-8 items-center rounded-md border border-line bg-surface px-3 text-sm font-medium hover:bg-canvas">Lihat setoran sebelumnya</a>
              {!confirmDup && <Button size="sm" onClick={() => setConfirmDup(true)}>Tetap catat sebagai setoran terpisah</Button>}
            </div>
          </Notice>
          {confirmDup && <TextAreaField label="Alasan setoran terpisah" required rows={2} value={dupReason} onChange={(e) => setDupReason(e.target.value)} error={fe.duplicateReason} hint="Mis. setoran kedua untuk kurang bayar yang berbeda. Alasan tercatat di audit log." />}
        </div>
      )}
    </Dialog>
  );
}

/** Lengkapi nomor bukti potong yang baru diterima. */
export function WithholdingRefButton({ paymentId }: { paymentId: string }) {
  const [open, setOpen] = useState(false);
  const [ref, setRef] = useState("");
  const a = useAction("Nomor bukti potong disimpan.");
  return (
    <>
      <Button size="sm" onClick={() => setOpen(true)}>Isi nomor</Button>
      {open && (
        <Dialog open onClose={() => !a.busy && setOpen(false)} title="Nomor bukti potong" description="Hanya dapat diisi sekali. Untuk koreksi, balikkan pembayaran lalu catat ulang."
          footer={<><Button onClick={() => setOpen(false)} disabled={a.busy}>Batal</Button><Button variant="primary" loading={a.busy} onClick={async () => { if (await a.run(() => api(`/api/payments/${paymentId}/withholding-ref`, { method: "PUT", body: { ref } }))) setOpen(false); }}>Simpan</Button></>}>
          <div className="space-y-3">
            {a.error && <Notice tone="danger">{a.error}</Notice>}
            <TextField label="Nomor bukti potong" required value={ref} onChange={(e) => setRef(e.target.value)} error={a.fe.ref} />
          </div>
        </Dialog>
      )}
    </>
  );
}
