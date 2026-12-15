"use client";
import { useRouter } from "next/navigation";
import { useEffect, useState } from "react";
import { Plus, Trash2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { ConfirmDialog, Dialog } from "@/components/ui/dialog";
import { SelectField, TextAreaField, TextField } from "@/components/ui/field";
import { MoneyInput } from "@/components/ui/money-input";
import { Notice } from "@/components/ui/card";
import { FILE_INPUT } from "@/components/ui/styles";
import { useToast } from "@/components/ui/toast";
import { ApiClientError, api, errorMessage } from "@/lib/api-client";
import { newRequestId } from "@/lib/request-id";
import { clearPending, loadPending, savePending, type PendingBase } from "@/lib/pending-request";
import { ACCRUAL_MATERIALITY, PROOF_REQUIRED_ABOVE } from "@/lib/accounting/limits";
import { formatRupiah } from "@/lib/finance/money";
import { formatDateLong } from "@/lib/format";
import type { CashAccountOptionDto, CashEntryDto, CoaAccountDto } from "@/lib/finance-types";
import type { LinkableEntryDto, SimilarVendorBillDto, VendorBillDto, VendorDto } from "@/server/services/vendor-bills";

const today = () => new Date(Date.now() + 7 * 3_600_000).toISOString().slice(0, 10);
const R = (n: number) => formatRupiah(n, "PLAIN");
const MATERIALITY_TEXT = "Di bawah batas materialitas (Rp500.000); boleh dicatat langsung sebagai pengeluaran kas saat dibayar.";

/** Unggah bukti (PNG/JPEG/PDF) sebagai bukti pengeluaran; mengembalikan id berkas. */
async function uploadProof(file: File): Promise<string> {
  const fd = new FormData(); fd.append("file", file);
  let res: Response;
  try { res = await fetch("/api/finance/proof", { method: "POST", body: fd }); } catch { throw new ApiClientError("Tidak dapat terhubung ke server. Periksa koneksi Anda.", 0, "NETWORK"); }
  const j = await res.json();
  if (!res.ok) throw new ApiClientError(j.error?.message ?? "Gagal mengunggah bukti.", res.status, j.error?.code ?? "UNKNOWN", j.error?.fieldErrors);
  return j.data.id as string;
}

function useAction() {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [fe, setFe] = useState<Record<string, string>>({});
  async function run(fn: () => Promise<void>): Promise<boolean> {
    setBusy(true); setError(null); setFe({});
    try { await fn(); return true; } catch (e) {
      const f = e instanceof ApiClientError ? e.fieldErrors : {};
      setFe(f); setError(Object.keys(f).length ? null : errorMessage(e)); return false;
    } finally { setBusy(false); }
  }
  return { busy, error, fe, run, reset: () => { setError(null); setFe({}); } };
}

// ───────────────────────────── Pemasok ─────────────────────────────

interface VendorForm { name: string; npwp: string; contactName: string; phone: string; email: string; address: string; internalNote: string }
const emptyVendor: VendorForm = { name: "", npwp: "", contactName: "", phone: "", email: "", address: "", internalNote: "" };

/** Tambah / ubah pemasok. Duplikat nama ditolak; NPWP/email sama minta konfirmasi. */
/**
 * K-14 (#81): `lockIdentity` — nama/NPWP pemasok bertagihan disetujui hanya dapat diubah Finance Manager/Administrator (Staf: hanya kontak).
 * `identityNotice` — penyetuju diberi tahu bahwa tagihan yang sudah disetujui tetap memakai nama/NPWP lama (salinan).
 */
export function VendorButton({ vendor, label, onSaved, size, lockIdentity, identityNotice }: { vendor?: VendorDto; label?: string; onSaved?: (v: VendorDto) => void; size?: "sm"; lockIdentity?: boolean; identityNotice?: boolean }) {
  const router = useRouter();
  const toast = useToast();
  const [open, setOpen] = useState(false);
  const [f, setF] = useState<VendorForm>(emptyVendor);
  const [dups, setDups] = useState<{ id: string; name: string; npwp: string | null }[] | null>(null);
  const a = useAction();
  const show = () => {
    setF(vendor ? { name: vendor.name, npwp: vendor.npwp ?? "", contactName: vendor.contactName ?? "", phone: vendor.phone ?? "", email: vendor.email ?? "", address: vendor.address ?? "", internalNote: vendor.internalNote ?? "" } : emptyVendor);
    setDups(null); a.reset(); setOpen(true);
  };
  async function submit(confirmDistinct = false) {
    let saved: VendorDto | null = null;
    const ok = await a.run(async () => {
      try {
        saved = await api<VendorDto>(vendor ? `/api/finance/vendors/${vendor.id}` : "/api/finance/vendors", { method: vendor ? "PUT" : "POST", body: { ...f, confirmDistinct } });
      } catch (e) {
        if (e instanceof ApiClientError && e.details.needsConfirmation) { setDups(e.details.duplicates as typeof dups); throw new ApiClientError("Ada pemasok dengan NPWP/email yang sama.", 409, "CONFLICT"); }
        throw e;
      }
    });
    if (ok && saved) { toast.success(vendor ? "Pemasok diperbarui." : "Pemasok ditambahkan."); setOpen(false); onSaved?.(saved); router.refresh(); }
  }
  const set = (k: keyof VendorForm) => (e: { target: { value: string } }) => { setF({ ...f, [k]: e.target.value }); setDups(null); };
  return (
    <>
      <Button size={size} variant={vendor ? "ghost" : "secondary"} onClick={show}>{vendor ? "Ubah" : <><Plus className="size-4" />{label ?? "Pemasok baru"}</>}</Button>
      {open && (
        <Dialog open onClose={() => !a.busy && setOpen(false)} title={vendor ? `Ubah pemasok ${vendor.name}` : "Pemasok baru"}
          footer={<><Button onClick={() => setOpen(false)} disabled={a.busy}>Batal</Button>
            {dups ? <Button variant="primary" loading={a.busy} onClick={() => void submit(true)}>Tetap simpan (pemasok berbeda)</Button>
              : <Button variant="primary" loading={a.busy} onClick={() => void submit()}>Simpan</Button>}</>}>
          <div className="grid gap-4 sm:grid-cols-2">
            {a.error && !dups && <div className="sm:col-span-2"><Notice tone="danger">{a.error}</Notice></div>}
            {dups && (
              <div className="sm:col-span-2" data-testid="vendor-duplicates"><Notice tone="warn">
                <p className="font-semibold">Ada pemasok dengan NPWP/email yang sama:</p>
                <ul className="mt-1 list-disc pl-5">{dups.map((d) => <li key={d.id}>{d.name}{d.npwp ? ` (NPWP ${d.npwp})` : ""}</li>)}</ul>
                <p className="mt-1">Pastikan ini memang pemasok berbeda sebelum menyimpan.</p>
              </Notice></div>
            )}
            {lockIdentity && <div className="sm:col-span-2" data-testid="vendor-identity-locked"><Notice tone="info">Pemasok ini sudah memiliki tagihan disetujui: nama & NPWP hanya dapat diubah Finance Manager/Administrator. Kontak, alamat, dan catatan tetap dapat Anda ubah.</Notice></div>}
            {identityNotice && <div className="sm:col-span-2"><Notice tone="info">Tagihan yang sudah disetujui tetap memakai nama & NPWP saat disetujui; perubahan berlaku untuk tagihan berikutnya.</Notice></div>}
            <TextField label="Nama pemasok" required className="sm:col-span-2" value={f.name} onChange={set("name")} error={a.fe.name} placeholder="mis. CV Sumber Rejeki" readOnly={lockIdentity} aria-readonly={lockIdentity} />
            <TextField label="NPWP" value={f.npwp} onChange={set("npwp")} error={a.fe.npwp} placeholder="Opsional" readOnly={lockIdentity} aria-readonly={lockIdentity} />
            <TextField label="Nama kontak" value={f.contactName} onChange={set("contactName")} error={a.fe.contactName} />
            <TextField label="Telepon" value={f.phone} onChange={set("phone")} error={a.fe.phone} />
            <TextField label="Email" value={f.email} onChange={set("email")} error={a.fe.email} />
            <TextAreaField label="Alamat" rows={2} className="sm:col-span-2" value={f.address} onChange={set("address")} error={a.fe.address} />
            <TextAreaField label="Catatan internal" rows={2} className="sm:col-span-2" value={f.internalNote} onChange={set("internalNote")} error={a.fe.internalNote} />
          </div>
        </Dialog>
      )}
    </>
  );
}

export function VendorArchiveButton({ vendor }: { vendor: VendorDto }) {
  const router = useRouter();
  const toast = useToast();
  const [open, setOpen] = useState(false);
  const a = useAction();
  async function submit() {
    if (await a.run(() => api(`/api/finance/vendors/${vendor.id}`, { method: "PATCH", body: { isActive: !vendor.isActive } }).then(() => undefined))) {
      toast.success(vendor.isActive ? "Pemasok diarsipkan." : "Pemasok diaktifkan kembali."); setOpen(false); router.refresh();
    }
  }
  return (
    <>
      <Button size="sm" variant="ghost" onClick={() => setOpen(true)}>{vendor.isActive ? "Arsipkan" : "Aktifkan"}</Button>
      <ConfirmDialog open={open} onClose={() => !a.busy && setOpen(false)} onConfirm={() => void submit()} loading={a.busy} confirmLabel={vendor.isActive ? "Arsipkan" : "Aktifkan"}
        title={vendor.isActive ? `Arsipkan ${vendor.name}?` : `Aktifkan ${vendor.name}?`}
        description={vendor.isActive ? "Pemasok yang diarsipkan tidak dapat dipilih untuk tagihan baru. Tagihan yang sudah ada tidak berubah." : "Pemasok dapat dipilih lagi untuk tagihan baru."}>
        {a.error && <Notice tone="danger">{a.error}</Notice>}
      </ConfirmDialog>
    </>
  );
}

// ───────────────────────────── Catat tagihan ─────────────────────────────

interface LineRow { key: number; accountId: string; amount: number | null; description: string }
let k = 0;
const blankLine = (): LineRow => ({ key: ++k, accountId: "", amount: null, description: "" });

export interface BillFormProps { vendors: VendorDto[]; accounts: CoaAccountDto[]; startDate: string; approvesDirectly: boolean }

export function VendorBillCreate(props: BillFormProps) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <Button variant="primary" onClick={() => setOpen(true)}><Plus className="size-4" />Catat tagihan</Button>
      {open && <VendorBillDialog {...props} onClose={() => setOpen(false)} />}
    </>
  );
}

