"use client";
import { useRouter } from "next/navigation";
import { FILE_INPUT } from "@/components/ui/styles";
import { useMemo, useState } from "react";
import { Button } from "@/components/ui/button";
import { ConfirmDialog, Dialog } from "@/components/ui/dialog";
import { SelectField, TextAreaField, TextField } from "@/components/ui/field";
import { MoneyInput } from "@/components/ui/money-input";
import { Notice } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { useToast } from "@/components/ui/toast";
import { ApiClientError, api, errorMessage } from "@/lib/api-client";
import { formatRupiah } from "@/lib/finance/money";
import { formatDateShort } from "@/lib/format";
import type { CoaAccountDto } from "@/lib/finance-types";
import type { AccountReconOverview, CsvPreview, StatementLineDto, StatementWorkspace } from "@/lib/bank-types";
import type { SimilarBookItemDto } from "@/server/services/bank-reconciliation";

const R = (n: number) => formatRupiah(n, "PLAIN");

function useAction(done: string | null) {
  const router = useRouter();
  const toast = useToast();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [fe, setFe] = useState<Record<string, string>>({});
  const [details, setDetails] = useState<Record<string, unknown>>({});
  async function run<T>(fn: () => Promise<T>): Promise<{ ok: true; value: T } | { ok: false }> {
    setBusy(true); setError(null); setFe({}); setDetails({});
    try { const value = await fn(); if (done) toast.success(done); router.refresh(); return { ok: true, value }; }
    catch (e) {
      const f = e instanceof ApiClientError ? e.fieldErrors : {}; setFe(f); setError(errorMessage(e)); setDetails(e instanceof ApiClientError ? e.details : {});
      if (e instanceof ApiClientError && (e.details.reason === "LINE_ENTRY_EXISTS" || e.details.reason === "LINE_HAS_PENDING_CLAIM")) router.refresh(); // keadaan baris sudah berubah (diajukan pihak lain): muat ulang tampilan
      return { ok: false };
    }
    finally { setBusy(false); }
  }
  return { busy, error, fe, details, run };
}

