"use client";
import { useRouter } from "next/navigation";
import { useState } from "react";
import { Button } from "@/components/ui/button";
import { Dialog } from "@/components/ui/dialog";
import { SelectField, TextAreaField, TextField } from "@/components/ui/field";
import { Notice } from "@/components/ui/card";
import { useToast } from "@/components/ui/toast";
import { ApiClientError, api, errorMessage } from "@/lib/api-client";

const today = () => new Date(Date.now() + 7 * 3_600_000).toISOString().slice(0, 10);

/**
 * Saklar status PKP manual (#129(a), hanya Administrator): status + TANGGAL BERLAKU + alasan. Append-only; tidak mengubah profil pajak, invoice, atau buku.
 * Selama status PKP berlaku, pesanan web/LMS bertanggal sejak tanggal itu masuk kotak Pengecualian (#110/#129(c)).
 */
export function PkpSwitchButton({ currentIsPkp }: { currentIsPkp: boolean | null }) {
  const router = useRouter();
  const toast = useToast();
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [fe, setFe] = useState<Record<string, string>>({});
  const [isPkp, setPkp] = useState(currentIsPkp === true ? "false" : "true");
  const [date, setDate] = useState(today());
  const [reason, setReason] = useState("");
  async function save() {
    setBusy(true); setError(null); setFe({});
    try {
      await api("/api/finance/taxes/pkp-status", { method: "POST", body: { isPkp: isPkp === "true", effectiveDate: date, reason } });
      toast.success("Status PKP dicatat."); setOpen(false); router.refresh();
    } catch (e) { const f = e instanceof ApiClientError ? e.fieldErrors : {}; setFe(f); setError(Object.keys(f).length ? null : errorMessage(e)); }
    finally { setBusy(false); }
  }
  return (
    <>
      <Button size="sm" onClick={() => setOpen(true)}>Catat perubahan status PKP</Button>
      {open && (
        <Dialog open onClose={() => !busy && setOpen(false)} title="Catat perubahan status PKP"
          description="Hanya Administrator. Sistem tidak pernah mengubah status PKP otomatis; indikator omzet hanya informasi. Riwayat tidak dapat diubah atau dihapus."
          footer={<><Button onClick={() => setOpen(false)} disabled={busy}>Batal</Button><Button variant="primary" loading={busy} onClick={save}>Simpan</Button></>}>
          <div className="space-y-4">
            {error && <Notice tone="danger">{error}</Notice>}
            <SelectField label="Status baru" value={isPkp} onChange={(e) => setPkp(e.target.value)} error={fe.isPkp}>
              <option value="true">PKP (Pengusaha Kena Pajak)</option><option value="false">Bukan PKP</option>
            </SelectField>
            <TextField label="Tanggal berlaku" type="date" required value={date} onChange={(e) => setDate(e.target.value)} error={fe.effectiveDate}
              hint="Pesanan web/LMS bertanggal sejak tanggal ini mengikuti status baru." />
            <TextAreaField label="Alasan / dasar" required value={reason} onChange={(e) => setReason(e.target.value)} error={fe.reason}
              hint="Minimal 5 karakter, mis. nomor surat pengukuhan PKP atau arahan konsultan pajak." />
            {isPkp === "true" && <Notice tone="warn">Selama status PKP berlaku, pesanan web dan checkout LMS tidak diterbitkan otomatis (masuk kotak Pengecualian) sampai perlakuan PPN diputuskan dan dibangun (#129(c)). Profil pajak (PPN invoice manual) tetap diubah terpisah lewat Ubah profil pajak.</Notice>}
          </div>
        </Dialog>
      )}
    </>
  );
}