function VendorBillDialog({ vendors: initialVendors, accounts, startDate, approvesDirectly, onClose }: BillFormProps & { onClose: () => void }) {
  const router = useRouter();
  const toast = useToast();
  const [vendors, setVendors] = useState(initialVendors);
  const [vendorId, setVendorId] = useState("");
  const [billNumber, setBillNumber] = useState("");
  const [billDate, setBillDate] = useState(today());
  const [dueDate, setDueDate] = useState("");
  const [description, setDescription] = useState("");
  const [vat, setVat] = useState<number | null>(null);
  const [lines, setLines] = useState<LineRow[]>(() => [blankLine()]);
  const [proof, setProof] = useState<File | null>(null);
  const [proofId, setProofId] = useState<string | null>(null);
  const [reqKey, setReqKey] = useState(() => newRequestId());
  const [similar, setSimilar] = useState<SimilarVendorBillDto | null>(null);
  const [confirmDup, setConfirmDup] = useState(false);
  const [dupReason, setDupReason] = useState("");
  const [netErr, setNetErr] = useState(false);
  const [checking, setChecking] = useState(false);
  const a = useAction();
  const fresh = () => { setReqKey(newRequestId()); setSimilar(null); setConfirmDup(false); setDupReason(""); setNetErr(false); };
  const usable = accounts.filter((x) => x.isActive && x.manualEntry && x.type === "BEBAN");
  const subtotal = lines.reduce((s, l) => s + (l.amount ?? 0), 0);
  const total = subtotal + (vat ?? 0);
  const opening = billDate < startDate;
  const proofRequired = total > PROOF_REQUIRED_ABOVE;
  const setLine = (key: number, patch: Partial<LineRow>) => { setLines((ls) => ls.map((l) => (l.key === key ? { ...l, ...patch } : l))); fresh(); };

  async function submit(confirm = false) {
    if (proofRequired && !proof && !proofId) { a.reset(); return void a.run(async () => { throw new ApiClientError("Bukti wajib dilampirkan.", 422, "VALIDATION", { proofFileId: `Bukti wajib untuk tagihan di atas ${R(PROOF_REQUIRED_ABOVE)}` }); }); }
    setNetErr(false);
    let saved: (VendorBillDto & { replayed?: boolean }) | null = null;
    await a.run(async () => {
      try {
        let pid = proofId;
        if (proof && !pid) { pid = await uploadProof(proof); setProofId(pid); }
        saved = await api<VendorBillDto & { replayed?: boolean }>("/api/finance/bills", { body: {
          requestKey: reqKey, vendorId, billNumber, billDate, dueDate: dueDate || null, description, vatAmount: vat ?? 0, proofFileId: pid,
          lines: lines.filter((l) => l.accountId || l.amount).map((l) => ({ accountId: l.accountId, amount: l.amount ?? 0, description: l.description })),
          ...(confirm ? { confirmDuplicate: true, duplicateReason: dupReason } : {}),
        } });
      } catch (e) {
        if (e instanceof ApiClientError && e.code === "DUPLICATE_SUSPECTED" && e.details.reason === "SIMILAR_BILL") { setSimilar(e.details.similar as SimilarVendorBillDto); setConfirmDup(false); setDupReason(""); return; }
        if (e instanceof ApiClientError && (e.status === 0 || e.status >= 500)) setNetErr(true);
        throw e;
      }
    });
    const b = saved as (VendorBillDto & { replayed?: boolean }) | null;
    if (b) {
      toast.success(b.replayed ? `Tagihan ${b.number} sudah tercatat sebelumnya (pengiriman ulang diabaikan).` : b.status === "PENDING" ? `Tagihan ${b.number} diajukan; menunggu persetujuan.` : `Tagihan ${b.number} dicatat.`);
      onClose(); router.push(`/bills/${b.id}`); router.refresh();
    }
  }
  async function checkStatus() {
    setChecking(true);
    try {
      const b = await api<VendorBillDto | null>(`/api/finance/bills/request/${reqKey}`);
      if (b) { toast.success(`Tagihan ${b.number} sudah tersimpan.`); onClose(); router.push(`/bills/${b.id}`); router.refresh(); }
      else setNetErr(false);
    } finally { setChecking(false); }
  }

  return (
    <Dialog open onClose={() => !a.busy && onClose()} title="Catat tagihan pemasok" size="xl"
      description={`Tagihan diakui sebagai beban & utang usaha pada tanggal tagihan (buku akrual); buku kas baru bergerak saat dibayar. ${approvesDirectly ? "Tagihan Anda langsung berlaku." : "Tagihan menunggu persetujuan Finance Manager."}`}
      footer={<><Button onClick={onClose} disabled={a.busy}>Batal</Button>{similar && confirmDup
        ? <Button variant="primary" loading={a.busy} disabled={dupReason.trim().length < 5} onClick={() => void submit(true)}>Simpan sebagai tagihan terpisah</Button>
        : <Button variant="primary" loading={a.busy} disabled={!!similar || total === 0} onClick={() => void submit()}>Simpan tagihan</Button>}</>}>
      <div className="space-y-4">
        {a.error && !similar && (
          <Notice tone="danger">{a.error}
            {netErr && <span className="mt-2 flex flex-wrap items-center gap-2"><span>Tagihan mungkin sudah tersimpan. Klik Simpan lagi (aman) atau</span><Button size="sm" loading={checking} onClick={() => void checkStatus()}>Periksa status</Button></span>}
          </Notice>
        )}
        {similar && (
          <div className="space-y-3" data-testid="bill-similar">
            <Notice tone="warn">
              <p className="font-semibold">Tagihan serupa sudah tercatat</p>
              <p className="mt-1">{similar.number} · no. {similar.billNumber} · {formatDateLong(similar.billDate)} · {R(similar.total)}, dicatat oleh {similar.createdByName}.</p>
              <div className="mt-2 flex flex-wrap gap-2">
                {!confirmDup && <Button size="sm" onClick={() => setConfirmDup(true)}>Tetap catat sebagai tagihan terpisah</Button>}
                <Button size="sm" onClick={fresh}>Ubah isian</Button>
              </div>
            </Notice>
            {confirmDup && <TextAreaField label="Alasan pencatatan terpisah" required rows={2} value={dupReason} onChange={(e) => setDupReason(e.target.value)} error={a.fe.duplicateReason} />}
          </div>
        )}
        <div className="grid gap-4 sm:grid-cols-3">
          <div className="sm:col-span-2">
            <SelectField label="Pemasok" required value={vendorId} onChange={(e) => { setVendorId(e.target.value); fresh(); }} error={a.fe.vendorId}>
              <option value="">Pilih pemasok…</option>
              {vendors.map((v) => <option key={v.id} value={v.id}>{v.name}{v.npwp ? ` — NPWP ${v.npwp}` : ""}</option>)}
            </SelectField>
          </div>
          <div className="flex items-end"><VendorButton size="sm" onSaved={(v) => { setVendors((vs) => [...vs, v].sort((x, y) => x.name.localeCompare(y.name))); setVendorId(v.id); fresh(); }} /></div>
          <TextField label="No. tagihan pemasok" required value={billNumber} onChange={(e) => { setBillNumber(e.target.value); fresh(); }} error={a.fe.billNumber} placeholder="mis. INV/2027/0012" />
          <TextField label="Tanggal tagihan" type="date" required value={billDate} max={today()} onChange={(e) => { setBillDate(e.target.value); fresh(); }} error={a.fe.billDate} hint="Tanggal tagihan diterima, bukan tanggal bayar" />
          <TextField label="Jatuh tempo" type="date" value={dueDate} min={billDate} onChange={(e) => { setDueDate(e.target.value); fresh(); }} error={a.fe.dueDate} hint="Kosong = sama dengan tanggal tagihan" />
        </div>
        {opening && <Notice tone="info">Tanggal sebelum {formatDateLong(startDate)}: dicatat sebagai <strong>tagihan pembuka</strong> (bagian saldo awal utang usaha buku akrual).</Notice>}
        <TextAreaField label="Keterangan" required rows={2} value={description} onChange={(e) => { setDescription(e.target.value); fresh(); }} error={a.fe.description} placeholder="mis. Sewa ruang pelatihan Januari 2027" />
        {a.fe.lines && <p role="alert" className="text-xs font-medium text-brand-700">{a.fe.lines}</p>}
        <div className="overflow-x-auto">
          <table className="w-full min-w-[40rem] text-sm">
            <thead><tr className="text-left text-xs uppercase tracking-wide text-muted"><th className="py-1 pr-2">Akun beban</th><th className="w-48 py-1 pr-2">Nominal (DPP)</th><th className="py-1 pr-2">Keterangan baris</th><th className="w-8" /></tr></thead>
            <tbody>
              {lines.map((l, i) => (
                <tr key={l.key} className="align-top">
                  <td className="py-1 pr-2">
                    <select aria-label={`Akun baris ${i + 1}`} value={l.accountId} onChange={(e) => setLine(l.key, { accountId: e.target.value })} className="h-10 w-full rounded-md border border-line bg-surface px-2 text-sm">
                      <option value="">Pilih akun…</option>
                      {usable.map((x) => <option key={x.id} value={x.id}>{x.code} — {x.name}</option>)}
                    </select>
                    {a.fe[`lines.${i}.accountId`] && <p role="alert" className="mt-1 text-xs font-medium text-brand-700">{a.fe[`lines.${i}.accountId`]}</p>}
                  </td>
                  <td className="py-1 pr-2"><MoneyInput label={`Nominal baris ${i + 1}`} className="[&>label]:sr-only" value={l.amount} onChange={(v) => setLine(l.key, { amount: v })} /></td>
                  <td className="py-1 pr-2"><input aria-label={`Keterangan baris ${i + 1}`} value={l.description} onChange={(e) => setLine(l.key, { description: e.target.value })} className="h-10 w-full rounded-md border border-line bg-surface px-2 text-sm" placeholder="Opsional" /></td>
                  <td className="py-1"><button type="button" aria-label={`Hapus baris ${i + 1}`} disabled={lines.length <= 1} onClick={() => { setLines((ls) => ls.filter((x) => x.key !== l.key)); fresh(); }} className="rounded p-2 text-brand-700 hover:bg-brand-50 disabled:opacity-30"><Trash2 className="size-4" /></button></td>
                </tr>
              ))}
            </tbody>
          </table>
          <Button size="sm" className="mt-1" onClick={() => setLines((ls) => [...ls, blankLine()])}><Plus className="size-4" />Tambah baris</Button>
        </div>
        <div className="grid gap-4 sm:grid-cols-3">
          <MoneyInput label="PPN masukan" value={vat} onChange={(v) => { setVat(v); fresh(); }} error={a.fe.vatAmount} hint="Kosongkan bila tidak ada PPN" />
          <div className="text-sm sm:col-span-2 sm:pt-7" role="status">Subtotal {R(subtotal)} + PPN {R(vat ?? 0)} = <strong data-testid="bill-total">Total {R(total)}</strong></div>
        </div>
        {total > 0 && total < ACCRUAL_MATERIALITY && <div data-testid="materiality-warning"><Notice tone="warn">{MATERIALITY_TEXT}</Notice></div>}
        <div>
          <label className="block text-sm font-medium text-ink-soft" htmlFor="bill-proof">{proofRequired ? "Bukti tagihan" : "Bukti tagihan (opsional)"}{proofRequired && <span className="text-brand-600" aria-hidden> *</span>}</label>
          <input id="bill-proof" type="file" accept="image/png,image/jpeg,application/pdf" onChange={(e) => { setProof(e.target.files?.[0] ?? null); setProofId(null); fresh(); }} className={`mt-1.5 ${FILE_INPUT}`} />
          {a.fe.proofFileId && <p role="alert" className="mt-1 text-xs font-medium text-brand-700">{a.fe.proofFileId}</p>}
          <p className="mt-1 text-xs text-muted">Scan/foto tagihan. <strong>Wajib</strong> untuk tagihan di atas {R(PROOF_REQUIRED_ABOVE)}.</p>
        </div>
      </div>
    </Dialog>
  );
}

