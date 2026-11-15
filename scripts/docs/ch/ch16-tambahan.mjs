// Gambar tambahan untuk tiga panduan per peran: fitur baru (pengaman lintas modul, jurnal serupa, pemeriksaan pembayaran, pembalikan perlu klasifikasi)
// dan seluruh bab Administrator (pengguna, pengaturan, keuangan, pajak, integrasi). Berjalan paling akhir: data dari bab lain sudah ada.
import { randomUUID } from "node:crypto";
import { PrismaClient } from "@prisma/client";
import { shot, BASE } from "../lib.mjs";

const O = { Origin: BASE };
const wib = (n = 0) => new Date(Date.now() + 7 * 3_600_000 + n * 86_400_000).toISOString().slice(0, 10);
const json = async (r) => { if (!r.ok()) throw new Error(`${r.url()} → ${r.status()} ${(await r.text()).slice(0, 300)}`); return (await r.json()).data; };
/** Hanya penanda yang elemennya ada (halaman dapat berbeda isi menurut data demo). */
const present = async (marks) => { const out = []; for (const m of marks) { if (await m.at.first().count()) out.push(m); else console.log(`  (penanda dilewati: ${m.text.slice(0, 50)})`); } return out; };

export async function run({ S, F, A }) {
  const s = S.page, f = F.page, a = A.page;
  const d = (p) => p.locator("dialog[open]");
  const db = new PrismaClient({ datasources: { db: { url: process.env.TEST_DATABASE_URL } } });
  try {
    // ───────── data bantu ─────────
    const cust = (await json(await f.request.get(`${BASE}/api/customers/search?q=Cahaya`)))[0].id;
    const prod = (await json(await f.request.get(`${BASE}/api/products/search?q=Pelayanan`)))[0].id;
    const coa = (await json(await f.request.get(`${BASE}/api/finance/coa`))).find((c) => c.code === "4-2200").id;
    const bank = (await json(await f.request.get(`${BASE}/api/finance/cash-accounts`))).find((x) => x.name === "Bank Mandiri IDR");
    const proof = async () => json(await f.request.post(`${BASE}/api/payments/proof`, { headers: O, multipart: { file: { name: "bukti-dp.pdf", mimeType: "application/pdf", buffer: Buffer.from("%PDF-1.4\n%%EOF\n") } } })).then((x) => x.id);
    const mk = async (note, price, extra = {}) => {
      const dr = await json(await f.request.post(`${BASE}/api/invoices`, { headers: O, data: { customerId: cust, invoiceDate: wib(), paymentMethod: "Transfer", paymentTermDays: 7, dueDateBasis: "CALENDAR_DAYS",
        lines: [{ productId: prod, description: note, quantity: 1, unit: "Paket", unitPrice: price, discount: 0, taxConfigId: null }], ...extra } }));
      return json(await f.request.post(`${BASE}/api/invoices/${dr.id}/issue`, { headers: O, data: {} }));
    };
    const legacy = async (q) => { await db.$executeRawUnsafe(`ALTER TABLE payments DISABLE TRIGGER USER`); try { await db.$executeRawUnsafe(q); } finally { await db.$executeRawUnsafe(`ALTER TABLE payments ENABLE TRIGGER USER`); } };

    // ───────── A. Pembayaran vs penerimaan lain yang sama (lintas modul) ─────────
    const invA = await mk("Pelatihan Pelayanan Prima — kelas Desember", 6_000_000);
    await json(await s.request.post(`${BASE}/api/finance/entries`, { headers: O, data: { requestKey: randomUUID(), entryDate: wib(), cashAccountId: bank.id, counterAccountId: coa, direction: "IN", amount: 6_000_000, description: "Setoran sponsor kelas Desember", reference: "SETOR-1206" } }));
    await s.goto(`${BASE}/invoices/${invA.id}`);
    await s.getByRole("button", { name: "Catat pembayaran" }).click();
    await s.waitForTimeout(300);
    await d(s).getByLabel(/^Nominal/).fill("6000000");
    await d(s).getByLabel(/^Referensi transfer/).fill("TRX-1206");
    await d(s).getByLabel(/^Diterima di/).selectOption({ label: "Bank Mandiri IDR" });
    await d(s).getByRole("button", { name: "Simpan pembayaran" }).click();
    await d(s).getByTestId("payment-similar-entry").waitFor();
    await shot(s, "pay-cross-warn", {
      title: "Uang yang sama sudah tercatat lewat pintu lain", dialog: true,
      caption: "Pembayaran invoice dibandingkan dengan penerimaan lain dan DP (rekening, nominal uang, tanggal ±7 hari sama) — walau penerimaan lain itu masih menunggu persetujuan. Penyimpanan ditahan sampai Anda memeriksa.",
      marks: [
        { at: d(s).getByTestId("payment-similar-entry"), text: "Catatan yang sudah ada: jenis (penerimaan lain / DP / pembayaran), tanggal, nominal, status, dan siapa yang mencatat." },
        { at: d(s).getByRole("button", { name: "Tetap catat sebagai pembayaran terpisah" }), text: "Pilih hanya bila memang dua penerimaan berbeda; alasan wajib (minimal 5 karakter) dan tercatat di audit log." },
        { at: d(s).getByRole("button", { name: "Simpan pembayaran" }), text: "Tertahan (nonaktif) sampai peringatan ini ditangani." },
      ],
    });
    await d(s).getByRole("button", { name: "Batal" }).click();

    // ───────── B. Data lama: DP sebelum saldo awal + pembalikan atas pembayaran sebelum saldo awal ─────────
    const acct = await db.cashAccount.findFirstOrThrow({ where: { name: "Bank Mandiri IDR" } });
    const open = acct.openingDate.toISOString().slice(0, 10);
    const before = (n) => new Date(Date.parse(`${open}T00:00:00Z`) - n * 86_400_000).toISOString().slice(0, 10);
    // B1: DP Rp4.500.000 yang tercatat sebelum saldo awal (keadaan data lama)
    const invDp = await mk("Pelatihan Pelayanan Prima — DP lama", 19_500_000, { downPayment: 4_500_000, dpReceivedDate: open, dpCashAccountId: bank.id, dpMethod: "Transfer", dpReference: "DP-LAMA-01", dpProofFileId: await proof(), dpOpeningConfirmed: true });
    await legacy(`UPDATE payments SET "paymentDate" = '${before(2)}' WHERE "invoiceId" = '${invDp.id}' AND "isDownPayment" = true`);
    // B2: pembayaran bertanggal sebelum saldo awal yang kemudian dibalik (kasus 01151)
    const invRv = await mk("Pelatihan Pelayanan Prima — salah tanggal", 8_000_000);
    const pay = await json(await f.request.post(`${BASE}/api/payments`, { headers: O, data: { invoiceId: invRv.id, paymentDate: open, amount: 8_000_000, method: "Transfer", reference: "SALAH-TGL", cashAccountId: bank.id, confirmOpeningDate: true, requestKey: randomUUID() } }));
    await json(await f.request.post(`${BASE}/api/payments/${pay.id}/reverse`, { headers: O, data: { reason: "Salah tanggal: uang masuk pada hari berbeda" } }));
    await legacy(`UPDATE payments SET "paymentDate" = '${before(3)}' WHERE id = '${pay.id}'`);

    await f.goto(`${BASE}/cash/reversals`);
    await f.waitForLoadState("networkidle");
    await shot(f, "cash-reversals", {
      title: "Pembalikan perlu klasifikasi", fit: true,
      caption: "Pembalikan atas pembayaran yang bertanggal sebelum saldo awal akun: buku tidak pernah menghitung pembayaran aslinya tetapi menghitung pembaliknya. Finance memutuskan per pembalikan; sebelum diputuskan angka tidak berubah.",
      marks: await present([
        { at: f.getByTestId("reversal-review-item"), text: "Satu pembalikan: pembayaran asli, pembalik, pembayaran pengganti, bukti bank, dan dampak angka bila dinyatakan salah catat." },
        { at: f.getByRole("button", { name: "Klasifikasikan" }), text: "Putuskan: Salah catat (pembalik dilewati bersama aslinya) atau Uang nyata (tetap dihitung). Alasan wajib." },
      ]),
    });

    // B3: riwayat vs buku — pembayaran pra-saldo-awal dan pembalikannya tampil terpisah di Rekap Pembayaran dan Dashboard (sebelum diklasifikasikan: pembalik masih dihitung)
    await f.goto(`${BASE}/reports?type=payments`);
    await f.waitForLoadState("networkidle");
    await shot(f, "rpt-payments-buku", {
      title: "Rekap Pembayaran: riwayat vs uang yang dihitung sebagai kas", fit: true,
      caption: "Pembayaran bertanggal sebelum saldo awal akun ditandai “Sebelum saldo awal akun” dan tidak dihitung sebagai kas; ringkasan di bawah tabel memisahkan neto riwayat dari yang dihitung buku beserta sebabnya.",
      marks: await present([
        { at: f.getByRole("columnheader", { name: "Di Buku Kas" }), text: "Status tiap baris di buku (dihitung / sebelum saldo awal / belum berakun / pembalikan salah catat dilewati)." },
        { at: f.getByTestId("report-summary"), text: "Neto riwayat, yang dihitung sebagai kas, dan yang tidak dihitung menurut sebabnya. Riwayat = dihitung + tidak dihitung." },
      ]),
    });
    await f.goto(`${BASE}/dashboard`);
    await f.waitForLoadState("networkidle");
    await shot(f, "dash-buku", {
      title: "Dashboard: riwayat pembayaran vs dihitung sebagai kas", fit: true,
      caption: "Kartu Pembayaran Invoice menampilkan riwayat; di bawahnya angka yang dihitung sebagai kas di buku (pembayaran invoice saja) dan, bila berbeda, tautan Lihat selisih (selisih dan sebabnya muncul sebagai keterangan). Klik kartu atau tautannya untuk membuka Rekap Pembayaran.",
      marks: await present([
        { at: f.getByTestId("kpi-extra").first(), text: "Dihitung sebagai kas di buku — ruang lingkup: pembayaran invoice saja (bandingkan dengan Penerimaan dari invoice di Arus Kas)." },
        { at: f.getByTestId("kpi-extra").nth(1), text: "Bila berbeda: tautan Lihat selisih menuju Rekap Pembayaran; arahkan kursor untuk keterangan selisih dan sebabnya (sebelum saldo awal akun, belum berakun, pembalikan salah catat dilewati)." },
      ]),
    });

    await f.goto(`${BASE}/cash/payment-checks`);
    await f.waitForLoadState("networkidle");
    await shot(f, "cash-checks", {
      title: "Pemeriksaan pembayaran", fit: true,
      caption: "Memeriksa semua pembayaran dalam lima kelompok. Kartu Pembalikan/refund menghitung pembayaran berbendera (informasi); kelompok lain menampilkan yang perlu tindakan.",
      marks: await present([
        { at: f.getByTestId("sum-NO_ACCOUNT"), text: "Tanpa akun: uang tercatat di akun penampung 1-1450 (pendapatan, belum di saldo rekening mana pun)." },
        { at: f.getByTestId("sum-OPENING"), text: "Sebelum/tepat pada saldo awal akun: ditandai perlu pemeriksaan." },
        { at: f.getByTestId("sum-REVERSAL_REFUND"), text: "Pembalikan/refund: informasi; refund diringkas neto." },
        { at: f.getByTestId("payment-check-item"), text: "Satu pembayaran: bendera, bukti rekening (tercocok bank / dikonfirmasi / belum terbukti), dan tombol Alokasikan / Konfirmasi." },
      ]),
    });

    await f.goto(`${BASE}/cash/payment-checks?invoice=${invDp.number}`);
    await f.waitForLoadState("networkidle");
    await shot(f, "cash-checks-dp", {
      title: "Pemeriksaan DP sebuah invoice", fit: true,
      caption: "DP bertanggal sebelum saldo awal akunnya ditandai “sebelum saldo awal — perlu pemeriksaan”: dampak buku, bukti, dan tombol konfirmasi. DP tidak otomatis dibalik atau dicatat ulang.",
      marks: await present([
        { at: f.getByTestId("dp-check"), text: "Kartu pemeriksaan DP: akun yang tercatat menerima, hubungan dengan saldo awal, mutasi bank bernominal sama, dan kesimpulan." },
        { at: f.getByTestId("dp-book-effect"), text: "Dampak buku: tidak dihitung di saldo rekening (sebelum saldo awal)." },
        { at: f.getByRole("button", { name: "Konfirmasi sudah termasuk saldo awal" }), text: "Finance menekannya HANYA setelah memastikan dari rekening koran; barulah tampil “DIKONFIRMASI Finance”." },
      ]),
    });

    // B4: kasus invoice 00434 — pembayaran uji coba TANPA akun, dibalik pada hari yang sama, invoice dibatalkan "CONTOH SAJA" → ditandai "data uji — selesai diperiksa"
    const invTd = await mk("Contoh uji coba — Nila Assyifa (CONTOH)", 2_000_000);
    const payTd = await json(await f.request.post(`${BASE}/api/payments`, { headers: O, data: { invoiceId: invTd.id, paymentDate: wib(), amount: 2_000_000, method: "Transfer", reference: "UJI-COBA", cashAccountId: bank.id, requestKey: randomUUID() } }));
    await legacy(`UPDATE payments SET "cashAccountId" = NULL WHERE id = '${payTd.id}'`);
    const revTd = await json(await f.request.post(`${BASE}/api/payments/${payTd.id}/reverse`, { headers: O, data: { reason: "Transaksi uji coba awal: dibalik" } }));
    await json(await f.request.post(`${BASE}/api/invoices/${invTd.id}/cancel`, { headers: O, data: { reason: "CONTOH SAJA" } }));
    await legacy(`UPDATE payments SET "paymentDate" = '${before(5)}' WHERE id IN ('${payTd.id}', '${revTd.id}')`);
    await f.goto(`${BASE}/cash/payment-checks?invoice=${invTd.number}`);
    await f.waitForLoadState("networkidle");
    await f.getByTestId("test-data-open").click();
    await f.waitForTimeout(800);
    await shot(f, "cash-checks-testdata", {
      title: "Tandai sebagai data uji — selesai diperiksa", dialog: true, h: 1500,
      caption: "Untuk pembayaran percobaan yang tidak pernah memindahkan uang (dibayar, dibalik pada hari yang sama, invoice dibatalkan). Server membaca ulang semua syarat; tombol hanya aktif bila semuanya terpenuhi dan Anda mengisi alasan serta mencentang pernyataan. Pembukuan tidak berubah.",
      marks: await present([
        { at: d(f).getByTestId("test-data-facts"), text: "Fakta dibaca dari data: nomor & status invoice, pembayaran asli, pembalik, dan status akun KEDUANYA (tanpa akun)." },
        { at: d(f).getByTestId("test-data-checks"), text: "Syarat yang diperiksa server: invoice dibatalkan, pembalik langsung, netral (uang/PPh/PPN), tanggal sama, tanpa akun, tanpa refund aktif, tanpa pencocokan bank." },
        { at: d(f).getByTestId("test-data-scope"), text: "Hanya menutup pemeriksaan: tidak ada angka pembukuan yang berubah dan tidak ada akun yang diisi." },
        { at: d(f).getByTestId("test-data-confirm"), text: "Pernyataan wajib dicentang, bersama alasan (minimal 10 karakter)." },
      ]),
    });
    await d(f).getByLabel(/Alasan/).fill("Transaksi uji coba awal. Tidak ada uang yang benar-benar diterima atau dikeluarkan. Pembayaran telah dibalik dan invoice dibatalkan dengan alasan contoh.");
    await d(f).getByRole("checkbox").check();
    await d(f).getByTestId("test-data-submit").click();
    await f.getByTestId("badge-test-data").waitFor();
    await f.goto(`${BASE}/cash/payment-checks?reviewed=1`);
    await f.waitForLoadState("networkidle");
    await shot(f, "cash-checks-reviewed", {
      title: "Pemeriksaan pembayaran — Sudah ditinjau (data uji)", fit: true,
      caption: "Transaksi yang sudah ditandai tetap dapat ditemukan: alasan, pengguna, dan waktu keputusan terlihat. Barisnya tetap bertanda Tanpa akun dan Ada pembalikan (tidak tampak dialokasikan) dan dapat dibuka kembali dengan alasan.",
      marks: await present([
        { at: f.getByTestId("sum-TEST_DATA"), text: "Jumlah transaksi yang ditandai data uji dan syaratnya masih terpenuhi." },
        { at: f.getByTestId("badge-test-data").first(), text: "Data uji — sudah diperiksa: keluar dari daftar perlu tindakan." },
        { at: f.getByTestId("test-data-current").first(), text: "Alasan, pengguna, dan waktu keputusan; pembayaran tetap tanpa akun dan tidak ada angka pembukuan yang berubah." },
        { at: f.getByTestId("test-data-reopen").first(), text: "Keliru? Buka kembali dengan alasan; keputusan lama tetap sebagai riwayat." },
      ]),
    });

    // ───────── C. Jurnal serupa ─────────
    // Isi sama dengan jurnal Bab 9. Bila ternyata belum ada pembanding, percobaan pertama tersimpan; percobaan kedua pasti diperingatkan.
    let warned = false;
    for (let attempt = 1; attempt <= 2 && !warned; attempt++) {
      await f.goto(`${BASE}/journals`);
      await f.waitForLoadState("networkidle");
      await f.getByRole("button", { name: "Catat jurnal" }).click();
      await f.waitForTimeout(500);
      await d(f).getByLabel(/^Keterangan/).fill("Penyusutan peralatan kantor Oktober 2026");
      await d(f).getByLabel(/^Referensi/).fill("PNY-2026-10");
      await d(f).getByLabel("Akun baris 1").selectOption({ label: "6-2000 — Beban Penyusutan" });
      await d(f).getByLabel("Debit baris 1").fill("250000");
      await d(f).getByLabel("Akun baris 2").selectOption({ label: "1-2900 — Akumulasi Penyusutan" });
      await d(f).getByLabel("Kredit baris 2").fill("250000");
      await d(f).getByRole("button", { name: "Simpan jurnal" }).click();
      warned = await d(f).getByTestId("journal-similar").waitFor({ timeout: 10_000 }).then(() => true, () => false);
      console.log(`  jurnal serupa: percobaan ${attempt} → ${warned ? "peringatan tampil" : "tersimpan/tanpa peringatan"}`);
    }
    if (!warned) throw new Error("peringatan jurnal serupa tidak muncul setelah dua percobaan");
    await shot(f, "jrn-dup-warn", {
      title: "Peringatan jurnal serupa", dialog: true,
      caption: "Jurnal dengan isi baris yang sama (±7 hari) atau referensi dan nilai yang sama ditahan. Dua orang yang menyimpan hampir bersamaan pun diperiksa bergantian.",
      marks: await present([
        { at: d(f).getByTestId("journal-similar"), text: "Jurnal sebelumnya (nomor, tanggal, pencatat) yang mirip." },
        { at: d(f).getByRole("button", { name: "Tetap catat sebagai jurnal terpisah" }), text: "Hanya bila memang terpisah; alasan wajib dan tercatat di audit log." },
      ]),
    });
    await d(f).getByRole("button", { name: "Batal" }).click();

    // ───────── D. Administrator ─────────
    await a.goto(`${BASE}/settings?tab=users`);
    await a.waitForLoadState("networkidle");
    await shot(a, "adm-users", {
      title: "Pengaturan → Pengguna", fit: true,
      caption: "Administrator membuat akun, menetapkan peran, mereset password/2FA, dan menonaktifkan pengguna. Peran dan status akun sendiri tidak dapat diubah.",
      marks: await present([
        { at: a.getByRole("button", { name: "Tambah pengguna" }), text: "Tambah pengguna baru (nama, email, peran, password sementara)." },
        { at: a.getByLabel(/^Peran /).nth(1), text: "Ubah peran; pengguna perlu masuk ulang." },
        { at: a.getByRole("button", { name: "Reset password" }).first(), text: "Reset password (pengguna wajib menggantinya saat masuk)." },
        { at: a.getByRole("button", { name: "Nonaktifkan" }).first(), text: "Nonaktifkan akun (bukan dihapus)." },
      ]),
    });
    await a.getByRole("button", { name: "Tambah pengguna" }).click();
    await a.waitForTimeout(300);
    await d(a).getByLabel(/^Nama/).fill("Rina Kusuma");
    await d(a).getByLabel(/^Email/).fill("rina.kusuma@trilogika.test");
    await d(a).getByLabel(/^Peran/).selectOption({ label: "Staf Administrasi Keuangan" });
    await d(a).getByLabel(/^Password sementara/).fill("Sandi-Sementara-2026!");
    await shot(a, "adm-user-new", {
      title: "Menambah pengguna", dialog: true,
      caption: "Pengguna baru wajib mengganti password pada login pertama. Sampaikan password sementara lewat saluran yang aman.",
      marks: [
        { at: d(a).getByLabel(/^Nama/), text: "Nama lengkap pengguna." },
        { at: d(a).getByLabel(/^Email/), text: "Email unik; menjadi nama masuk." },
        { at: d(a).getByLabel(/^Peran/), text: "Peran dengan hak paling kecil yang cukup (least privilege)." },
        { at: d(a).getByLabel(/^Password sementara/), text: "Minimal 12 karakter, bukan password umum, tidak memuat nama/email." },
      ],
    });
    await d(a).getByRole("button", { name: "Batal" }).click();
    await a.getByRole("row", { name: /staff@trilogika\.test/ }).getByRole("button", { name: "Reset password" }).click();
    await a.waitForTimeout(300);
    await d(a).getByLabel(/^Password sementara baru/).fill("Sandi-Baru-Sementara-2026!");
    await shot(a, "adm-user-reset", {
      title: "Reset password pengguna", dialog: true,
      caption: "Dipakai bila pengguna lupa password atau akunnya terkunci. Sesi lama pengguna berakhir dan ia wajib menggantinya saat masuk.",
      marks: [
        { at: d(a).getByLabel(/^Password sementara baru/), text: "Password sementara baru (kekuatan yang sama dengan password biasa)." },
      ],
    });
    await d(a).getByRole("button", { name: "Batal" }).click();

    for (const [tab, id, title, cap, marks] of [
      ["company", "adm-company", "Pengaturan → Perusahaan & dokumen", "Identitas lembaga, penandatangan, logo/cap/tanda tangan, ketentuan pembayaran default, dan tampilan dokumen. Berlaku untuk invoice baru.", [
        { at: a.getByRole("heading", { name: "Identitas lembaga" }), text: "Identitas yang tercetak di setiap invoice baru." },
        { at: a.getByRole("heading", { name: "Penandatangan" }), text: "Nama, jabatan, dan teks penutup penandatangan." },
        { at: a.getByRole("heading", { name: "Logo, cap & tanda tangan" }), text: "Unggah berkas gambar (aturan ukuran ada di panduan)." },
        { at: a.getByRole("button", { name: "Simpan pengaturan" }), text: "Simpan; setiap perubahan tercatat di Audit Log." },
      ]],
      ["banks", "adm-banks", "Pengaturan → Rekening bank", "Rekening yang tercetak pada blok “Transfer Via” di invoice. Rekening nonaktif tidak muncul di invoice baru.", [
        { at: a.getByRole("button", { name: /Tambah rekening/ }), text: "Tambah rekening: label bank, nomor, nama pemilik." },
        { at: a.getByRole("button", { name: "Edit" }), text: "Ubah atau nonaktifkan rekening." },
      ]],
      ["numbering", "adm-numbering", "Pengaturan → Penomoran invoice", "Format nomor memakai token {PREFIX} {YYYY} {YY} {MM} {SEQ:n}. Aktivasi penomoran wajib sebelum invoice pertama diterbitkan; nomor tidak boleh mundur.", [
        { at: a.getByLabel(/^Format/), text: "Format nomor." },
        { at: a.getByLabel(/^Reset urutan/), text: "Tidak pernah / setiap tahun / setiap bulan." },
      ]],
      ["tax", "adm-tax-config", "Pengaturan → Pajak", "Konfigurasi pajak yang dapat dipilih per baris invoice. Tarif, DPP, dan metode tidak ditanamkan di kode; invoice terbit menyimpan salinan tarifnya.", [
        { at: a.getByRole("button", { name: "Tambah pajak" }), text: "Tambah konfigurasi pajak (kode, nama, tarif, metode, faktor DPP)." },
        { at: a.getByRole("button", { name: "Edit" }), text: "Ubah konfigurasi." },
      ]],
    ]) {
      await a.goto(`${BASE}/settings?tab=${tab}`);
      await a.waitForLoadState("networkidle");
      await shot(a, id, { title, caption: cap, fit: true, marks: await present(marks) });
    }

    await a.goto(`${BASE}/settings?tab=finance`);
    await a.waitForLoadState("networkidle");
    await a.getByRole("button", { name: "Tambah akun" }).first().click();
    await a.waitForTimeout(300);
    await d(a).getByLabel(/^Nama akun/).fill("Bank BNI IDR");
    await d(a).getByLabel(/^Saldo awal/).fill("10000000");
    await d(a).getByLabel(/^Tanggal saldo awal/).fill(wib());
    await shot(a, "adm-account-new", {
      title: "Menambah akun kas/bank", dialog: true,
      caption: "Setiap tempat uang adalah satu akun. Saldo awal per awal hari pada tanggal saldo awal; tanggal dikunci setelah ada mutasi dan perubahan saldo awal meminta alasan.",
      marks: await present([
        { at: d(a).getByLabel(/^Nama akun/), text: "Nama akun, mis. Bank Mandiri IDR atau Kas Kecil." },
        { at: d(a).getByLabel(/^Jenis/), text: "Kas atau Bank." },
        { at: d(a).getByLabel(/^Saldo awal/), text: "Saldo per AWAL HARI pada tanggal di samping — cocokkan dengan rekening koran." },
        { at: d(a).getByLabel(/^Tanggal saldo awal/), text: "Transaksi sebelum tanggal ini ditolak pada akun ini." },
      ]),
    });
    await d(a).getByRole("button", { name: "Batal" }).click();
    await a.getByRole("button", { name: "Tambah akun" }).nth(1).click();
    await a.waitForTimeout(300);
    await d(a).getByLabel(/^Kode/).fill("6-1250");
    await d(a).getByLabel(/^Nama/).fill("Beban Konsumsi Rapat");
    await shot(a, "adm-coa-new", {
      title: "Menambah akun bagan akun", dialog: true,
      caption: "Kode berformat d-dddd; digit pertama menentukan jenis (1 aset, 2 liabilitas, 3 ekuitas, 4 penghasilan, 5–7 beban).",
      marks: await present([
        { at: d(a).getByLabel(/^Kode/), text: "Kode akun, mis. 6-1250." },
        { at: d(a).getByLabel(/^Nama/), text: "Nama kategori." },
      ]),
    });
    await d(a).getByRole("button", { name: "Batal" }).click();

    await a.goto(`${BASE}/settings?tab=integration`);
    await a.waitForLoadState("networkidle");
    await a.getByRole("button", { name: /Buat kredensial/ }).click();
    await a.waitForTimeout(300);
    await d(a).getByLabel(/^Nama/).fill("Website pendaftaran");
    await d(a).getByLabel(/^Keterangan/).fill("Laravel — pendaftaran peserta pelatihan");
    const boxes = d(a).getByRole("checkbox");
    if (await boxes.count()) await boxes.first().check();
    await shot(a, "adm-integration-new", {
      title: "Membuat kredensial integrasi", dialog: true,
      caption: "Satu kredensial per sistem pengirim, dengan scope sesempit mungkin. Daftar IP dan batas permintaan per menit bersifat opsional.",
      marks: await present([
        { at: d(a).getByLabel(/^Nama/), text: "Nama sistem pengirim." },
        { at: boxes, text: "Scope yang diizinkan (least privilege)." },
        { at: d(a).getByLabel(/^Daftar IP/), text: "Opsional: satu IP per baris; kosong = semua IP (tanda tangan tetap wajib)." },
        { at: d(a).getByLabel(/^Batas permintaan/), text: "Batas permintaan per menit." },
      ]),
    });
    await d(a).getByRole("button", { name: "Buat", exact: true }).click();
    await d(a).getByRole("button", { name: "Saya sudah menyimpannya" }).waitFor();
    await shot(a, "adm-integration-secret", {
      title: "Rahasia hanya tampil sekali", dialog: true,
      caption: "Salin Key ID dan Rahasia sekarang dan simpan di tempat aman milik sistem pengirim. Rahasia tidak dapat ditampilkan lagi; bila hilang, lakukan rotasi.",
      marks: await present([
        { at: d(a).getByRole("button", { name: /^Salin/ }), text: "Salin Key ID dan Rahasia." },
        { at: d(a).getByRole("button", { name: "Saya sudah menyimpannya" }), text: "Klik hanya setelah rahasia tersimpan." },
      ]),
    });
    await d(a).getByRole("button", { name: "Saya sudah menyimpannya" }).click();
    await a.waitForTimeout(300);
    await shot(a, "adm-integration", {
      title: "Pengaturan → Integrasi", fit: true,
      caption: "Kredensial mesin-ke-mesin untuk website dan Portal. Setiap permintaan ditandatangani HMAC, berlaku sekali, dan dibatasi per scope.",
      marks: await present([
        { at: a.getByRole("button", { name: /Buat kredensial/ }), text: "Buat kredensial baru." },
        { at: a.getByRole("button", { name: "Rotasi rahasia" }).first(), text: "Rotasi rahasia (rahasia lama dapat tetap berlaku sementara)." },
        { at: a.getByRole("button", { name: "Cabut" }).first(), text: "Cabut: seluruh permintaan dengan kredensial ini langsung ditolak." },
      ]),
    });
  } finally {
    await db.$disconnect();
  }
}