// ───────────────────────────── Impor rekening koran ─────────────────────────────
const COLS = (n: number) => Array.from({ length: n }, (_, i) => i);
export function ImportStatementButton({ accounts }: { accounts: AccountReconOverview[] }) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <Button variant="primary" onClick={() => setOpen(true)} disabled={accounts.length === 0}>Impor rekening koran</Button>
      {open && <ImportDialog accounts={accounts} onClose={() => setOpen(false)} />}
    </>
  );
}
function ImportDialog({ accounts, onClose }: { accounts: AccountReconOverview[]; onClose: () => void }) {
  const router = useRouter();
  const a = useAction(null);
  const [acctId, setAcctId] = useState(accounts.find((x) => x.kind === "BANK")?.accountId ?? accounts[0]!.accountId);
  const acct = accounts.find((x) => x.accountId === acctId)!;
  const [periodStart, setStart] = useState(acct.nextStart);
  const [periodEnd, setEnd] = useState("");
  const [opening, setOpening] = useState<number | null>(acct.suggestedOpening);
  const [closing, setClosing] = useState<number | null>(null);
  const [label, setLabel] = useState("");
  const [text, setText] = useState("");
  const [preview, setPreview] = useState<CsvPreview | null>(null);
  const [mapping, setMapping] = useState<CsvPreview["mapping"] | null>(null);
  function pickAccount(id: string) {
    const x = accounts.find((y) => y.accountId === id)!;
    setAcctId(id); setStart(x.nextStart); setOpening(x.suggestedOpening); setPreview(null);
  }

  async function readFile(f: File | undefined) { if (f) { setText(await f.text()); setPreview(null); setMapping(null); } }
  async function doPreview(m?: CsvPreview["mapping"]) {
    const r = await a.run(() => api<CsvPreview>("/api/finance/bank/statements/preview", { body: { text, ...(m ? { mapping: m } : {}) } }));
    if (r.ok) { setPreview(r.value); setMapping(r.value.mapping); if (r.value.firstDate && !periodEnd) setEnd(r.value.lastDate ?? ""); }
  }
  const check = preview && opening !== null && closing !== null ? opening + preview.sum - closing : null;
  async function submit() {
    const r = await a.run(() => api<{ id: string }>("/api/finance/bank/statements", { body: { cashAccountId: acctId, periodStart, periodEnd, openingBalance: opening ?? 0, closingBalance: closing ?? 0, label, csv: { text, mapping: mapping ?? undefined } } }));
    if (r.ok) { onClose(); router.push(`/reconciliation/${r.value.id}`); }
  }
  const cols = preview ? COLS(preview.headers.length) : [];
  const colSelect = (label: string, key: "date" | "description" | "reference" | "amount" | "debit" | "credit", nullable: boolean) => (
    <SelectField label={label} value={mapping?.[key] ?? ""} onChange={(e) => setMapping({ ...mapping!, [key]: e.target.value === "" ? null : Number(e.target.value) })}>
      {nullable && <option value="">— tidak ada —</option>}
      {cols.map((i) => <option key={i} value={i}>{preview!.headers[i] || `Kolom ${i + 1}`}</option>)}
    </SelectField>
  );
  return (
    <Dialog open onClose={() => !a.busy && onClose()} size="xl" title="Impor rekening koran" description="Unggah/tempel CSV mutasi dari internet banking. Kolom dideteksi otomatis dan dapat diubah."
      footer={<><Button onClick={onClose} disabled={a.busy}>Batal</Button>
        <Button onClick={() => void doPreview()} disabled={!text || a.busy}>Pratinjau</Button>
        <Button variant="primary" loading={a.busy} disabled={!preview || preview.errors.length > 0 || check !== 0 || !periodEnd} onClick={() => void submit()}>Impor</Button></>}>
      <div className="space-y-4">
        {a.error && <Notice tone="danger">{a.error}</Notice>}
        <div className="grid gap-4 sm:grid-cols-3">
          <SelectField label="Akun" value={acctId} onChange={(e) => pickAccount(e.target.value)}>{accounts.map((x) => <option key={x.accountId} value={x.accountId}>{x.name}</option>)}</SelectField>
          <TextField label="Awal periode" type="date" required value={periodStart} onChange={(e) => setStart(e.target.value)} error={a.fe.periodStart} />
          <TextField label="Akhir periode" type="date" required value={periodEnd} onChange={(e) => setEnd(e.target.value)} error={a.fe.periodEnd} />
          <MoneyInput label="Saldo awal menurut bank" required value={opening} onChange={setOpening} error={a.fe.openingBalance} hint={acct.suggestedOpening !== null ? "Diisi dari saldo akhir rekening koran sebelumnya" : undefined} />
          <MoneyInput label="Saldo akhir menurut bank" required value={closing} onChange={setClosing} error={a.fe.closingBalance} />
          <TextField label="Label" value={label} onChange={(e) => setLabel(e.target.value)} placeholder="mis. Mandiri Januari" error={a.fe.label} />
        </div>
        <div>
          <label htmlFor="csvfile" className="mb-1.5 block text-sm font-medium text-ink-soft">Berkas CSV</label>
          <input id="csvfile" type="file" accept=".csv,text/csv,text/plain" onChange={(e) => void readFile(e.target.files?.[0])} className={FILE_INPUT} />
          <TextAreaField label="atau tempel isi CSV" rows={4} value={text} onChange={(e) => { setText(e.target.value); setPreview(null); }} error={a.fe.csv} />
        </div>
        {preview && mapping && (
          <div className="space-y-3 rounded-md border border-line p-3">
            <p className="text-sm font-medium">{preview.lineCount} baris terbaca · jumlah mutasi {R(preview.sum)} · {preview.firstDate ?? "—"} s.d. {preview.lastDate ?? "—"}</p>
            <div className="grid gap-3 sm:grid-cols-4">
              <label className="flex items-center gap-2 text-sm sm:col-span-4"><input type="checkbox" checked={mapping.hasHeader} onChange={(e) => setMapping({ ...mapping, hasHeader: e.target.checked })} /> Baris pertama adalah judul kolom</label>
              {colSelect("Tanggal", "date", false)}{colSelect("Uraian", "description", false)}{colSelect("Referensi", "reference", true)}
              <SelectField label="Format tanggal" value={mapping.dateFormat} onChange={(e) => setMapping({ ...mapping, dateFormat: e.target.value as typeof mapping.dateFormat })}><option value="DMY">hari/bulan/tahun</option><option value="YMD">tahun-bulan-hari</option><option value="MDY">bulan/hari/tahun</option></SelectField>
              {colSelect("Jumlah (bertanda)", "amount", true)}{colSelect("Debit (keluar)", "debit", true)}{colSelect("Kredit (masuk)", "credit", true)}
              <SelectField label="Format angka" value={mapping.numberFormat} onChange={(e) => setMapping({ ...mapping, numberFormat: e.target.value as typeof mapping.numberFormat })}><option value="ID">1.234.567,00</option><option value="EN">1,234,567.00</option></SelectField>
            </div>
            <Button size="sm" onClick={() => void doPreview(mapping)} disabled={a.busy}>Terapkan pemetaan</Button>
            {preview.errors.length > 0 && <Notice tone="danger">{preview.errors.length} baris bermasalah: {preview.errors.slice(0, 3).map((e) => `baris ${e.row}: ${e.message}`).join("; ")}</Notice>}
            {check !== null && <Notice tone={check === 0 ? "info" : "danger"}>{check === 0 ? "Saldo awal + mutasi = saldo akhir ✓" : `Saldo awal + mutasi tidak sama dengan saldo akhir (selisih ${R(check)}). Periksa berkas lengkap / pemetaan.`}</Notice>}
            <div className="overflow-x-auto"><table className="w-full text-xs"><thead><tr className="text-left text-muted"><th className="pr-3">Tanggal</th><th className="pr-3">Uraian</th><th className="pr-3">Referensi</th><th className="text-right">Jumlah</th></tr></thead>
              <tbody>{preview.sample.map((l) => <tr key={l.lineNo} className="border-t border-line/60"><td className="pr-3">{l.txDate}</td><td className="pr-3">{l.description}</td><td className="pr-3">{l.reference ?? ""}</td><td className="tabular text-right">{R(l.amount)}</td></tr>)}</tbody></table></div>
          </div>
        )}
      </div>
    </Dialog>
  );
}

