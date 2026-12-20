"use client";
import { useRouter } from "next/navigation";
import { useState } from "react";
import { Button } from "@/components/ui/button";
import { Dialog } from "@/components/ui/dialog";
import { TextAreaField, TextField } from "@/components/ui/field";
import { Notice } from "@/components/ui/card";
import { Table, TableWrap, Td, Th } from "@/components/ui/table";
import { useToast } from "@/components/ui/toast";
import { ApiClientError, api, errorMessage } from "@/lib/api-client";
import { formatRupiah } from "@/lib/finance/money";
import { formatDateShort } from "@/lib/format";
import type { ImportKind, ImportPreviewDto, ImportRowDto, InventoryLineDto, SubledgerJournalDto } from "@/server/services/accrual-opening";

const rp = (n: number) => formatRupiah(n, "PLAIN");
const newKey = () => crypto.randomUUID();

function useAction() {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [fe, setFe] = useState<Record<string, string>>({});
  async function run(fn: () => Promise<void>): Promise<boolean> {
    setBusy(true); setError(null); setFe({});
    try { await fn(); return true; }
    catch (e) { setFe(e instanceof ApiClientError ? e.fieldErrors : {}); setError(errorMessage(e)); return false; }
    finally { setBusy(false); }
  }
  return { busy, error, fe, run, reset: () => { setError(null); setFe({}); } };
}

async function uploadProof(file: File): Promise<string> {
  const fd = new FormData(); fd.append("file", file);
  let res: Response;
  try { res = await fetch("/api/finance/proof", { method: "POST", body: fd }); } catch { throw new ApiClientError("Tidak dapat terhubung ke server. Periksa koneksi Anda.", 0, "NETWORK"); }
  const j = await res.json();
  if (!res.ok) throw new ApiClientError(j.error?.message ?? "Gagal mengunggah bukti.", res.status, j.error?.code ?? "UNKNOWN", j.error?.fieldErrors);
  return j.data.id as string;
}

// ───────────────────────────── inventarisasi per baris ─────────────────────────────

export function InventoryEditButton({ line }: { line: InventoryLineDto }) {
  const router = useRouter();
  const toast = useToast();
  const [open, setOpen] = useState(false);
  const [form, setForm] = useState({ programStart: line.plan?.programStart ?? "", programEnd: line.plan?.programEnd ?? "", reason: "" });
  const a = useAction();
  const correction = !!line.plan;
  async function save() {
    const ok = await a.run(async () => {
      await api("/api/finance/accrual-opening/inventory", { body: { lines: [{ itemId: line.itemId, programStart: form.programStart, programEnd: form.programEnd }], ...(correction ? { reason: form.reason } : {}) } });
    });
    if (ok) { toast.success("Periode program disimpan."); setOpen(false); router.refresh(); }
  }
  return (
    <>
      <Button size="sm" onClick={() => { a.reset(); setOpen(true); }}>{correction ? "Koreksi" : "Isi periode"}</Button>
      <Dialog open={open} onClose={() => !a.busy && setOpen(false)} title={`${correction ? "Koreksi" : "Isi"} periode program ${line.invoiceNumber} baris ${line.lineNo}`}
        description={`${line.description} — DPP ${rp(line.dpp)}, invoice ${formatDateShort(line.invoiceDate)}. ${correction ? "Koreksi berlaku sejak tanggal invoice (menggantikan jadwal lama) dan mengubah pendapatan diterima di muka saldo awal." : "Bagian program sebelum tanggal mulai buku akrual sudah diakui di buku kas."}`}
        footer={<><Button onClick={() => setOpen(false)} disabled={a.busy}>Batal</Button><Button variant="primary" loading={a.busy} disabled={!form.programStart || !form.programEnd || (correction && form.reason.trim().length < 5)} onClick={() => void save()}>Simpan</Button></>}>
        <div className="grid gap-3 sm:grid-cols-2" data-testid="inventory-dialog">
          {a.error && <div className="sm:col-span-2"><Notice tone="danger">{a.error}</Notice></div>}
          <TextField label="Mulai program" type="date" required value={form.programStart} onChange={(e) => setForm({ ...form, programStart: e.target.value })} error={a.fe["lines.0.programStart"]} />
          <TextField label="Selesai program" type="date" required value={form.programEnd} onChange={(e) => setForm({ ...form, programEnd: e.target.value })} error={a.fe["lines.0.programEnd"]} />
          {correction && <div className="sm:col-span-2"><TextAreaField label="Alasan koreksi" required value={form.reason} onChange={(e) => setForm({ ...form, reason: e.target.value })} error={a.fe.reason} hint="Minimal 5 karakter; tercatat di audit log." /></div>}
        </div>
      </Dialog>
    </>
  );
}

// ───────────────────────────── impor CSV ─────────────────────────────