// ───────────────────────────── Aksi tagihan ─────────────────────────────

/** Setujui / tolak (penyetuju, bukan pencatat) · tarik (pencatat, menunggu) · batalkan (penyetuju, tanpa pembayaran hidup). */
export function VendorBillActions({ bill, can }: { bill: VendorBillDto; can: { approve: boolean; withdraw: boolean; cancel: boolean } }) {
  const router = useRouter();
  const toast = useToast();
  const [dlg, setDlg] = useState<null | "approve" | "reject" | "withdraw" | "cancel">(null);
  const [reason, setReason] = useState("");
  const a = useAction();
  const close = () => { if (!a.busy) { setDlg(null); setReason(""); a.reset(); } };
  async function go(path: string, body: unknown, ok: string) {
    if (await a.run(() => api(`/api/finance/bills/${bill.id}/${path}`, { body }).then(() => undefined))) { toast.success(ok); setDlg(null); setReason(""); router.refresh(); }
  }
  const needsReason = dlg === "reject" || dlg === "cancel";
  const meta = {
    approve: { title: `Setujui tagihan ${bill.number}?`, label: "Setujui", desc: `${bill.vendorName} · ${R(bill.total)}. Setelah disetujui tagihan menjadi utang usaha (buku akrual) dan dapat dibayar.` },
    reject: { title: `Tolak tagihan ${bill.number}?`, label: "Tolak", desc: "Pencatat akan melihat alasan penolakan." },
    withdraw: { title: `Tarik tagihan ${bill.number}?`, label: "Tarik", desc: "Tagihan dibatalkan sebelum diputuskan. Nomor tagihan pemasok dapat dicatat ulang." },
    cancel: { title: `Batalkan tagihan ${bill.number}?`, label: "Batalkan tagihan", desc: "Utang usaha dan beban tagihan dibalik pada tanggal hari ini (buku akrual). Hanya bisa bila belum ada pembayaran tertaut yang berlaku/menunggu." },
  } as const;
  return (
    <div className="flex flex-wrap gap-2">
      {can.approve && <Button size="sm" variant="primary" onClick={() => setDlg("approve")}>Setujui</Button>}
      {can.approve && <Button size="sm" variant="danger" onClick={() => setDlg("reject")}>Tolak</Button>}
      {can.withdraw && <Button size="sm" onClick={() => setDlg("withdraw")}>Tarik pengajuan</Button>}
      {can.cancel && <Button size="sm" variant="danger" onClick={() => setDlg("cancel")}>Batalkan tagihan</Button>}
      {dlg && (
        <ConfirmDialog open onClose={close} loading={a.busy} tone={dlg === "approve" ? undefined : "danger"} confirmLabel={meta[dlg].label} title={meta[dlg].title} description={meta[dlg].desc}
          onConfirm={() => void go(dlg, dlg === "approve" ? {} : dlg === "withdraw" ? {} : { reason }, dlg === "approve" ? "Tagihan disetujui." : dlg === "reject" ? "Tagihan ditolak." : dlg === "withdraw" ? "Tagihan ditarik." : "Tagihan dibatalkan.")}>
          <div className="space-y-3">
            {needsReason && <TextAreaField label="Alasan" required rows={3} value={reason} onChange={(e) => setReason(e.target.value)} error={a.fe.reason} />}
            {a.error && <Notice tone="danger">{a.error}</Notice>}
          </div>
        </ConfirmDialog>
      )}
    </div>
  );
}