// ───────────────────────────── Ruang kerja rekonsiliasi ─────────────────────────────
export function StatementActions({ ws, canAct, canFinalize }: { ws: StatementWorkspace; canAct: boolean; canFinalize: boolean }) {
  const router = useRouter();
  const draft = ws.statement.status === "DRAFT";
  const auto = useAction("Pencocokan otomatis selesai.");
  const fin = useAction("Rekonsiliasi difinalisasi.");
  const del = useAction("Rekening koran dihapus.");
  const reo = useAction("Rekonsiliasi dibuka kembali.");
  const arc = useAction("Rekening koran diarsipkan.");
  const [confirm, setConfirm] = useState<"final" | "delete" | "reopen" | "archive" | null>(null);
  const boundN = ws.summary.bound.pending + ws.summary.bound.approved;
  const [reason, setReason] = useState("");
  const [win, setWin] = useState("5");
  if (!canAct) return null;
  return (
    <div className="flex flex-wrap items-center gap-2">
      {draft && <>
        <label className="flex items-center gap-1 text-xs text-muted">Jendela ± <select value={win} onChange={(e) => setWin(e.target.value)} className="h-9 rounded-md border border-line bg-surface px-2 text-sm">{[0, 1, 3, 5, 7, 14].map((n) => <option key={n} value={n}>{n} hari</option>)}</select></label>
        <Button loading={auto.busy} onClick={() => void auto.run(() => api(`/api/finance/bank/statements/${ws.statement.id}/auto-match`, { body: { windowDays: Number(win) } }))}>Pencocokan otomatis</Button>
        {canFinalize && <Button variant="primary" disabled={!ws.summary.canFinalize} onClick={() => setConfirm("final")}>Finalisasi</Button>}
        {boundN === 0
          ? <Button variant="danger" onClick={() => setConfirm("delete")}>Hapus draft</Button>
          : <Button onClick={() => { setReason(""); setConfirm("archive"); }}>Arsipkan draft</Button>}
        {boundN > 0 && <span className="text-xs text-muted" data-testid="bound-note">{boundN} entri kas terikat ke baris draft ini (draft tidak dapat dihapus).</span>}
        {!canFinalize && <span className="text-sm text-muted">{ws.summary.canFinalize ? "Siap — menunggu finalisasi Finance Manager." : "Finalisasi dilakukan Finance Manager setelah selisih 0."}</span>}
      </>}
      {!draft && canFinalize && <Button onClick={() => setConfirm("reopen")}>Buka kembali</Button>}
      {auto.error && <span className="text-sm text-brand-700">{auto.error}</span>}
      <ConfirmDialog open={confirm === "final"} onClose={() => setConfirm(null)} loading={fin.busy} confirmLabel="Ya, finalisasi" title="Finalisasi rekonsiliasi?"
        description={`Saldo bank ${R(ws.summary.closing)} + transaksi beredar ${R(ws.summary.outstandingNet)} = saldo buku ${R(ws.summary.bookBalance)}. Setelah final, pencocokan tidak dapat diubah (kecuali dibuka kembali dengan alasan).`}
        onConfirm={async () => { const r = await fin.run(() => api(`/api/finance/bank/statements/${ws.statement.id}/finalize`, { body: {} })); if (r.ok) setConfirm(null); }}>
        {fin.error && <Notice tone="danger">{fin.error}</Notice>}
      </ConfirmDialog>
      <ConfirmDialog open={confirm === "delete"} onClose={() => setConfirm(null)} loading={del.busy} tone="danger" confirmLabel="Hapus draft" title="Hapus rekening koran draft?" description="Baris mutasi dan pencocokannya dihapus. Transaksi buku tidak terpengaruh."
        onConfirm={async () => { const r = await del.run(() => api(`/api/finance/bank/statements/${ws.statement.id}`, { method: "DELETE" })); if (r.ok) router.push("/reconciliation"); }}>
        {del.error && <Notice tone="danger">{del.error}</Notice>}
      </ConfirmDialog>
      <ConfirmDialog open={confirm === "archive"} onClose={() => setConfirm(null)} loading={arc.busy} confirmLabel="Arsipkan draft" title="Arsipkan rekening koran draft?"
        description="Pencocokan baris dilepas dan draft menjadi riwayat. Entri kas yang berlaku TIDAK dibalik atau dihapus; setelah impor ulang periodenya, entri itu dicocokkan ke baris baru (pencocokan otomatis). Pengajuan yang masih menunggu harus diselesaikan dulu."
        onConfirm={async () => { const r = await arc.run(() => api(`/api/finance/bank/statements/${ws.statement.id}/archive`, { body: { reason } })); if (r.ok) { setConfirm(null); setReason(""); } }}>
        <div className="space-y-3"><TextAreaField label="Alasan pengarsipan" required rows={2} value={reason} onChange={(e) => setReason(e.target.value)} error={arc.fe.reason} placeholder="mis. Salah mengunggah berkas bulan lain" />{arc.error && <Notice tone="danger">{arc.error}</Notice>}</div>
      </ConfirmDialog>
      <ConfirmDialog open={confirm === "reopen"} onClose={() => setConfirm(null)} loading={reo.busy} confirmLabel="Buka kembali" title="Buka kembali rekonsiliasi?" description="Hanya dapat untuk rekening koran terakhir yang difinalisasi pada akun ini. Alasan tercatat di audit."
        onConfirm={async () => { const r = await reo.run(() => api(`/api/finance/bank/statements/${ws.statement.id}/reopen`, { body: { reason } })); if (r.ok) { setConfirm(null); setReason(""); } }}>
        <div className="space-y-3"><TextAreaField label="Alasan" required rows={2} value={reason} onChange={(e) => setReason(e.target.value)} error={reo.fe.reason} />{reo.error && <Notice tone="danger">{reo.error}</Notice>}</div>
      </ConfirmDialog>
    </div>
  );
}