const IMPORT_TITLE: Record<ImportKind, string> = {
  programs: "Impor G0-1 — inventarisasi periode program", bills: "Impor G0-3 — tagihan pemasok pembuka", accrued: "Impor G0-4 — beban masih harus dibayar pembuka", prepaid: "Impor G0-5 — pembayaran di muka 2026",
};
const IMPORT_FORMAT: Record<ImportKind, string> = {
  programs: "nomor_invoice;no_baris;tanggal_mulai;tanggal_selesai;catatan",
  bills: "pemasok;npwp;no_tagihan;tanggal_tagihan;jatuh_tempo;kode_akun;nominal;ppn_masukan;keterangan",
  accrued: "kode_akun;nominal;keterangan",
  prepaid: "tanggal_bayar;nominal;kode_akun;manfaat_mulai;manfaat_selesai;keterangan",
};
const rowText = (r: ImportRowDto) => Object.entries(r).filter(([k]) => !["rowNo", "ok", "message", "candidates", "needsPick", "groupKey", "entryId"].includes(k) && r[k] !== undefined && r[k] !== null && r[k] !== "").map(([, v]) => String(v)).join(" · ");

export function OpeningImportButton({ kind, label }: { kind: ImportKind; label?: string }) {
  const router = useRouter();
  const toast = useToast();
  const [open, setOpen] = useState(false);
  const [csv, setCsv] = useState("");
  const [preview, setPreview] = useState<ImportPreviewDto | null>(null);
  const [reason, setReason] = useState("");
  const [proof, setProof] = useState<File | null>(null);
  const [proofId, setProofId] = useState<string | null>(null);
  const [confirmVendors, setConfirmVendors] = useState(false);
  const [picks, setPicks] = useState<Record<string, string>>({});
  const [key, setKey] = useState(newKey);
  const a = useAction();

  const body = (pid: string | null) => ({
    kind, csv, ...(kind === "programs" && reason.trim() ? { reason: reason.trim() } : {}),
    ...(kind === "bills" ? { ...(pid ? { proofFileId: pid } : {}), confirmNewVendors: confirmVendors } : {}),
    ...(kind === "prepaid" && Object.keys(picks).length ? { picks } : {}),
  });
  async function doPreview(pid = proofId) {
    await a.run(async () => { setPreview(await api<ImportPreviewDto>("/api/finance/accrual-opening/import/preview", { body: body(pid) })); });
  }
  async function commit() {
    const ok = await a.run(async () => {
      let pid = proofId;
      if (kind === "bills" && proof && !pid) { pid = await uploadProof(proof); setProofId(pid); }
      const r = await api<{ result: Record<string, number>; replayed: boolean }>("/api/finance/accrual-opening/import", { body: { ...body(pid), requestKey: key } });
      toast.success(`Impor diterapkan: ${Object.entries(r.result).map(([k, v]) => `${k} ${v}`).join(", ")}${r.replayed ? " (sudah tercatat sebelumnya)" : ""}.`);
    });
    if (ok) { setOpen(false); setCsv(""); setPreview(null); setKey(newKey()); router.refresh(); }
  }
  async function readFile(f: File | undefined) {
    if (!f) return;
    setCsv(await f.text()); setPreview(null); setKey(newKey());
  }
  const pendingProof = kind === "bills" && !proof && !proofId;
  const canCommit = !!preview && preview.errors === 0 && !pendingProof && !(kind === "bills" && (preview.newVendors?.length ?? 0) > 0 && !confirmVendors);
  return (
    <>
      <Button size="sm" onClick={() => { a.reset(); setOpen(true); }}>{label ?? "Impor CSV"}</Button>
      <Dialog open={open} onClose={() => !a.busy && setOpen(false)} title={IMPORT_TITLE[kind]} size="xl"
        description={`UTF-8, pemisah ";", tanggal YYYY-MM-DD, nominal tanpa titik/koma. Kepala kolom: ${IMPORT_FORMAT[kind]}. Semua baris diterapkan sekaligus atau tidak sama sekali.`}
        footer={<><Button onClick={() => setOpen(false)} disabled={a.busy}>Tutup</Button><Button disabled={!csv || a.busy} onClick={() => void doPreview()}>Pratinjau</Button><Button variant="primary" loading={a.busy} disabled={!canCommit} onClick={() => void commit()}>Terapkan impor</Button></>}>
        <div className="space-y-3" data-testid={`opening-import-${kind}`}>
          {a.error && <Notice tone="danger">{a.error}</Notice>}
          <label className="block text-sm">File CSV <input type="file" accept=".csv,text/csv,text/plain" className="mt-1 block text-sm" onChange={(e) => void readFile(e.target.files?.[0])} /></label>
          <TextAreaField label="Isi CSV" rows={6} value={csv} onChange={(e) => { setCsv(e.target.value); setPreview(null); setKey(newKey()); }} className="font-mono text-xs" />
          {kind === "programs" && <TextField label="Alasan koreksi bawaan (baris tanpa catatan)" value={reason} onChange={(e) => { setReason(e.target.value); setPreview(null); setKey(newKey()); }} hint="Wajib untuk baris yang mengoreksi periode yang sudah tercatat, bila kolom catatan kosong." />}
          {kind === "bills" && (
            <label className="block text-sm">Bukti: daftar G0-3 bertanda tangan (PDF/gambar)<span className="text-brand-600"> *</span>
              <input type="file" accept="application/pdf,image/png,image/jpeg" className="mt-1 block text-sm" onChange={(e) => { setProof(e.target.files?.[0] ?? null); setProofId(null); setKey(newKey()); }} />
              {a.fe.proofFileId && <span role="alert" className="mt-1 block text-xs font-medium text-brand-700">{a.fe.proofFileId}</span>}
            </label>
          )}
          {preview && (
            <div className="space-y-2">
              <Notice tone={preview.errors ? "warn" : "success"}>{preview.rows.length} baris{preview.groups !== undefined ? ` → ${preview.groups} tagihan` : ""}; {preview.errors ? `${preview.errors} baris belum valid — perbaiki lalu pratinjau ulang.` : "semua valid."}</Notice>
              {!!preview.newVendors?.length && (
                <div className="rounded-md border border-line p-3 text-sm" data-testid="new-vendors">
                  <p className="font-medium">Pemasok baru yang akan dibuat:</p>
                  <ul className="ml-5 list-disc">{preview.newVendors.map((v) => <li key={v.name}>{v.name}{v.npwp ? ` (NPWP ${v.npwp})` : ""}</li>)}</ul>
                  <label className="mt-2 flex items-center gap-2"><input type="checkbox" checked={confirmVendors} onChange={(e) => { setConfirmVendors(e.target.checked); setKey(newKey()); }} />Saya sudah memeriksa; buat pemasok baru ini</label>
                </div>
              )}
              <TableWrap><Table>
                <thead><tr><Th>Baris</Th><Th>Isi</Th><Th>Hasil</Th></tr></thead>
                <tbody>{preview.rows.map((r) => (
                  <tr key={r.rowNo} data-testid="import-row">
                    <Td>{r.rowNo}</Td>
                    <Td className="text-xs">{rowText(r)}</Td>
                    <Td className={r.ok ? "text-xs" : "text-xs font-medium text-brand-700"}>
                      {r.message}
                      {Array.isArray(r.candidates) && r.candidates.length > 1 && (
                        <select aria-label={`Entri kas baris ${r.rowNo}`} className="mt-1 block w-full rounded border border-line bg-surface text-xs" value={picks[String(r.rowNo)] ?? (r.entryId as string | undefined) ?? ""}
                          onChange={(e) => { setPicks({ ...picks, [String(r.rowNo)]: e.target.value }); setPreview(null); setKey(newKey()); }}>
                          <option value="">— pilih entri kas —</option>
                          {(r.candidates as { id: string; description: string; cashAccount: string; createdBy: string }[]).map((c) => <option key={c.id} value={c.id}>{c.description} · {c.cashAccount} · {c.createdBy}</option>)}
                        </select>
                      )}
                    </Td>
                  </tr>
                ))}</tbody>
              </Table></TableWrap>
            </div>
          )}
        </div>
      </Dialog>
    </>
  );
}

