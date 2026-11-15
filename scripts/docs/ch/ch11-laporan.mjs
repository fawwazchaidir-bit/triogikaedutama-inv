import { shot, BASE } from "../lib.mjs";

export async function run({ S, F }) {
  const s = S.page, f = F.page;
  await s.goto(`${BASE}/reports`);
  await s.waitForLoadState("networkidle");
  await shot(s, "rpt-invoices", { title: "Laporan operasional: Daftar Invoice", caption: "Menu Laporan tersedia untuk Staf Administrasi Keuangan dan Finance Manager. Pilih jenis laporan di baris lencana, atur periode dan pelanggan, lalu ekspor CSV/Excel.", fit: true, marks: [
    { at: s.getByText("Penerbitan invoice", { exact: true }), text: "Kelompok laporan: penerbitan invoice, pembayaran invoice, piutang." },
    { at: s.getByRole("link", { name: "Daftar Invoice" }), text: "Jenis laporan aktif (warna marun)." },
    { at: s.getByLabel(/^Dari tanggal/), text: "Periode laporan (bawaan: 1 Januari s.d. hari ini)." },
    { at: s.getByLabel(/^Pelanggan/), text: "Saring per pelanggan." },
    { at: s.getByRole("link", { name: "CSV" }), text: "Ekspor CSV." },
    { at: s.getByRole("link", { name: "Excel" }), text: "Ekspor Excel (.xlsx)." },
  ] });
  await s.goto(`${BASE}/reports?type=receivables`);
  await s.waitForLoadState("networkidle");
  await shot(s, "rpt-receivables", { title: "Laporan: Daftar Piutang", caption: "Invoice terbit dengan sisa tagihan > 0 per hari ini, beserta umur piutang. Laporan piutang selalu ‘per hari ini’, sehingga tidak memiliki filter tanggal.", fit: true, marks: [
    { at: s.getByRole("link", { name: "Daftar Piutang" }), text: "Jenis laporan: piutang." },
    { at: s.getByRole("link", { name: "Invoice Jatuh Tempo" }), text: "Hanya yang sudah melewati jatuh tempo." },
  ] });
  await f.goto(`${BASE}/reports?type=monthly`);
  await f.waitForLoadState("networkidle");
  await shot(f, "rpt-monthly", { title: "Laporan: Rekap Bulanan & Tahunan", caption: "Membandingkan nilai invoice terbit dengan pembayaran invoice per bulan; riwayat pembayaran dan bagian yang dihitung sebagai kas ditampilkan terpisah. Nilai invoice dan pembayaran berbeda dan tidak boleh dijumlahkan.", fit: true, marks: [
    { at: f.getByRole("link", { name: "Rekap Bulanan & Tahunan" }), text: "Jenis laporan." },
    { at: f.getByText(/BUKAN laporan akuntansi/), text: "Catatan: laporan ini operasional, bukan laporan keuangan akuntansi." },
  ] });
  await f.goto(`${BASE}/reports?type=payments`);
  await f.waitForLoadState("networkidle");
  await shot(f, "rpt-payments", { title: "Laporan: Rekap Pembayaran Masuk", caption: "Riwayat pembayaran invoice menurut tanggal pembayaran, termasuk pembalikan dan refund (negatif). Kolom “Di Buku Kas” menandai tiap baris; ringkasan di bawah tabel memisahkan yang dihitung sebagai kas.", fit: true, marks: [
    { at: f.getByRole("columnheader", { name: "Di Buku Kas" }), text: "Status tiap baris di buku: dihitung sebagai kas, sebelum saldo awal akun, belum berakun, atau pembalikan salah catat (dilewati)." },
    { at: f.getByTestId("report-summary"), text: "Ringkasan: neto riwayat, yang dihitung sebagai kas, dan yang tidak dihitung menurut sebabnya. Riwayat = dihitung + tidak dihitung." },
  ] });
}