// ───────────────────────────── Bayar tagihan ─────────────────────────────

interface PayForm { date: string; cashAccountId: string; counterAccountId: string; amount: number | null; payee: string; description: string; reference: string }
interface PendingPay extends PendingBase { form: PayForm; proofId: string | null }

/** "Bayar tagihan": form entri kas keluar yang sudah terisi (akun beban baris tagihan, sisa, keterangan) + tautan di transaksi yang sama. */
export function PayBillButton({ bill, accounts, approvesDirectly }: { bill: VendorBillDto; accounts: CashAccountOptionDto[]; approvesDirectly: boolean }) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <Button variant="primary" size="sm" onClick={() => setOpen(true)}>Bayar tagihan</Button>
      {open && <PayBillDialog bill={bill} accounts={accounts} approvesDirectly={approvesDirectly} onClose={() => setOpen(false)} />}
    </>
  );
}

function PayBillDialog({ bill, accounts, approvesDirectly, onClose }: { bill: VendorBillDto; accounts: CashAccountOptionDto[]; approvesDirectly: boolean; onClose: () => void }) {
  const router = useRouter();
  const toast = useToast();
  const storageKey = `fms:pending-entry:bill:${bill.id}`;
  const lineAccounts = [...new Map(bill.lines.map((l) => [l.accountId, l])).values()];
  const largest = [...bill.lines].sort((x, y) => y.amount - x.amount)[0]!;
  const blank = (): PayForm => ({
    date: today(), cashAccountId: accounts.find((x) => x.isDefault && x.kind === "BANK")?.id ?? accounts[0]?.id ?? "", counterAccountId: largest.accountId,
    amount: bill.available, payee: bill.vendorName, description: `Pembayaran tagihan ${bill.number} ${bill.vendorName} no. ${bill.billNumber}`.slice(0, 300), reference: "",
  });
  const [restored] = useState<PendingPay | null>(() => loadPending<PendingPay>(storageKey));
  const [key, setKey] = useState(() => restored?.key ?? newRequestId());
  const [f, setFRaw] = useState<PayForm>(() => restored?.form ?? blank());
  const [proof, setProof] = useState<File | null>(null);
  const [proofId, setProofId] = useState<string | null>(restored?.proofId ?? null);
  const [dup, setDup] = useState<{ description: string; amount: number; entryDate: string; createdByName: string; matchedBy: string } | null>(null);
  const [confirmDup, setConfirmDup] = useState(false);
  const [dupReason, setDupReason] = useState("");
  const [netErr, setNetErr] = useState(!!restored);
  const [mismatch, setMismatch] = useState(false);
  const a = useAction();
  const setF = (v: PayForm) => { setFRaw(v); setDup(null); setConfirmDup(false); };
  /** ID permintaan sudah dipakai isi lain (mis. isian diubah setelah gangguan jaringan): pengguna memeriksa daftar pembayaran, lalu memulai pengajuan baru. */
  const restart = () => { clearPending(storageKey); setKey(newRequestId()); setNetErr(false); setMismatch(false); a.reset(); router.refresh(); };
  const proofRequired = (f.amount ?? 0) > PROOF_REQUIRED_ABOVE;

  async function submit(confirm = false) {
    if (proofRequired && !proof && !proofId) return void a.run(async () => { throw new ApiClientError("Bukti wajib dilampirkan.", 422, "VALIDATION", { proofFileId: `Bukti wajib untuk pengeluaran di atas ${R(PROOF_REQUIRED_ABOVE)}` }); });
    let done: { entry: CashEntryDto; replayed?: boolean } | null = null;
    await a.run(async () => {
      try {
        let pid = proofId;
        if (proof && !pid) { pid = await uploadProof(proof); setProofId(pid); }
        savePending<PendingPay>(storageKey, { key, savedAt: Date.now(), form: f, proofId: pid });
        done = await api<{ entry: CashEntryDto; replayed?: boolean }>(`/api/finance/bills/${bill.id}/pay`, { body: {
          entryDate: f.date, cashAccountId: f.cashAccountId, counterAccountId: f.counterAccountId, amount: f.amount ?? 0, payee: f.payee, description: f.description, reference: f.reference,
          proofFileId: pid, requestKey: key, ...(confirm ? { confirmDuplicate: true, duplicateReason: dupReason } : {}),
        } });
        clearPending(storageKey);
      } catch (e) {
        if (e instanceof ApiClientError) {
          if (e.details.reason === "REQUEST_CANCELLED") { clearPending(storageKey); setKey(newRequestId()); }
          const unknown = e.status === 0 || e.status >= 500;
          setNetErr(unknown);
          setMismatch(e.details.reason === "REQUEST_KEY_MISMATCH");
          if (!unknown && e.details.reason !== "REQUEST_KEY_MISMATCH") clearPending(storageKey);
          if (e.code === "DUPLICATE_SUSPECTED") { setDup(e.details.similar as typeof dup); setConfirmDup(false); setDupReason(""); return; }
        }
        throw e;
      }
    });
    const r = done as { entry: CashEntryDto; replayed?: boolean } | null;
    if (r) {
      toast.success(r.replayed ? "Pembayaran sudah tercatat sebelumnya (pengiriman ulang diabaikan)." : r.entry.status === "PENDING" ? "Pembayaran diajukan; menunggu persetujuan Finance Manager." : "Pembayaran dicatat dan ditautkan ke tagihan.");
      onClose(); router.refresh();
    }
  }
  return (
    <Dialog open onClose={() => !a.busy && onClose()} title={`Bayar tagihan ${bill.number}`} size="lg"
      description={`Entri kas keluar biasa (buku kas: Dr beban / Cr kas) yang otomatis ditautkan ke tagihan ini. ${approvesDirectly ? "Langsung berlaku." : "Menunggu persetujuan Finance Manager; sisa tagihan sudah dicadangkan."}`}
      footer={<><Button onClick={onClose} disabled={a.busy}>Batal</Button>{confirmDup
        ? <Button variant="primary" loading={a.busy} disabled={dupReason.trim().length < 5} onClick={() => void submit(true)}>Simpan sebagai entri terpisah</Button>
        : <Button variant="primary" loading={a.busy} disabled={!!dup} onClick={() => void submit()}>Simpan pembayaran</Button>}</>}>
      <div className="grid gap-4 sm:grid-cols-2">
        {netErr && <div className="sm:col-span-2"><Notice tone="warn">Pengiriman sebelumnya belum terkonfirmasi. Klik Simpan lagi — ID permintaan yang sama dipakai sehingga tidak tercatat dua kali.</Notice></div>}
        {a.error && !dup && <div className="sm:col-span-2"><Notice tone="danger">{a.error}</Notice></div>}
        {mismatch && (
          <div className="sm:col-span-2"><Notice tone="warn">
            Pengajuan sebelumnya mungkin sudah tercatat dengan isi lain. Tutup dialog dan periksa daftar pembayaran tagihan ini; bila belum ada, mulai pengajuan baru.
            <Button size="sm" className="mt-2" onClick={restart}>Mulai pengajuan baru</Button>
          </Notice></div>
        )}
        <p className="text-sm sm:col-span-2">Sisa tagihan {R(bill.remaining)}{bill.pendingPayment > 0 ? ` (menunggu persetujuan ${R(bill.pendingPayment)})` : ""} · dapat dibayar <strong>{R(bill.available)}</strong></p>
        <TextField label="Tanggal bayar" type="date" required value={f.date} max={today()} min={bill.isOpening ? undefined : bill.billDate} onChange={(e) => setF({ ...f, date: e.target.value })} error={a.fe.entryDate} />
        <SelectField label="Dibayar dari" required value={f.cashAccountId} onChange={(e) => setF({ ...f, cashAccountId: e.target.value })} error={a.fe.cashAccountId}>
          {accounts.map((x) => <option key={x.id} value={x.id}>{x.name}</option>)}
        </SelectField>
        <SelectField label="Kategori (akun beban tagihan)" required className="sm:col-span-2" value={f.counterAccountId} onChange={(e) => setF({ ...f, counterAccountId: e.target.value })} error={a.fe.counterAccountId}
          hint={lineAccounts.length > 1 ? "Tagihan berisi beberapa akun; satu entri memakai satu akun. Bagi menjadi beberapa pembayaran bila perlu." : undefined}>
          {lineAccounts.map((l) => <option key={l.accountId} value={l.accountId}>{l.code} — {l.name}</option>)}
        </SelectField>
        <MoneyInput label="Nominal" required value={f.amount} onChange={(v) => setF({ ...f, amount: v })} error={a.fe.amount} />
        <TextField label="Penerima" value={f.payee} onChange={(e) => setF({ ...f, payee: e.target.value })} error={a.fe.payee} />
        <TextField label="No. bukti transfer / kuitansi" value={f.reference} onChange={(e) => setF({ ...f, reference: e.target.value })} error={a.fe.reference} placeholder="Opsional" />
        <TextAreaField label="Keterangan" required rows={2} className="sm:col-span-2" value={f.description} onChange={(e) => setF({ ...f, description: e.target.value })} error={a.fe.description} />
        <div className="sm:col-span-2">
          <label className="block text-sm font-medium text-ink-soft" htmlFor="bill-pay-proof">{proofRequired ? "Bukti pembayaran" : "Bukti pembayaran (opsional)"}{proofRequired && <span className="text-brand-600" aria-hidden> *</span>}</label>
          <input id="bill-pay-proof" type="file" accept="image/png,image/jpeg,application/pdf" onChange={(e) => { setProof(e.target.files?.[0] ?? null); setProofId(null); setDup(null); }} className={`mt-1.5 ${FILE_INPUT}`} />
          {!proof && proofId && <p className="mt-1 text-xs text-emerald-700">Bukti sudah terunggah (dipakai kembali saat kirim ulang).</p>}
          {a.fe.proofFileId && <p role="alert" className="mt-1 text-xs font-medium text-brand-700">{a.fe.proofFileId}</p>}
          <p className="mt-1 text-xs text-muted">Bukti transfer/kuitansi pembayaran (bukan bukti tagihan). <strong>Wajib</strong> di atas {R(PROOF_REQUIRED_ABOVE)}.</p>
        </div>
        {dup && (
          <div className="space-y-3 sm:col-span-2" data-testid="entry-similar">
            <Notice tone="warn">
              <p className="font-semibold">{dup.matchedBy === "NO_BUKTI" ? "Nomor bukti ini sudah tercatat" : "Entri serupa sudah tercatat"}</p>
              <p className="mt-1">{dup.description}: {R(dup.amount)} pada {formatDateLong(dup.entryDate)}, oleh {dup.createdByName}.</p>
              {!confirmDup && <Button size="sm" className="mt-2" onClick={() => setConfirmDup(true)}>Tetap catat sebagai entri terpisah</Button>}
            </Notice>
            {confirmDup && <TextAreaField label="Alasan pencatatan terpisah" required rows={2} value={dupReason} onChange={(e) => setDupReason(e.target.value)} error={a.fe.duplicateReason} />}
          </div>
        )}
      </div>
    </Dialog>
  );
}