// ───────────────────────────── kunci & buka kembali ─────────────────────────────

export function LockOpeningButton({ previewHash, journals, none, disabled, withoutPlan }: {
  previewHash: string; journals: SubledgerJournalDto[]; none: { bills: boolean; accrued: boolean; prepaid: boolean }; disabled: boolean; withoutPlan: number;
}) {
  const router = useRouter();
  const toast = useToast();
  const [open, setOpen] = useState(false);
  const [confirmed, setConfirmed] = useState<Set<string>>(new Set());
  const [inventory, setInventory] = useState(false);
  const [decl, setDecl] = useState({ bills: false, accrued: false, prepaid: false });
  const [reason, setReason] = useState("");
  const a = useAction();
  const ready = inventory && reason.trim().length >= 5 && journals.every((j) => confirmed.has(j.sourceId)) && (!none.bills || decl.bills) && (!none.accrued || decl.accrued) && (!none.prepaid || decl.prepaid);
  async function lock() {
    const ok = await a.run(async () => {
      await api("/api/finance/accrual-opening/lock", {
        body: { reason, expectedHash: previewHash, confirmedJournals: [...confirmed], inventoryComplete: true, none: Object.fromEntries(Object.entries(decl).filter(([k]) => none[k as keyof typeof none])) },
      });
    });
    if (ok) { toast.success("Saldo awal akrual dikunci."); setOpen(false); router.refresh(); }
  }
  const toggle = (id: string) => setConfirmed((s) => { const n = new Set(s); if (n.has(id)) n.delete(id); else n.add(id); return n; });
  return (
    <>
      <Button variant="primary" disabled={disabled} onClick={() => { a.reset(); setOpen(true); }}>Kunci saldo awal akrual</Button>
      <Dialog open={open} onClose={() => !a.busy && setOpen(false)} title="Kunci saldo awal akrual" size="lg"
        description="Setelah dikunci: tanggal mulai buku akrual, tagihan/jurnal/jadwal pembuka, dan periode program invoice sebelum tanggal mulai beku. Foto angka + hash disimpan dan diperiksa ulang."
        footer={<><Button onClick={() => setOpen(false)} disabled={a.busy}>Batal</Button><Button variant="primary" loading={a.busy} disabled={!ready} onClick={() => void lock()}>Kunci sekarang</Button></>}>
        <div className="space-y-3 text-sm" data-testid="lock-dialog">
          {a.error && <Notice tone="danger">{a.error}</Notice>}
          {journals.length > 0 && (
            <fieldset className="rounded-md border border-line p-3">
              <legend className="px-1 font-medium">Jurnal manual kas yang saldonya diganti sub-buku (konfirmasi satu per satu)</legend>
              {journals.map((j) => (
                <label key={j.sourceId} className="flex items-start gap-2 py-1">
                  <input type="checkbox" checked={confirmed.has(j.sourceId)} onChange={() => toggle(j.sourceId)} aria-label={`Konfirmasi ${j.label}`} />
                  <span>{j.label} ({formatDateShort(j.date)}): {j.lines.map((l) => `${l.code} ${l.debit ? `D ${rp(l.debit)}` : `K ${rp(l.credit)}`}`).join(", ")}</span>
                </label>
              ))}
            </fieldset>
          )}
          <label className="flex items-start gap-2"><input type="checkbox" checked={inventory} onChange={(e) => setInventory(e.target.checked)} />
            <span>Inventarisasi periode program sudah lengkap. Baris invoice sebelum tanggal mulai tanpa periode ({withoutPlan} baris) dianggap selesai di buku kas.</span></label>
          {none.bills && <label className="flex items-start gap-2"><input type="checkbox" checked={decl.bills} onChange={(e) => setDecl({ ...decl, bills: e.target.checked })} /><span>Tidak ada tagihan pemasok belum dibayar per tanggal saldo awal.</span></label>}
          {none.accrued && <label className="flex items-start gap-2"><input type="checkbox" checked={decl.accrued} onChange={(e) => setDecl({ ...decl, accrued: e.target.checked })} /><span>Tidak ada beban masih harus dibayar tanpa tagihan.</span></label>}
          {none.prepaid && <label className="flex items-start gap-2"><input type="checkbox" checked={decl.prepaid} onChange={(e) => setDecl({ ...decl, prepaid: e.target.checked })} /><span>Tidak ada pembayaran di muka yang manfaatnya melewati tanggal saldo awal.</span></label>}
          <TextAreaField label="Pernyataan / catatan" required value={reason} onChange={(e) => setReason(e.target.value)} error={a.fe.reason} hint="Minimal 5 karakter; tersimpan bersama foto saldo awal dan audit log." />
        </div>
      </Dialog>
    </>
  );
}

