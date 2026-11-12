import { shot, pdfShot, BASE, notaPng } from "../lib.mjs";
import { writeFileSync } from "node:fs";
import path from "node:path";

import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
const TMP = mkdtempSync(path.join(tmpdir(), "guide-"));

export async function run({ S, F }) {
  const s = S.page, f = F.page;
  const d = (p) => p.locator("dialog[open]");
  // Cari invoice baru milik PT Cahaya Boga
  await s.goto(`${BASE}/invoices?q=Cahaya`);
  await s.getByRole("link", { name: /^0044/ }).first().click();
  await s.waitForURL(/\/invoices\/[0-9a-f-]{36}$/);
  const invUrl = s.url();

  // ── Pembayaran pertama (sebagian) ──
  await s.getByRole("button", { name: "Catat pembayaran" }).click();
  await s.waitForTimeout(300);
  await d(s).getByLabel(/^Nominal/).fill("5000000");
  await d(s).getByLabel(/^Referensi transfer/).fill("TRX-2026-0501");
  await d(s).getByLabel(/^Diterima di/).selectOption({ label: "Bank Mandiri IDR" }); // akun WAJIB dipilih (tidak terpilih sendiri)
  await d(s).getByLabel(/^Catatan/).fill("Pembayaran termin 1");
  await d(s).getByLabel(/^Bukti pembayaran/).setInputFiles({ name: "bukti-transfer-0501.png", mimeType: "image/png", buffer: await notaPng("BUKTI TRANSFER", ["Ref      : TRX-2026-0501", "Tanggal  : 06/11/2026", "Berita   : Pembayaran termin 1", "Status   : BERHASIL"]) });
  await shot(s, "pay-dialog", {
    title: "Mencatat pembayaran", caption: "Dari halaman invoice terbit → Catat pembayaran. Satu invoice dapat dibayar bertahap (DP, termin, pelunasan).", dialog: true,
    marks: [
      { at: d(s).getByLabel(/^Tanggal pembayaran/), text: "Tanggal uang diterima (bukan tanggal pencatatan)." },
      { at: d(s).getByLabel(/^Nominal/), text: "Jumlah yang diterima. Tidak boleh melebihi sisa tagihan." },
      { at: d(s).getByLabel(/^Metode/), text: "Transfer, Tunai, QRIS, Virtual Account, Cek/Giro, atau Lainnya." },
      { at: d(s).getByLabel(/^Diterima di/), text: "Rekening yang BENAR-BENAR menerima uang — wajib dipilih (tidak terpilih sendiri). Tombol “Pakai saran” mengisi bank default untuk Transfer/QRIS/VA atau kas untuk Tunai. Tanggal sebelum saldo awal rekening ditolak." },
      { at: d(s).getByLabel(/^PPh dipotong pelanggan/), text: "Isi bila pelanggan memotong PPh (mis. PPh 23) — lihat contoh berikutnya." },
      { at: d(s).getByLabel(/^Referensi transfer/), text: "Nomor referensi transfer/bukti — mempermudah pencocokan dengan rekening koran." },
      { at: d(s).getByLabel(/^Bukti pembayaran/), text: "Unggah bukti transfer (PDF/JPG/PNG, opsional) lewat tombol “Choose file”. Batal memilih berkas tidak menutup formulir." },
      { at: d(s).getByRole("button", { name: "Simpan pembayaran" }), text: "Simpan. Pembayaran tidak dapat diubah/dihapus; koreksi hanya lewat pembalikan oleh Finance Manager." },
    ],
  });
  await d(s).getByRole("button", { name: "Simpan pembayaran" }).click();
  await s.getByText("Dibayar Sebagian").first().waitFor();
  await s.waitForLoadState("networkidle");
  await shot(s, "pay-recorded", { title: "Setelah pembayaran dicatat", caption: "Status pembayaran berubah otomatis (Belum Dibayar → Dibayar Sebagian → Lunas). Pembayaran masuk ke buku kas akun yang dipilih.", fit: true, marks: [
    { at: s.getByText("Dibayar Sebagian").first(), text: "Status pembayaran." },
    { at: s.locator("section").filter({ has: s.getByRole("heading", { name: "Pembayaran" }) }), text: "Daftar pembayaran (termasuk DP) beserta pencatatnya." },
    { at: s.getByText("Sisa tagihan").first(), text: "Sisa tagihan terkini." },
    { at: s.getByRole("link", { name: "Lihat" }).first(), text: "Bukti pembayaran: Lihat membuka di tab baru, Unduh menyimpan berkas." },
  ] });

  // ── Perlindungan pembayaran ganda: pembayaran serupa → peringatan ──
  await s.getByRole("button", { name: "Catat pembayaran" }).click();
  await s.waitForTimeout(300);
  await d(s).getByLabel(/^Nominal/).fill("5000000");
  await d(s).getByLabel(/^Referensi transfer/).fill("TRX-2026-0501");
  await d(s).getByLabel(/^Diterima di/).selectOption({ label: "Bank Mandiri IDR" });
  await d(s).getByRole("button", { name: "Simpan pembayaran" }).click();
  await d(s).getByText("Pembayaran serupa sudah tercatat").waitFor();
  await shot(s, "pay-dup-warn", { title: "Peringatan pembayaran serupa", caption: "Bila invoice yang sama sudah punya pembayaran aktif dengan nominal, metode, dan referensi (atau tanggal) yang sama, sistem menahan penyimpanan dan menampilkan pembayaran sebelumnya. Pembayaran yang sudah dibalik tidak dihitung.", dialog: true, h: 1300, marks: [
    { at: d(s).getByText("Pembayaran serupa sudah tercatat"), text: "Ringkasan pembayaran sebelumnya: nominal, metode, tanggal, pencatat, jam, dan referensi." },
    { at: d(s).getByRole("link", { name: "Lihat pembayaran sebelumnya" }), text: "Buka daftar pembayaran invoice di tab baru untuk memeriksa." },
    { at: d(s).getByRole("button", { name: "Tetap catat sebagai pembayaran terpisah" }), text: "Hanya bila memang pembayaran terpisah (mis. cicilan kedua bernominal sama)." },
  ] });
  await d(s).getByRole("button", { name: "Tetap catat sebagai pembayaran terpisah" }).click();
  await d(s).getByLabel(/^Alasan pencatatan terpisah/).fill("Cicilan kedua dengan nominal yang sama");
  await shot(s, "pay-dup-confirm", { title: "Mencatat sebagai pembayaran terpisah", caption: "Alasan wajib (min. 5 karakter) dan tercatat pada pembayaran serta audit log. Pada contoh ini pencatatan dibatalkan.", dialog: true, h: 1300, marks: [
    { at: d(s).getByLabel(/^Alasan pencatatan terpisah/), text: "Alasan wajib diisi." },
    { at: d(s).getByRole("button", { name: "Simpan sebagai pembayaran terpisah" }), text: "Simpan; tombol aktif setelah alasan terisi." },
  ] });
  await d(s).getByRole("button", { name: "Batal" }).click();
  await s.waitForTimeout(300);

  // ── Pembayaran dengan PPh dipotong pelanggan ──
  await s.getByRole("button", { name: "Catat pembayaran" }).click();
  await s.waitForTimeout(300);
  await d(s).getByLabel(/^Nominal/).fill("7000000");
  await d(s).getByLabel(/^PPh dipotong pelanggan/).fill("150000");
  await d(s).getByLabel(/^Referensi transfer/).fill("TRX-2026-0522");
  await d(s).getByLabel(/^Diterima di/).selectOption({ label: "Bank Mandiri IDR" });
  await s.waitForTimeout(300);
  await shot(s, "pay-pph", { title: "Pembayaran dengan PPh dipotong pelanggan", caption: "Bila pelanggan (mis. instansi) memotong PPh 23, uang yang masuk lebih kecil dari tagihan. Isi nominal uang yang DITERIMA dan PPh yang dipotong — keduanya mengurangi sisa tagihan.", dialog: true, marks: [
    { at: d(s).getByLabel(/^Nominal/), text: "Uang yang benar-benar masuk ke rekening." },
    { at: d(s).getByLabel(/^PPh dipotong pelanggan/), text: "PPh yang dipotong pelanggan (menjadi kredit pajak lembaga). Nomor bukti potong dapat diisi kemudian di menu Pajak." },
  ] });
  // Koneksi terputus setelah server menyimpan: jawaban hilang di jalan → pemulihan aman
  await s.route("**/api/payments", async (route) => {
    if (route.request().method() !== "POST") return route.continue();
    await route.fetch();
    await route.abort("connectionreset");
  });
  await d(s).getByRole("button", { name: "Simpan pembayaran" }).click();
  await d(s).getByText(/Tidak dapat terhubung ke server/).waitFor();
  await shot(s, "pay-netdrop", { title: "Koneksi terputus saat menyimpan", caption: "Jawaban server tidak sampai. Pembayaran mungkin sudah tersimpan: jangan mengetik ulang dari awal. Klik Periksa status, atau Simpan lagi (ID permintaan yang sama dipakai, sehingga tidak tercatat dua kali).", dialog: true, h: 1300, marks: [
    { at: d(s).getByText(/Tidak dapat terhubung ke server/), text: "Pesan koneksi terputus." },
    { at: d(s).getByRole("button", { name: "Periksa status" }), text: "Memeriksa apakah pembayaran ini sudah tersimpan." },
  ] });
  await s.unroute("**/api/payments");
  await s.reload();
  await s.waitForLoadState("networkidle");
  await s.getByRole("button", { name: "Catat pembayaran" }).click();
  await d(s).getByText("Ada pengiriman pembayaran yang belum terkonfirmasi").waitFor();
  await shot(s, "pay-recovery", { title: "Pemulihan setelah halaman dimuat ulang", caption: "Dialog mengenali pengiriman yang belum terkonfirmasi dan memulihkan isian yang tadi diisi. Klik Periksa status sebelum mengirim ulang.", dialog: true, h: 1300, marks: [
    { at: d(s).getByText("Ada pengiriman pembayaran yang belum terkonfirmasi"), text: "Pengiriman sebelumnya belum terkonfirmasi (mungkin sudah tersimpan)." },
    { at: d(s).getByRole("button", { name: "Periksa status" }), text: "Cek ke server memakai ID permintaan yang sama." },
    { at: d(s).getByRole("button", { name: "Mulai pembayaran baru" }), text: "Abaikan pengiriman lama dan mulai dari awal (hanya bila yakin tidak tersimpan)." },
  ] });
  await d(s).getByRole("button", { name: "Periksa status" }).click();
  await d(s).getByText("Pembayaran ini sudah tersimpan").waitFor();
  await shot(s, "pay-recovery-saved", { title: "Hasil pemeriksaan: sudah tersimpan", caption: "Pembayaran ternyata sudah tercatat. Cukup klik Selesai; tidak perlu mengirim ulang.", dialog: true, h: 1300, marks: [
    { at: d(s).getByText("Pembayaran ini sudah tersimpan"), text: "Rincian pembayaran yang sudah tersimpan (termasuk bila sudah dibalik)." },
    { at: d(s).getByRole("button", { name: "Selesai" }), text: "Tutup tanpa mencatat ulang." },
  ] });
  await d(s).getByRole("button", { name: "Selesai" }).click();
  await s.waitForLoadState("networkidle");
  await s.waitForTimeout(500);

  // ── Pembayaran melebihi sisa (ditolak) lalu pelunasan tunai ──
  await s.getByRole("button", { name: "Catat pembayaran" }).click();
  await s.waitForTimeout(300);
  await d(s).getByLabel(/^Nominal/).fill("99999999");
  await d(s).getByLabel(/^Diterima di/).selectOption({ label: "Bank Mandiri IDR" });
  await d(s).getByRole("button", { name: "Simpan pembayaran" }).click();
  await d(s).getByText(/melebihi sisa tagihan/).first().waitFor();
  await shot(s, "pay-over", { title: "Pembayaran melebihi sisa tagihan ditolak", caption: "Aplikasi menolak nominal di atas sisa tagihan dan menyebutkan sisa yang benar.", dialog: true, marks: [{ at: d(s).getByText(/melebihi sisa tagihan/).first(), text: "Pesan kesalahan memuat sisa tagihan yang boleh dibayar." }] });
  await d(s).getByLabel(/^Nominal/).fill("3500000");
  await d(s).getByLabel(/^Metode/).selectOption({ label: "Tunai" });
  await d(s).getByLabel(/^Diterima di/).selectOption({ label: "Kas Kecil" });
  await d(s).getByLabel(/^Catatan/).fill("Pelunasan tunai");
  await d(s).getByRole("button", { name: "Simpan pembayaran" }).click();
  await s.getByText("Lunas").first().waitFor();
  await s.waitForLoadState("networkidle");
  await shot(s, "pay-paid", { title: "Invoice lunas", caption: "Sisa tagihan nol → status Lunas. PDF-nya otomatis berjudul KWITANSI.", fit: true, marks: [
    { at: s.getByText("Lunas").first(), text: "Status Lunas." },
    { at: s.getByRole("link", { name: /^Unduh (PDF|Kwitansi)/ }), text: "Unduh PDF (kini berupa kwitansi)." },
  ] });
  const id = invUrl.split("/").pop();
  const pdf = await s.request.get(`${BASE}/api/invoices/${id}/pdf`);
  writeFileSync(path.join(TMP, "kwitansi.pdf"), await pdf.body());
  pdfShot(path.join(TMP, "kwitansi.pdf"), "inv-pdf-kwitansi", { title: "Kwitansi (invoice lunas)", caption: "Invoice yang sudah lunas otomatis berjudul KWITANSI, bertanda LUNAS beserta tanggal pelunasan. Nomor dan isinya tetap sama." });

  // ── Halaman Pembayaran (daftar) ──
  await s.goto(`${BASE}/payments`);
  await s.waitForLoadState("networkidle");
  await shot(s, "pay-list", { title: "Daftar pembayaran", caption: "Menu Pembayaran: seluruh pembayaran dan pembalikan. Dipakai untuk mencocokkan dengan rekening koran.", fit: true, marks: [
    { at: s.getByRole("button", { name: "Catat pembayaran" }), text: "Catat pembayaran: pilih invoice terbit lalu isi formulir yang sama." },
    { at: s.getByLabel(/^Invoice \/ pelanggan/), text: "Cari nomor invoice, pelanggan, atau referensi transfer." },
    { at: s.getByLabel(/^Jenis/), text: "Tampilkan Pembayaran saja atau Pembalikan saja." },
    { at: s.getByRole("columnheader", { name: "DITERIMA DI" }), text: "Akun kas/bank penerima." },
    { at: s.getByRole("columnheader", { name: "PPH DIPOTONG" }), text: "PPh yang dipotong pelanggan pada pembayaran itu." },
  ] });
  await s.getByRole("button", { name: "Catat pembayaran" }).click();
  await s.waitForTimeout(300);
  await shot(s, "pay-pick", { title: "Memilih invoice untuk dibayar", caption: "Dari halaman Pembayaran, cari invoice terbit yang masih punya sisa tagihan.", dialog: true, marks: [{ at: d(s).locator("input").first(), text: "Ketik nomor atau nama pelanggan lalu pilih invoice." }] });
  await s.keyboard.press("Escape");

  // ── Pembalikan (Finance Manager) ──
  await f.goto(`${BASE}/payments?q=TRX-0004`);
  await f.waitForLoadState("networkidle");
  await f.getByRole("button", { name: "Balikkan" }).first().click();
  await f.waitForTimeout(300);
  await d(f).getByLabel(/^Alasan pembalikan/).fill("Salah catat: transfer ini ternyata milik pelanggan lain.");
  await shot(f, "pay-reverse-dialog", { title: "Membalikkan pembayaran (Finance Manager)", caption: "Pembayaran tidak dapat diedit atau dihapus. Kesalahan dikoreksi dengan pembalikan — baris pembalik bernilai negatif, baris asli tetap terlihat.", dialog: true, marks: [
    { at: d(f).getByLabel(/^Alasan pembalikan/), text: "Alasan wajib dan tercatat di audit." },
    { at: d(f).getByRole("button", { name: "Balikkan pembayaran" }), text: "Konfirmasi. Saldo invoice dan kas/bank dikoreksi otomatis." },
  ] });
  await d(f).getByRole("button", { name: "Balikkan pembayaran" }).click();
  await f.waitForTimeout(800);
  await f.goto(`${BASE}/payments?type=REVERSAL`);
  await f.waitForLoadState("networkidle");
  await shot(f, "pay-reversed", { title: "Hasil pembalikan", caption: "Baris Pembalikan (nominal negatif) muncul di daftar bersama alasannya; status invoice kembali menyesuaikan.", fit: true, marks: [{ at: f.getByRole("row", { name: /Pembalikan/ }).first(), text: "Baris pembalik." }] });

  // ── Refund (Finance Manager): pengembalian sebagian atas pelunasan tunai ──
  await f.goto(invUrl);
  await f.waitForLoadState("networkidle");
  await f.getByRole("row", { name: /Pelunasan tunai/ }).getByRole("button", { name: "Refund", exact: true }).click();
  await f.waitForTimeout(400);
  await d(f).getByLabel(/^Jenis refund/).selectOption("PARTIAL");
  await d(f).getByLabel(/^Uang dikembalikan/).fill("500000");
  await d(f).getByLabel(/^Metode/).selectOption({ label: "Tunai" });
  await d(f).getByLabel(/^Dibayar dari/).selectOption({ label: "Kas Kecil" }); // akun WAJIB dipilih; saran = akun pembayaran asal
  await d(f).getByLabel(/^Referensi transfer refund/).fill("RF-0001");
  await d(f).getByLabel(/^Alasan refund/).fill("Peserta berkurang satu orang; selisih dikembalikan tunai.");
  await shot(f, "pay-refund-dialog", { title: "Refund pembayaran (Finance Manager)", caption: "Uang yang dikembalikan kepada pelanggan dicatat sebagai Refund pada pembayaran asalnya — satu kali, terhubung ke pembayaran itu, dan otomatis memperbarui sisa tagihan. Jangan dicatat sebagai pengeluaran biasa dan jangan membalik pembayarannya.", dialog: true, h: 1600, marks: [
    { at: d(f).getByText(/Jangan mencatatnya lagi sebagai pengeluaran biasa/), text: "Pengingat: refund dicatat sekali di sini, bukan sebagai pengeluaran biasa." },
    { at: d(f).getByLabel(/^Jenis refund/), text: "Refund penuh (seluruh sisa pembayaran ini) atau sebagian." },
    { at: d(f).getByLabel(/^Uang dikembalikan/), text: "Nominal uang yang keluar. Kumulatif tidak boleh melebihi pembayaran asal." },
    { at: d(f).getByLabel(/^Dibayar dari/), text: "Rekening yang BENAR-BENAR mengeluarkan uang — wajib dipilih. Saran: akun yang menerima pembayaran asal, tetapi tidak harus sama." },
    { at: d(f).getByLabel(/^Referensi transfer refund/), text: "Nomor referensi transfer refund — membantu pencocokan dengan mutasi pengembalian." },
    { at: d(f).getByLabel(/^Alasan refund/), text: "Alasan wajib dan tercatat di audit." },
    { at: d(f).getByRole("button", { name: "Simpan refund" }), text: "Simpan. Klik ganda atau kirim ulang tidak mencatat dua kali." },
  ] });
  await d(f).getByRole("button", { name: "Simpan refund" }).click();
  await f.getByText("Refund dicatat.").waitFor();
  await f.waitForLoadState("networkidle");
  await f.reload();
  await f.waitForLoadState("networkidle");
  await shot(f, "pay-refund-done", { title: "Setelah refund", caption: "Baris Refund (negatif) muncul di daftar pembayaran beserta alasannya; pembayaran asal tetap tampil dengan lencana “Di-refund”, tidak dibalik. Sisa tagihan muncul kembali sebesar refund, dan tombol Balikkan hilang untuk pembayaran yang sudah di-refund.", fit: true, marks: [
    { at: f.getByRole("row", { name: /Peserta berkurang satu orang/ }), text: "Baris Refund: bernilai negatif, terhubung ke pembayaran asal." },
    { at: f.getByText(/Di-refund/).first(), text: "Pembayaran asal tetap sebagai riwayat; ditandai sudah di-refund." },
    { at: f.getByText("Sisa tagihan").first(), text: "Sisa tagihan muncul kembali (kewajiban pelanggan masih ada)." },
  ] });

  // ── Batalkan refund yang salah catat (Finance Manager) ──
  await f.getByRole("row", { name: /RF-0001/ }).getByRole("button", { name: "Batalkan refund" }).click();
  await f.waitForTimeout(400);
  await d(f).getByLabel(/^Alasan pembatalan refund/).fill("Nominal refund salah ketik; transfer pengembalian belum dilakukan.");
  await shot(f, "pay-refund-reverse-dialog", { title: "Batalkan refund yang salah catat (Finance Manager)", caption: "Refund yang keliru (uang belum benar-benar keluar, atau nominal/akun/PPh salah) tidak dihapus: sistem menambah baris pembalik yang menjadi cermin persis refund itu. Setelah itu pembayaran dapat di-refund lagi dengan nilai yang benar.", dialog: true, h: 1100, marks: [
    { at: d(f).getByText(/Hanya untuk refund yang/), text: "Hanya untuk refund yang SALAH CATAT. Bila uang memang sudah dikembalikan di bank, jangan dibatalkan." },
    { at: d(f).getByLabel(/^Alasan pembatalan refund/), text: "Alasan wajib dan tercatat di audit." },
    { at: d(f).getByRole("button", { name: "Batalkan refund" }), text: "Konfirmasi. Sisa tagihan, kas, PPN, dan PPh pulih; baris refund asli tampil “Sudah dibalik”." },
  ] });
  await d(f).getByRole("button", { name: "Batalkan refund" }).click();
  await f.getByText("Refund dibatalkan (dibalikkan).").waitFor();
  await f.waitForLoadState("networkidle");
  await f.reload();
  await f.waitForLoadState("networkidle");

  // ── Batalkan PPh dipotong saja (tanpa uang keluar) — hanya dibuka, tidak disimpan ──
  await f.getByRole("row", { name: /TRX-2026-0522/ }).getByRole("button", { name: "Refund", exact: true }).click();
  await f.waitForTimeout(400);
  await d(f).getByLabel(/^Jenis refund/).selectOption("WITHHOLDING_ONLY");
  await d(f).getByLabel(/^Referensi pembatalan bukti potong/).fill("Surat pembatalan bukti potong No. 17/2026");
  await d(f).getByLabel(/^Alasan refund/).fill("Pelanggan membatalkan bukti potong PPh 23 atas transaksi ini.");
  await shot(f, "pay-refund-pph-only", { title: "Batalkan PPh dipotong saja (tanpa uang keluar)", caption: "Bila pelanggan membatalkan bukti potong, pilih “Batalkan PPh dipotong saja”. Tidak ada uang keluar: metode, akun, dan bukti transfer tidak diminta, dan baris ini tidak muncul di rekonsiliasi.", dialog: true, h: 1100, marks: [
    { at: d(f).getByLabel(/^Jenis refund/), text: "Pilih “Batalkan PPh dipotong saja”." },
    { at: d(f).getByTestId("refund-pph-only-note"), text: "Penjelasan: tanpa uang keluar, tidak ada pergerakan kas/bank." },
    { at: d(f).getByLabel(/^PPh dipotong yang dibatalkan/), text: "PPh yang dibatalkan (maksimal sisa PPh pembayaran itu)." },
    { at: d(f).getByRole("button", { name: "Simpan pembatalan PPh" }), text: "Simpan. PPh kembali menjadi tagihan dan kredit pajak berkurang." },
  ] });
  await d(f).getByRole("button", { name: "Batal", exact: true }).click();
  await f.waitForTimeout(300);
}