// ───────────────────────────── Tautkan entri yang sudah ada ─────────────────────────────

export function LinkEntryButton({ bill }: { bill: VendorBillDto }) {
  const router = useRouter();
  const toast = useToast();
  const [open, setOpen] = useState(false);
  const [rows, setRows] = useState<LinkableEntryDto[] | null>(null);
  const [pick, setPick] = useState<string>("");
  const [amount, setAmount] = useState<number | null>(null);
  const a = useAction();
  useEffect(() => {
    if (!open) return;
    let live = true;
    api<LinkableEntryDto[]>(`/api/finance/bills/${bill.id}?linkable=1`).then((r) => { if (live) setRows(r); }).catch(() => { if (live) setRows([]); });
    return () => { live = false; };
  }, [open, bill.id]);
  const chosen = rows?.find((r) => r.id === pick);
  async function submit() {
    if (await a.run(() => api(`/api/finance/bills/${bill.id}/link`, { body: { cashEntryId: pick, amount: amount ?? 0 } }).then(() => undefined))) {
      toast.success("Entri kas ditautkan ke tagihan."); setOpen(false); setPick(""); router.refresh();
    }
  }
  return (
    <>
      <Button size="sm" onClick={() => { setRows(null); setPick(""); setOpen(true); a.reset(); }}>Tautkan entri yang sudah ada</Button>
      {open && (
        <Dialog open onClose={() => !a.busy && setOpen(false)} title={`Tautkan pembayaran ke ${bill.number}`} size="lg"
          description="Untuk pengeluaran yang sudah dicatat di Kas & Bank sebelum tagihannya dicatat. Buku kas tidak berubah."
          footer={<><Button onClick={() => setOpen(false)} disabled={a.busy}>Batal</Button><Button variant="primary" loading={a.busy} disabled={!chosen || !amount} onClick={() => void submit()}>Tautkan</Button></>}>
          <div className="space-y-3">
            {a.error && <Notice tone="danger">{a.error}</Notice>}
            {rows === null ? <p className="text-sm text-muted">Memuat…</p> : rows.length === 0 ? <Notice tone="info">Tidak ada entri kas keluar yang cocok (akun beban sama, belum dibalik, belum ditautkan penuh).</Notice> : (
              <ul className="max-h-80 divide-y divide-line overflow-y-auto rounded-md border border-line" data-testid="linkable-entries">
                {rows.map((r) => (
                  <li key={r.id}>
                    <label className="flex cursor-pointer items-start gap-3 px-3 py-2 text-sm">
                      <input type="radio" name="entry" className="mt-1" checked={pick === r.id} onChange={() => { setPick(r.id); setAmount(Math.min(r.unlinked, bill.available)); }} />
                      <span>{formatDateLong(r.entryDate)} · {R(r.amount)}{r.unlinked < r.amount ? ` (belum ditautkan ${R(r.unlinked)})` : ""} · {r.counterCode} · {r.cashAccountName}{r.status === "PENDING" ? " · menunggu persetujuan" : ""}<span className="block text-xs text-muted">{r.description} — {r.createdByName}</span></span>
                    </label>
                  </li>
                ))}
              </ul>
            )}
            {chosen && <MoneyInput label="Nominal yang ditautkan" required value={amount} onChange={setAmount} error={a.fe.amount} hint={`Maksimal ${R(Math.min(chosen.unlinked, bill.available))}`} />}
          </div>
        </Dialog>
      )}
    </>
  );
}