export function ReopenOpeningButton() {
  const router = useRouter();
  const toast = useToast();
  const [open, setOpen] = useState(false);
  const [reason, setReason] = useState("");
  const a = useAction();
  async function reopen() {
    const ok = await a.run(async () => { await api("/api/finance/accrual-opening/reopen", { body: { reason } }); });
    if (ok) { toast.success("Kunci saldo awal akrual dibuka kembali."); setOpen(false); router.refresh(); }
  }
  return (
    <>
      <Button onClick={() => { a.reset(); setOpen(true); }}>Buka kunci</Button>
      <Dialog open={open} onClose={() => !a.busy && setOpen(false)} title="Buka kembali kunci saldo awal akrual"
        description="Data pembuka dapat diubah lagi dan periode kas sebelum tanggal mulai dapat dibuka kembali. Kunci ulang setelah koreksi selesai."
        footer={<><Button onClick={() => setOpen(false)} disabled={a.busy}>Batal</Button><Button variant="danger" loading={a.busy} disabled={reason.trim().length < 5} onClick={() => void reopen()}>Buka kunci</Button></>}>
        {a.error && <Notice tone="danger">{a.error}</Notice>}
        <TextAreaField label="Alasan" required value={reason} onChange={(e) => setReason(e.target.value)} error={a.fe.reason} />
      </Dialog>
    </>
  );
}
