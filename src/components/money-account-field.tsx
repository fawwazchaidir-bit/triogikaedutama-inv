"use client";
import { Button } from "@/components/ui/button";
import { Notice } from "@/components/ui/card";
import { SelectField } from "@/components/ui/field";
import { formatDateLong } from "@/lib/format";
import type { CashAccountOptionDto } from "@/lib/finance-types";

/** Saran akun menurut metode: Tunai → kas default, selain itu → bank default. HANYA saran di layar; tidak pernah dipilih diam-diam. */
export function suggestAccount(accounts: CashAccountOptionDto[], method: string): CashAccountOptionDto | undefined {
  const kind = method.trim().toLowerCase() === "tunai" ? "KAS" : "BANK";
  return accounts.find((a) => a.isDefault && a.kind === kind);
}

/**
 * Pilihan akun kas/bank untuk SETIAP pergerakan uang baru: dimulai KOSONG ("Pilih akun…") — Finance harus memilih/mengonfirmasi rekening yang benar-benar
 * menerima/mengeluarkan uang. Saran (default menurut metode, atau akun pembayaran asal pada refund) tampil sebagai tombol satu klik.
 * Menampilkan peringatan tanggal terhadap saldo awal akun: sebelum saldo awal → tidak diizinkan; sama dengan saldo awal → wajib konfirmasi.
 */
export function MoneyAccountField({ label, accounts, value, onChange, date, suggestion, suggestionNote, confirmOpening, onConfirmOpening, error, className, hint }: {
  label: string; accounts: CashAccountOptionDto[]; value: string; onChange: (v: string) => void; date: string;
  suggestion?: CashAccountOptionDto; suggestionNote?: string; confirmOpening: boolean; onConfirmOpening: (v: boolean) => void; error?: string; className?: string; hint?: string;
}) {
  const chosen = accounts.find((a) => a.id === value);
  const before = !!chosen && !!date && date < chosen.openingDate;
  const same = !!chosen && !!date && date === chosen.openingDate;
  return (
    <div className={className}>
      <SelectField label={label} required value={value} onChange={(e) => { onChange(e.target.value); onConfirmOpening(false); }} error={error} hint={hint}>
        <option value="">Pilih akun…</option>
        {accounts.map((a) => <option key={a.id} value={a.id}>{a.name}</option>)}
      </SelectField>
      {suggestion && value !== suggestion.id && (
        <p className="mt-1.5 text-xs text-muted" data-testid="account-suggestion">
          Saran: <strong>{suggestion.name}</strong>{suggestionNote ? ` (${suggestionNote})` : ""}.{" "}
          <Button size="sm" type="button" onClick={() => { onChange(suggestion.id); onConfirmOpening(false); }}>Pakai saran</Button>
        </p>
      )}
      {before && chosen && (
        <div className="mt-2" data-testid="account-before-opening"><Notice tone="danger">Tanggal ini mendahului saldo awal akun {chosen.name} ({formatDateLong(chosen.openingDate)}). Transaksi sebelum saldo awal dianggap sudah termasuk saldo awal dan tidak masuk pembukuan — pilih akun lain atau tanggal yang benar.</Notice></div>
      )}
      {same && chosen && (
        <div className="mt-2 space-y-2" data-testid="account-opening-date"><Notice tone="warn">Tanggal ini sama dengan tanggal saldo awal akun {chosen.name}. Pastikan saldo awal belum memuat transaksi hari itu agar tidak terhitung dua kali.</Notice>
          <label className="flex items-start gap-2 text-sm"><input type="checkbox" className="mt-1" checked={confirmOpening} onChange={(e) => onConfirmOpening(e.target.checked)} />Saya memastikan saldo awal akun {chosen.name} belum memuat transaksi tanggal ini.</label>
        </div>
      )}
    </div>
  );
}

/** true bila pilihan akun/tanggal belum boleh disimpan (belum dipilih, sebelum saldo awal, atau pada tanggal saldo awal tanpa konfirmasi). */
export function accountBlocked(accounts: CashAccountOptionDto[], value: string, date: string, confirmOpening: boolean): boolean {
  const a = accounts.find((x) => x.id === value);
  if (!a) return true;
  if (date && date < a.openingDate) return true;
  return date === a.openingDate && !confirmOpening;
}