/** Aksi per baris mutasi: cocokkan manual (pilih transaksi), catat dari mutasi, lepas. */
export function LineActions({ line, outstanding, categories, locked, approvalRequired, canCorrect = false, correctUnavailable = false }: { line: StatementLineDto; outstanding: StatementWorkspace["outstanding"]; categories: CoaAccountDto[]; locked: boolean; approvalRequired: boolean; canCorrect?: boolean; correctUnavailable?: boolean }) {
  const [mode, setMode] = useState<"match" | "entry" | "correct" | null>(null);
  const un = useAction("Pencocokan dilepas.");
  if (locked) return null;
  const remaining = line.amount - line.matched;
  return (
    <div className="flex flex-wrap gap-1">
      {line.claim?.status === "PENDING" && (
        <div className="flex w-full flex-col items-end gap-1 text-xs text-amber-800" data-testid="line-claim-pending">
          <Badge tone="amber">Menunggu persetujuan</Badge>
          <span className="text-right">diajukan {line.claim.createdByName}; otomatis dicocokkan saat disetujui</span>
        </div>
      )}
      {remaining !== 0 && line.claim?.status !== "PENDING" && <Button size="sm" onClick={() => setMode("match")}>Cocokkan</Button>}
      {remaining !== 0 && !line.claim && <Button size="sm" onClick={() => setMode("entry")}>Catat dari mutasi</Button>}
      {line.claim?.status === "APPROVED" && remaining !== 0 && <span className="w-full text-xs text-brand-700" data-testid="line-claim-approved">Entri kas dari baris ini sudah berlaku — klik Cocokkan.</span>}
      {canCorrect && line.claim?.status === "APPROVED" && remaining === 0 && <Button size="sm" onClick={() => setMode("correct")}>Koreksi</Button>}
      {correctUnavailable && line.claim?.status === "APPROVED" && remaining === 0 && <span className="w-full text-right text-xs text-muted" data-testid="correct-unavailable">Koreksi belum tersedia: periode rekening koran tidak mencakup hari ini. Jangan balikkan manual; catat sebagai temuan.</span>}
      {line.matches.length > 0 && <Button size="sm" loading={un.busy} onClick={() => void un.run(() => api(`/api/finance/bank/lines/${line.id}/unmatch`, { body: {} }))}>Lepas</Button>}
      {mode === "match" && <MatchDialog line={line} items={outstanding.filter((i) => i.matchedIn === null && (!i.originLineId || i.originLineId === line.id))} remaining={remaining} onClose={() => setMode(null)} />}
      {mode === "correct" && <CorrectDialog line={line} categories={categories} onClose={() => setMode(null)} />}
      {mode === "entry" && <EntryDialog line={line} remaining={remaining} categories={categories} approvalRequired={approvalRequired} onClose={() => setMode(null)} />}
    </div>
  );
}
function MatchDialog({ line, items, remaining, onClose }: { line: StatementLineDto; items: StatementWorkspace["outstanding"]; remaining: number; onClose: () => void }) {
  const a = useAction("Pencocokan disimpan.");
  const [sel, setSel] = useState<Set<string>>(new Set());
  const keyOf = (i: { type: string; id: string }) => `${i.type}:${i.id}`;
  const total = useMemo(() => items.filter((i) => sel.has(keyOf(i))).reduce((s, i) => s + i.amount, 0), [items, sel]);
  const sorted = [...items].sort((x, y) => Math.abs(x.amount - remaining) - Math.abs(y.amount - remaining) || x.date.localeCompare(y.date));
  return (
    <Dialog open onClose={() => !a.busy && onClose()} size="lg" title={`Cocokkan baris: ${line.description}`} description={`${formatDateShort(line.txDate)} · sisa ${R(remaining)}. Pilih transaksi buku yang jumlahnya persis sama dengan sisa.`}
      footer={<><Button onClick={onClose} disabled={a.busy}>Batal</Button><Button variant="primary" loading={a.busy} disabled={sel.size === 0 || total !== remaining}
        onClick={async () => { const r = await a.run(() => api(`/api/finance/bank/lines/${line.id}/match`, { body: { items: [...sel].map((k) => { const [type, id] = k.split(":"); return { type, id }; }) } })); if (r.ok) onClose(); }}>Cocokkan</Button></>}>
      <div className="space-y-3">
        {a.error && <Notice tone="danger">{a.error}</Notice>}
        {items.length === 0 ? <p className="text-sm text-muted">Tidak ada transaksi buku yang tersedia. Gunakan “Catat dari mutasi” bila transaksi ini belum ada di buku.</p> : (
          <ul className="max-h-72 divide-y divide-line overflow-y-auto rounded-md border border-line text-sm">
            {sorted.map((i) => (
              <li key={keyOf(i)}><label className="flex cursor-pointer items-center gap-3 px-3 py-2 hover:bg-canvas">
                <input type="checkbox" checked={sel.has(keyOf(i))} onChange={(e) => setSel((s) => { const n = new Set(s); if (e.target.checked) n.add(keyOf(i)); else n.delete(keyOf(i)); return n; })} />
                <span className="w-24 shrink-0 text-xs text-muted">{formatDateShort(i.date)}</span><span className="min-w-0 flex-1 truncate">{i.label}</span>
                <span className={`tabular shrink-0 ${i.amount < 0 ? "text-brand-700" : ""}`}>{R(i.amount)}</span>
              </label></li>
            ))}
          </ul>
        )}
        <p className={`text-sm ${total === remaining && sel.size ? "text-emerald-700" : "text-muted"}`} role="status">Terpilih {R(total)} dari sisa {R(remaining)}{total === remaining && sel.size ? " ✓" : ""}</p>
      </div>
    </Dialog>
  );
}
function CorrectDialog({ line, categories, onClose }: { line: StatementLineDto; categories: CoaAccountDto[]; onClose: () => void }) {
  const a = useAction("Koreksi disimpan: entri dibalik, diganti, dan dicocokkan ulang.");
  const inflow = line.amount > 0;
  const usable = categories.filter((c) => c.isActive && c.manualEntry && (inflow ? c.type !== "BEBAN" : c.type !== "PENDAPATAN"));
  const [counter, setCounter] = useState("");
  const [reason, setReason] = useState("");
  return (
    <Dialog open onClose={() => !a.busy && onClose()} title="Koreksi entri dari mutasi" size="md"
      description={`Baris ${formatDateShort(line.txDate)} · ${R(line.amount)} · ${line.description}`}
      footer={<><Button onClick={onClose} disabled={a.busy}>Batal</Button>
        <Button variant="primary" loading={a.busy} disabled={!counter || reason.trim().length < 5} onClick={async () => { if ((await a.run(() => api(`/api/finance/bank/lines/${line.id}/correct`, { body: { counterAccountId: counter, reason, expectedEntryId: line.claim?.entryId } }))).ok) onClose(); }}>Koreksi</Button></>}>
      <div className="space-y-4">
        <Notice tone="info">
          <p className="font-semibold">Untuk salah catat (mis. kategori keliru) — bukan untuk pengembalian uang.</p>
          <p className="mt-1">Dalam <strong>satu langkah</strong>: entri lama dibalik, entri pengganti dicatat dengan kategori yang benar, dan baris dicocokkan ulang. Bila salah satu langkah gagal, tidak ada yang berubah. Riwayat lengkap tersimpan di audit log.</p>
          <p className="mt-1">Pembalik dan pengganti <strong>bertanggal hari ini</strong>: saldo kas pada tanggal-tanggal sebelumnya tidak berubah, dan laporan periode lalu tidak ditulis ulang (perpindahan kategori tampak pada periode koreksi).</p>
          <p className="mt-1">Hanya untuk rekening koran yang periodenya mencakup hari ini dan buku yang belum ditutup. Untuk pengembalian uang yang nyata, catat sebagai transaksi baru dari mutasi pengembalian.</p>
        </Notice>
        {a.error && <Notice tone="danger">{a.error}</Notice>}
        <SelectField label="Kategori yang benar" required value={counter} onChange={(e) => setCounter(e.target.value)} error={a.fe.counterAccountId}>
          <option value="">Pilih kategori…</option>{usable.map((c) => <option key={c.id} value={c.id}>{c.code} — {c.name}</option>)}
        </SelectField>
        <TextAreaField label="Alasan koreksi" required rows={2} value={reason} onChange={(e) => setReason(e.target.value)} error={a.fe.reason} placeholder="mis. Biaya admin salah dikategorikan sebagai ATK" />
      </div>
    </Dialog>
  );
}
function EntryDialog({ line, remaining, categories, approvalRequired, onClose }: { line: StatementLineDto; remaining: number; categories: CoaAccountDto[]; approvalRequired: boolean; onClose: () => void }) {
  const toast = useToast();
  const a = useAction(null); // pesan sukses bergantung hasil (langsung cocok / menunggu persetujuan)
  const inflow = remaining > 0;
  const usable = categories.filter((c) => c.isActive && c.manualEntry && (inflow ? c.type !== "BEBAN" : c.type !== "PENDAPATAN"));
  const [counter, setCounter] = useState("");
  const [description, setDescription] = useState(line.description);
  const [proof, setProof] = useState<File | null>(null);
  const [confirmSimilar, setConfirmSimilar] = useState(false);
  const [similarReason, setSimilarReason] = useState("");
  const similar = a.details.reason === "SIMILAR_BOOK_ITEM" ? (a.details.similar as SimilarBookItemDto[]) : null;
  const matchTo = useAction("Pencocokan disimpan.");
  async function submit() {
    let proofFileId: string | undefined;
    if (proof) {
      const fd = new FormData(); fd.append("file", proof);
      const res = await fetch("/api/finance/proof", { method: "POST", body: fd });
      const j = await res.json();
      if (!res.ok) throw new ApiClientError(j.error?.message ?? "Gagal mengunggah bukti.", res.status, j.error?.code ?? "UNKNOWN", j.error?.fieldErrors);
      proofFileId = j.data.id;
    }
    const res = await api<{ status: "MATCHED" | "PENDING_APPROVAL" }>(`/api/finance/bank/lines/${line.id}/entry`, { body: { counterAccountId: counter, description, proofFileId, confirmSimilar, similarReason: confirmSimilar ? similarReason : undefined } });
    toast.success(res.status === "MATCHED" ? "Entri kas dicatat dan dicocokkan." : "Entri dicatat dan menunggu persetujuan Finance Manager; baris otomatis dicocokkan setelah disetujui.");
  }
  return (
    <Dialog open onClose={() => !a.busy && onClose()} title="Catat dari mutasi bank" description={`${inflow ? "Uang masuk" : "Uang keluar"} ${R(Math.abs(remaining))} tanggal ${formatDateShort(line.txDate)} — ${approvalRequired ? "dicatat sebagai entri kas yang menunggu persetujuan Finance Manager; baris dicocokkan setelah entri disetujui." : "dicatat sebagai entri kas lalu langsung dicocokkan."}`}
      footer={<><Button onClick={onClose} disabled={a.busy}>Batal</Button><Button variant="primary" loading={a.busy} disabled={!counter || (!!similar && !confirmSimilar) || (confirmSimilar && similarReason.trim().length < 5)} onClick={async () => { if ((await a.run(submit)).ok) onClose(); }}>{confirmSimilar ? (approvalRequired ? "Catat sebagai transaksi berbeda (menunggu persetujuan)" : "Catat sebagai transaksi berbeda") : approvalRequired ? "Catat (menunggu persetujuan)" : "Catat & cocokkan"}</Button></>}>
      <div className="space-y-4">
        {a.error && !similar && <Notice tone="danger">{a.error}</Notice>}
        {!inflow && (
          <Notice tone="info">
            <p data-testid="refund-hint"><strong>Pengembalian dana ke pelanggan (refund invoice)?</strong> Jangan dicatat sebagai pengeluaran biasa: buka invoicenya → Pembayaran → <strong>Refund</strong> (otomatis memperbarui sisa tagihan, PPN, dan PPh), lalu cocokkan baris ini ke refund tersebut.</p>
          </Notice>
        )}
        {similar && (
          <div className="space-y-3" data-testid="similar-panel">
            <Notice tone="warn">
              <p className="font-semibold">Ada transaksi buku serupa yang belum dicocokkan</p>
              <p className="mt-1">Nominal sama dan tanggal berdekatan. Biaya ini mungkin <strong>sudah tercatat</strong>; mencatat lagi berisiko ganda.</p>
              <ul className="mt-2 space-y-2">
                {similar.map((c) => (
                  <li key={`${c.type}:${c.id}`} className="rounded-md border border-line bg-surface p-2 text-sm text-ink">
                    <p className="font-medium">{c.label}</p>
                    <p className="text-xs text-muted">{formatDateShort(c.date)} · {R(c.amount)} · {c.accountName}{c.reference ? ` · ref ${c.reference}` : ""}{c.recordedByName ? ` · dicatat ${c.recordedByName}` : ""}</p>
                    <div className="mt-1.5 flex flex-wrap gap-2">
                      <Button size="sm" variant="primary" loading={matchTo.busy} onClick={async () => { if ((await matchTo.run(() => api(`/api/finance/bank/lines/${line.id}/match`, { body: { items: [{ type: c.type, id: c.id }] } }))).ok) onClose(); }}>Cocokkan baris ini ke transaksi tersebut</Button>
                      <a href="/cash" target="_blank" rel="noopener noreferrer" className="inline-flex h-8 items-center rounded-md border border-line bg-surface px-3 text-sm hover:bg-canvas">Lihat di Kas &amp; Bank</a>
                    </div>
                  </li>
                ))}
              </ul>
              {matchTo.error && <p className="mt-2 text-brand-700">{matchTo.error}</p>}
              {!confirmSimilar && <div className="mt-3"><Button size="sm" onClick={() => setConfirmSimilar(true)}>Tetap catat sebagai transaksi berbeda</Button></div>}
            </Notice>
            {confirmSimilar && <TextAreaField label="Alasan mencatat transaksi baru" required rows={2} value={similarReason} onChange={(e) => setSimilarReason(e.target.value)} error={a.fe.similarReason} hint="Mis. biaya admin bulan berbeda dengan nominal sama. Alasan tercatat di audit log." />}
          </div>
        )}
        <SelectField label="Kategori" required value={counter} onChange={(e) => setCounter(e.target.value)} error={a.fe.counterAccountId}>
          <option value="">Pilih kategori…</option>{usable.map((c) => <option key={c.id} value={c.id}>{c.code} — {c.name}</option>)}
        </SelectField>
        <TextField label="Uraian" value={description} onChange={(e) => setDescription(e.target.value)} error={a.fe.description} />
        {!inflow && Math.abs(remaining) > 1_000_000 && (
          <div><label htmlFor="eproof" className="mb-1.5 block text-sm font-medium text-ink-soft">Bukti transaksi (wajib di atas Rp 1.000.000)</label>
            <input id="eproof" type="file" accept="image/png,image/jpeg,application/pdf" onChange={(e) => setProof(e.target.files?.[0] ?? null)} className={FILE_INPUT} />
            {a.fe.proofFileId && <p role="alert" className="mt-1 text-xs font-medium text-brand-700">{a.fe.proofFileId}</p>}</div>
        )}
      </div>
    </Dialog>
  );
}

export const StatusBadge = ({ status }: { status: "DRAFT" | "FINALIZED" | "ARCHIVED" }) =>
  <Badge tone={status === "FINALIZED" ? "green" : status === "ARCHIVED" ? "gray" : "amber"}>{status === "FINALIZED" ? "Final" : status === "ARCHIVED" ? "Diarsipkan" : "Draft"}</Badge>;
