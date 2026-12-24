import { classifyStatus, clipText, isFraudAccept, normalizeHeader, type SettlementCsvRow, type SettlementDateRole } from "./settlement-csv";

/**
 * ═══════════ PENCOCOKAN SETTLEMENT MIDTRANS — ATURAN KEPUTUSAN (R7-C2; keputusan CEO #113) — fungsi MURNI, tanpa DB ═══════════
 * Satu pembayaran web dicatat FMS dengan nominal BRUTO yang di-charge Midtrans (`grossAmount` = nominal program + biaya layanan), order id, dan id transaksi.
 * Laporan settlement Midtrans memuat baris-baris untuk transaksi itu. Aturan:
 *   • COCOK  = SEMUA baris laporan untuk pembayaran ini sah: id transaksi (bila ada di baris) sama, status settlement/capture (fraud accept bila kolom fraud ada),
 *              dan nominal bruto SAMA PERSIS.
 *   • SELISIH = ada baris untuk pembayaran ini yang berbeda — alasan terstruktur di bawah (satu baris yang berbeda cukup; baris yang cocok tidak menutupinya).
 *   • BELUM_DICOCOKKAN = tidak ada baris untuk pembayaran ini (bukan keputusan impor; keadaan awal).
 * Tidak ada toleransi nominal: selisih Rp1 pun SELISIH — selisih pencairan akibat biaya Midtrans dibereskan Finance saat pencairan (#109), bukan disembunyikan di sini.
 *
 * ── SEL STATUS KOSONG (R7-E5, temuan P7R-3) ──
 * Pada berkas yang PUNYA kolom status, baris dengan sel status kosong (atau hanya spasi) BUKAN bukti: SELISIH `STATUS_TIDAK_DIKENAL` (baris yang tidak menyatakan statusnya tidak
 * boleh dianggap "selesai"; alasan yang sama dengan teks status asing — satu baris yang tidak dapat dipercaya cukup untuk SELISIH, baris lain yang sah tidak menutupinya). Berkas TANPA
 * kolom status diperlakukan seperti sebelumnya (semua baris dianggap settlement; berkasnya diberi peringatan oleh parser). Pembedanya `SettlementCsvRow.statusColumn`; untuk baris
 * tersimpan (riwayat aturan lengket, di bawah) dibaca dari `mapping` berkas impornya. Alasan ini bukan lengket.
 *
 * ── ATURAN LENGKET (R7-E1, temuan P7R-1) — `decidePaymentWithHistory` ──
 * Keputusan satu pembayaran dinilai dari SEMUA baris yang diketahui untuk pembayaran itu: baris berkas yang sedang diimpor DITAMBAH baris yang sudah tersimpan dari impor-impor
 * sebelumnya (semua batch; `integration_settlement_rows` dengan `matchId` pembayaran ini). Bukan hanya berkas baru: laporan lama yang diunduh ulang (rentang tumpang tindih, sidik
 * berkas berbeda) tidak boleh menghapus kabar buruk yang sudah tercatat. Dua alasan LENGKET: REFUND_CHARGEBACK dan FRAUD_BUKAN_ACCEPT (uang dikembalikan/ditarik; kartu tidak lolos fraud).
 *   • Selama ada baris lengket yang belum digantikan, hasilnya SELISIH. KETIADAAN baris (berkas lama yang tidak memuatnya) TIDAK mengubahnya.
 *   • Hanya baris yang LEBIH BARU yang dapat menggantikannya: tanggal baris (`settlementDate`) STRICT lebih akhir daripada tanggal baris lengket TERAKHIR, dan SEMUA baris yang lebih baru
 *     dari tanggal itu sah (settlement/capture-accept, nominal sama). Contoh: challenge 10 Jan → accept 12 Jan = COCOK; settlement 10 Jan → refund 15 Jan → impor ulang rentang 1–10 Jan =
 *     tetap SELISIH (baris 10 Jan bukan lebih baru dari refund 15 Jan); urutan impor terbalik pun sama (aturan memakai tanggal baris, bukan urutan impor).
 *   • Tanggal SAMA dengan baris lengket = bukan lebih baru (tidak menggantikan): gagal-aman. Tanggal KOSONG: baris lengket tanpa tanggal tidak dapat digantikan oleh apa pun (tidak ada yang
 *     dapat dibuktikan lebih baru); baris tanpa tanggal tidak pernah dihitung "lebih baru" (juga tidak pernah menggantikan baris lengket bertanggal).
 *   • PERAN TANGGAL (R7-F1, temuan T2-1). Tanggal baris dapat berarti tanggal SETTLEMENT (kolom settlement_time) di satu berkas dan tanggal TRANSAKSI (kolom transaction_time) di berkas lain — dua hal
 *     yang tidak boleh dibandingkan (refund bertanggal transaksi asli 10 Jan "lebih tua" daripada settlement 11 Jan padahal uangnya dikembalikan sesudahnya). Setiap baris membawa `dateRole` (diturunkan
 *     dari judul kolom tanggal berkasnya; lihat settlement-csv.ts). ATURAN: sebuah baris hanya dapat MENGGANTIKAN baris lengket bila PERAN TANGGALNYA SAMA dengan peran tanggal baris lengket, dan
 *     peran itu DIKENAL (SETTLEMENT atau TRANSACTION). Selain itu baris lengket tetap berlaku = SELISIH (gagal-aman). Rinci:
 *       – baris lengket berperan TAK DIKENAL (judul generik "tanggal"/"date", atau batch lama yang `mapping`-nya tidak memuat judul tanggal) tidak dapat digantikan oleh apa pun — juga oleh baris
 *         berperan tak dikenal lain: tidak ada bukti keduanya menyatakan hal yang sama;
 *       – baris lengket berperan CAMPUR (mis. challenge bertanggal settlement + refund bertanggal transaksi): tidak ada baris yang sama perannya dengan keduanya ⇒ tidak dapat digantikan;
 *       – baris berperan lain TIDAK dibandingkan sama sekali: tidak menggantikan dan (seperti baris tanpa tanggal) tidak ikut dihitung sebagai "lebih baru" yang harus sah;
 *       – baris kembar dengan peran berbeda BUKAN kembar (kuncinya memuat peran), supaya himpunan bukti — dan hasilnya — tidak bergantung pada urutan tiba.
 *   • ZONA WAKTU (R7-F1): `settlementDate` sudah tanggal kalender WIB hasil normalisasi parser (Z/UTC/GMT/offset → UTC+7; tanpa zona dianggap WIB). Perbandingan "lebih baru" memakai TITIK WAKTU awal
 *     hari WIB (`dayStamp`, bilangan), bukan perbandingan teks. Resolusinya HARI: dua baris pada hari kalender WIB yang sama tidak lebih baru satu dari yang lain (tanggal sama = bukan lebih baru).
 *     Untuk berkas lama yang tanggalnya tersimpan tanpa konversi (sebelum R7-F1) nilai tersimpan dipakai apa adanya.
 *   • Baris KEMBAR (isi sama persis menurut `duplicateKey`, tanggal sama, DAN peran tanggal sama) di berbagai berkas dihitung sekali; isi sama dengan tanggal berbeda tetap dua bukti (yang kedua lebih baru).
 *     Di dalam SATU berkas aturannya sama (isi DAN tanggal sama = DUPLIKAT, dibuang oleh perencana impor; isi sama bertanggal berbeda = dua bukti), supaya hasil tidak bergantung pada apakah baris-baris yang sama datang dalam satu berkas atau beberapa.
 *   • Baris bernominal BEDA / alasan biasa (NOMINAL_BERBEDA, STATUS_BUKAN_SETTLEMENT, TRANSAKSI_BERBEDA, STATUS_TIDAK_DIKENAL): TIDAK lengket — berkas yang terakhir diimpor menentukan seperti
 *     sebelumnya (berkas koreksi dapat membalik SELISIH menjadi COCOK). Baris biasa yang lebih baru juga tidak menggantikan baris lengket (bukan "menyatakan lain").
 *   • PENGGANTIAN HANYA MEMBATALKAN BARIS LENGKET (R7-F2, temuan T2-2). Bila baris lengket tergantikan, keputusan atas berkas yang SEDANG diimpor TIDAK dibuang: baris bermasalah dengan alasan biasa di berkas
 *     itu (pending tanpa tanggal, nominal beda bertanggal 14 Jan, ID transaksi lain, sel status kosong, baris berperan tanggal lain — baris yang tidak ikut menentukan *penggantian* tetap bagian dari berkas)
 *     tetap menentukan. Hasil = keputusan berkas baru sendiri (`base`, tanpa baris lengketnya yang ikut tergantikan) BILA ITU SELISIH — alasan berkas baru dipakai, bukan alasan lengket yang sudah gugur;
 *     COCOK hanya bila berkas baru juga tidak memuat baris bermasalah. Contoh: riwayat refund 15 Jan + berkas (settlement 20 Jan sah + pending TANPA tanggal) ⇒ SELISIH STATUS_BUKAN_SETTLEMENT, persis
 *     hasil berkas yang sama tanpa riwayat refund. Akibat desain (#134a): pembayaran yang baris lengketnya tergantikan dan yang memuat baris bermasalah biasa mengikuti berkas terakhir, seperti pembayaran
 *     tanpa baris lengket; berkas terakhir yang hanya memuat refund lama yang sudah tergantikan tidak memuat baris bermasalah ⇒ COCOK.
 *   • URUTAN PENILAIAN SATU BARIS (R7-F5, temuan T2-5, keputusan #134a) — `judgeRow`: refund/chargeback → capture dengan fraud ≠ accept → ID transaksi berbeda → status belum/bukan settlement, tak dikenal,
 *     atau sel status kosong → nominal. Kabar buruk yang LENGKET (dua pertama) didahulukan atas ID transaksi, sehingga baris refund/chargeback (atau capture challenge/deny) yang membawa ID transaksi LAIN tetap
 *     REFUND_CHARGEBACK / FRAUD_BUKAN_ACCEPT dan lengket — dulu TRANSAKSI_BERBEDA (non-lengket) sehingga impor ulang laporan lama dapat menghapusnya. Baris selain itu dengan ID berbeda tetap TRANSAKSI_BERBEDA.
 *     Baris refund ber-ID lain mengikuti semua aturan lengket di atas (peran tanggal F1, penggantian F2, keadaan sama F3) persis seperti refund ber-ID sama.
 *     ID TRANSAKSI PADA RINCIAN LENGKET (R7-G2, T3-2): rincian dua alasan lengket memuat ID transaksi baris yang bermasalah bila baris itu membawa ID (`, ID transaksi "…"` di akhir rincian penilaian
 *     baris; ID yang sama dengan yang dikirim web pun ditulis) — dulu sengaja tidak, sehingga refund transaksi Y dianggap keadaan SAMA dengan refund transaksi X yang sudah ditinjau (lihat KEADAAN SELISIH
 *     YANG SAMA). Rincian alasan biasa tidak berubah. Teks bebas dari berkas pada rincian lengket (ID dan teks fraud status) ditulis dengan escape tanda pisah panjang (`evidenceText`) agar tidak pernah membentuk penanda
 *     " — LENGKET: " yang dipakai `evidenceCore` untuk memotong (fraud status berpenanda dulu membuang seluruh ID dari inti). Rincian ini hanya dibaca halaman/pemeriksaan pembayaran (tampilan) dan `isSameSelisihState`; tidak keluar lewat API mesin (kontrak v1.2 tidak berubah).
 *   • Tanpa baris lengket sama sekali, keputusan = `decidePayment` atas baris berkas baru (perilaku lama, tidak berubah).
 *
 * ── KEADAAN SELISIH YANG SAMA (R7-F3, temuan T2-3) — `isSameSelisihState` ──
 * Pembayaran yang sudah SELISIH dan dinilai SELISIH lagi oleh impor berikutnya hanya dianggap TIDAK BERUBAH (baris pencocokan tidak disentuh; catatan tinjauan Finance tetap berlaku, #121) bila yang
 * ditinjau sama: (1) KODE ALASAN sama, (2) NOMINAL LAPORAN (baris dasar) sama, dan (3) ISI baris dasar sama — teks pada rincian alasan setelah letak baris, mis. status "pending" vs "deny", ID transaksi
 * lain, fraud challenge vs deny, selisih Rp2.500 vs Rp5.000.000. Selain itu baris pencocokan DITULIS ULANG (batch baru) dan tinjauan lama gugur (`batchIdAtReview` ≠ `batchId`, dihitung tanpa UPDATE).
 * ID TRANSAKSI (R7-G2, T3-2): pada alasan LENGKET (refund/chargeback, fraud bukan accept) ID transaksi baris dasar ikut isi baris dasar (rincian memuat `, ID transaksi "…"`, lihat `judgeRow`): refund
 * transaksi Y dengan status dan nominal yang sama BUKAN keadaan sama dengan refund transaksi X yang sudah ditinjau — baris pencocokan ditulis ulang dan tinjauan atas X gugur. Bukti IDENTIK (ID, status,
 * nominal sama) tetap SAMA walau letak baris, nama berkas, atau tanggalnya berbeda (termasuk berkas yang sama diimpor ulang sehingga baris dasarnya kini dari riwayat), juga bila teks fraud status memuat penanda
 * " — LENGKET: " (di-escape pada rincian; ID tetap ikut inti). ID hadir hanya di satu sisi (berkas
 * dengan dan tanpa kolom ID transaksi) dibandingkan KONSERVATIF: berbeda ⇒ ditulis ulang. Batas yang disengaja (turunan F3; usulan W-13, #154): baris refund/fraud transaksi LAIN yang BUKAN baris dasar
 * hanya menambah "(+k baris bermasalah lain)" dan tidak membuka tinjauan. Baris dasar = baris lengket terpilih menurut urutan: prioritas alasan (`SETTLEMENT_REASON_ORDER`: refund/chargeback
 * lebih dulu daripada fraud bukan accept), lalu tanggal paling akhir, lalu yang tercatat lebih dulu. Jadi yang BUKAN baris dasar (audit tahap 4, T4-1; lebih lebar daripada kalimat "lebih lama atau sama"):
 * (i) refund/fraud lain yang bertanggal lebih lama atau SAMA dengan baris dasar beralasan sama; (ii) baris lengket TANPA tanggal (tidak mengalahkan baris bertanggal yang alasannya sama); (iii) fraud bukan accept
 * transaksi lain selama masih ada baris refund/chargeback — juga bila bertanggal LEBIH BARU (prioritas alasan dibandingkan lebih dulu daripada tanggal). SEBALIKNYA refund transaksi lain yang bertanggal LEBIH BARU daripada
 * baris dasar refund menjadi baris dasar baru (ID berbeda ⇒ tinjauan gugur). Kasus TERPISAH (iv), berbeda jenis: berkas TANPA kolom ID transaksi tidak dapat membedakan transaksi — dua refund transaksi berbeda yang sama-sama
 * tanpa ID memiliki inti bukti identik, jadi tinjauan tidak terbuka walau salah satunya menjadi baris dasar.
 * Opsi B (himpunan ID transaksi bermasalah ikut tanda "keadaan sama") TIDAK dikerjakan sampai CEO memerintahkannya (#154); bila kelak diperintahkan, rancangannya menutup kasus (ii) dan (iii) bila barisnya ber-ID, bukan kasus (iv) (tanpa ID tidak ada yang dapat dibedakan); cakupan yang dikerjakan ditentukan CEO saat memerintahkannya (24 Des 2026). Dikunci tes di
 * `tests/unit/settlement-sticky-trx-id.test.ts` ("BATAS YANG DIPERLUAS").
 * BUKAN bagian definisi (bukti yang sama ditulis ulang dengan bentuk lain tidak boleh membuka tinjauan): letak baris di berkas ("Baris N"), nama berkas asal baris dasar ("(berkas F)" — pada alasan
 * lengket baris dasar berpindah dari berkas baru ke riwayat saat laporan lama diimpor ulang), tanggal baris, penjelasan lengket (" — LENGKET: …"), dan jumlah baris bermasalah LAIN
 * ("(+k baris bermasalah lain)"; batas yang disengaja: baris bermasalah tambahan beralasan sama tidak membuka tinjauan, barisnya tetap terlihat di rincian berkas impor). Dasar perbandingan hanya
 * yang disimpan di baris pencocokan (`reasonCode`, `reasonDetail` terpotong `SETTLEMENT_REASON_DETAIL_MAX`, `reportAmount`) — tanpa kolom baru; `evidenceCore` memotong awalan dan akhiran itu dari kedua sisi.
 * Pemotongan 500 karakter TIDAK PERNAH mengenai inti bukti (termasuk ID): hanya penjelasan lengket yang terpotong, dan nama berkas pada awalan dipersingkat bila rincian tidak muat (angka batas nyata: komentar `evidenceCore`).
 * Nama berkas pada awalan ditulis TANPA tanda kurung (`fileLabel`; tinjauan tahap 3): `)` di dalam nama ("laporan (final): v2.csv") akan menghentikan pemotongan awalan di dalam nama itu dan menggugurkan tinjauan pada bukti yang sama.
 */

export type SettlementReasonCode =
  | "NOMINAL_BERBEDA" | "REFUND_CHARGEBACK" | "STATUS_BUKAN_SETTLEMENT" | "STATUS_TIDAK_DIKENAL" | "TRANSAKSI_BERBEDA" | "FRAUD_BUKAN_ACCEPT";

/** Urutan = prioritas penampilan bila satu pembayaran punya beberapa baris bermasalah (yang paling berat lebih dulu). */
export const SETTLEMENT_REASON_ORDER: readonly SettlementReasonCode[] = [
  "REFUND_CHARGEBACK", "FRAUD_BUKAN_ACCEPT", "TRANSAKSI_BERBEDA", "NOMINAL_BERBEDA", "STATUS_BUKAN_SETTLEMENT", "STATUS_TIDAK_DIKENAL",
];
/** Alasan LENGKET (R7-E1): sekali tercatat, hanya baris yang lebih baru (tanggal lebih akhir) yang dapat menggantikannya; ketiadaan baris tidak. */
export const STICKY_REASONS: readonly SettlementReasonCode[] = ["REFUND_CHARGEBACK", "FRAUD_BUKAN_ACCEPT"];
export const isStickyReason = (r: SettlementReasonCode | null): boolean => r !== null && STICKY_REASONS.includes(r);
export const SETTLEMENT_REASONS: Record<SettlementReasonCode, { label: string; hint: string }> = {
  REFUND_CHARGEBACK: { label: "Refund / chargeback di laporan Midtrans", hint: "Laporan Midtrans mencatat uang pembayaran ini dikembalikan atau ditarik (refund/chargeback). FMS belum mendukung refund web (fase 2): periksa di dashboard Midtrans, lalu tangani manual di FMS. Selisih ini LENGKET: laporan lama yang diimpor ulang tidak membalikkannya; hanya baris bertanggal lebih akhir yang sah." },
  FRAUD_BUKAN_ACCEPT: { label: "Status fraud bukan accept", hint: "Laporan menyatakan transaksi kartu ini berstatus fraud selain accept (challenge/deny). Pembayaran ini tidak boleh dianggap diterima: periksa di dashboard Midtrans. Selisih ini LENGKET: hanya baris bertanggal lebih akhir yang sah (mis. accept sesudah challenge) yang membalikkannya." },
  TRANSAKSI_BERBEDA: { label: "ID transaksi berbeda", hint: "Order ID sama tetapi ID transaksi di laporan berbeda dari yang dikirim web. Periksa di dashboard Midtrans transaksi mana yang sebenarnya dibayar." },
  NOMINAL_BERBEDA: { label: "Nominal berbeda", hint: "Nominal bruto di laporan Midtrans berbeda dari nominal yang dicharge menurut web. Periksa pembayaran di dashboard Midtrans; selisih pencairan akibat biaya diurus Finance saat pencairan (#109), bukan di sini." },
  STATUS_BUKAN_SETTLEMENT: { label: "Status belum/bukan settlement", hint: "Laporan memuat transaksi ini tetapi statusnya belum/bukan settlement (mis. pending, expire, cancel, deny). Pembayaran ini belum terbukti: periksa di dashboard Midtrans." },
  STATUS_TIDAK_DIKENAL: { label: "Status tidak dikenal", hint: "Teks status di laporan tidak dikenali FMS, atau sel statusnya kosong pada berkas yang memiliki kolom status, sehingga baris itu tidak dianggap bukti. Periksa statusnya di dashboard Midtrans; bila teksnya memang sah, minta pengembang menambahkan istilah itu." },
};
export const isSettlementReason = (v: unknown): v is SettlementReasonCode => typeof v === "string" && v in SETTLEMENT_REASONS;

/** Yang dicatat FMS untuk satu pembayaran web (dari `integration_settlement_matches`). */
export interface ExpectedPayment {
  midtransOrderId: string;
  midtransTransactionId: string;
  /** Nominal bruto yang di-charge (rupiah bulat). */
  expectedAmount: number;
  /** Nominal program tanpa biaya layanan (hanya untuk petunjuk pada pesan selisih). */
  programAmount?: number | null;
}

export interface RowVerdict { ok: boolean; reason: SettlementReasonCode | null; detail: string | null }

const rp = (n: number) => `Rp${n.toLocaleString("id-ID")}`;

/**
 * Teks bebas dari berkas pada rincian LENGKET (R7-G2): ID transaksi DAN teks fraud status (keduanya ditulis lewat fungsi ini). Setiap tanda pisah panjang (—, U+2014) diberi SATU garis miring terbalik di
 * depannya (\— ). Hanya itu yang dilakukan — teksnya tidak pernah dipotong. Alasannya `evidenceCore`: ia memotong rincian di penanda " — LENGKET: " PERTAMA; teks yang memuat penanda itu akan terpotong
 * di dalam teks itu — pada ID, dua ID berbeda dengan awalan sama dianggap bukti yang sama; pada teks fraud status (yang ditulis SEBELUM tag ID), seluruh ID ikut terbuang dari inti (temuan peninjau;
 * parser menerima fraud status berpenanda dan barisnya tetap FRAUD_BUKAN_ACCEPT). Penanda diawali spasi lalu "—"; sesudah escape setiap "—" didahului garis miring terbalik (bukan spasi), jadi penanda
 * tidak pernah dapat terbentuk di dalam teks dari berkas. Escape ini INJEKTIF: membuang satu garis miring terbalik di depan setiap "—" mengembalikan teks asli, juga untuk teks yang sendiri memuat
 * garis miring terbalik; teks berbeda ⇒ rincian berbeda. Konsekuensi panjang: ID 100 karakter dapat menjadi 200 dan fraud status 60 (61 tersimpan) karakter menjadi 120 (semuanya "—"); itu dihitung pada
 * `evidenceCore` dan dipakai `decidePaymentWithHistory`. STATUS refund TIDAK di-escape dan tidak perlu: teks yang lolos sebagai refund (`classifyStatus`) bila dinormalkan harus tepat sama dengan salah
 * satu kata refund/chargeback, sedangkan penanda menyisakan huruf "lengket" setelah normalisasi — status berpenanda berstatus TIDAK DIKENAL, bukan refund (dijaga tes).
 */
const evidenceText = (s: string): string => s.replace(/\u2014/g, "\\\u2014");
/** Tanda ID pada rincian alasan lengket (R7-G2): `, ID transaksi "…"`, kosong bila baris tanpa ID. Berakhir dengan tanda kutip, bukan ")" — tidak pernah dapat disangka "(+k baris bermasalah lain)". */
const stickyIdTag = (row: SettlementCsvRow): string => (row.transactionId === null ? "" : `, ID transaksi "${evidenceText(row.transactionId)}"`);

/**
 * Menilai SATU baris laporan terhadap pembayaran yang dikenal. Urutan pemeriksaan = prioritas alasan (R7-F5, temuan T2-5, keputusan #134a):
 *   1. refund/chargeback            → REFUND_CHARGEBACK  (lengket)
 *   2. capture dengan fraud ≠ accept → FRAUD_BUKAN_ACCEPT (lengket)
 *   3. ID transaksi berbeda          → TRANSAKSI_BERBEDA
 *   4. status belum/bukan settlement, tak dikenal, atau sel status kosong (berkas ber-kolom status)
 *   5. nominal bruto berbeda
 * Kabar buruk yang LENGKET (1 dan 2) didahulukan atas ID transaksi: baris refund yang membawa ID transaksi lain tetap kabar refund (sebelumnya TRANSAKSI_BERBEDA, non-lengket, sehingga dapat
 * terhapus oleh impor ulang laporan lama). Baris selain itu dengan ID berbeda tetap TRANSAKSI_BERBEDA.
 * R7-G2 (T3-2): rincian alasan LENGKET (1 dan 2) MEMUAT ID transaksi baris bila baris itu membawa ID (`row.transactionId !== null`; tanda `, ID transaksi "…"` di akhir rincian, ID ditulis
 * lewat `evidenceText`) — walau ID-nya sama dengan yang dikirim web. Tanpa ID di baris: tanpa tanda itu. Aturannya dipasang SEKALI di `no`, untuk SEMUA alasan lengket (alasan lengket baru tidak
 * dapat lupa memuat ID); rincian alasan biasa tidak berubah. Inilah yang membuat refund/fraud transaksi LAIN bukan "keadaan sama" pada `isSameSelisihState` (kepala berkas). Teks fraud status (di
 * depan tag ID) juga ditulis lewat `evidenceText`: bila tidak, fraud status yang memuat penanda " — LENGKET: " memotong rincian SEBELUM tag ID dan ID hilang dari inti (susulan R7-G2).
 */
export function judgeRow(expected: ExpectedPayment, row: SettlementCsvRow): RowVerdict {
  const no = (reason: SettlementReasonCode, detail: string): RowVerdict => ({ ok: false, reason, detail: isStickyReason(reason) ? `${detail}${stickyIdTag(row)}` : detail });
  const kind = classifyStatus(row.statusText);
  if (kind === "REFUND") return no("REFUND_CHARGEBACK", `Status di laporan "${row.statusText}" (nominal ${rp(row.grossAmount)})`);
  // Kartu: capture hanya sah bila fraud accept (#113). Kolom fraud yang kosong/tidak ada = tidak ada informasi (FMS sudah menolak capture tanpa accept saat menerima kiriman web).
  // R7-F5: diperiksa sebelum ID transaksi, seperti refund — fraud bukan accept juga alasan lengket.
  if (kind === "SETTLED" && row.statusText !== null && /^capture/.test(normalizeHeader(row.statusText)) && row.fraudStatusText !== null && !isFraudAccept(row.fraudStatusText)) {
    return no("FRAUD_BUKAN_ACCEPT", `Status capture dengan fraud status "${evidenceText(row.fraudStatusText)}" di laporan`);
  }
  if (row.transactionId !== null && row.transactionId !== expected.midtransTransactionId) {
    return no("TRANSAKSI_BERBEDA", `ID transaksi di laporan "${row.transactionId}" berbeda dari yang dikirim web "${expected.midtransTransactionId}"`);
  }
  if (kind === "NOT_SETTLED") return no("STATUS_BUKAN_SETTLEMENT", `Status di laporan "${row.statusText}", bukan settlement`);
  if (kind === "UNKNOWN") return no("STATUS_TIDAK_DIKENAL", `Status di laporan "${row.statusText}" tidak dikenali`);
  // R7-E5 (P7R-3): berkas PUNYA kolom status tetapi sel baris ini kosong → baris tidak menyatakan statusnya, bukan bukti. Berkas tanpa kolom status: seperti sebelumnya.
  if (kind === "MISSING" && row.statusColumn) return no("STATUS_TIDAK_DIKENAL", "Sel status kosong pada berkas yang memiliki kolom status (baris ini tidak menyatakan statusnya, bukan bukti)");
  if (row.grossAmount !== expected.expectedAmount) {
    const hint = expected.programAmount != null && row.grossAmount === expected.programAmount ? " (sama dengan nominal program TANPA biaya layanan — periksa apakah laporan memakai nominal bersih)" : "";
    return no("NOMINAL_BERBEDA", `Nominal di laporan ${rp(row.grossAmount)}, nominal yang dicharge menurut web ${rp(expected.expectedAmount)}, selisih ${rp(row.grossAmount - expected.expectedAmount)}${hint}`);
  }
  return { ok: true, reason: null, detail: null };
}

export interface PaymentDecision {
  status: "COCOK" | "SELISIH";
  reason: SettlementReasonCode | null;
  detail: string | null;
  /** Baris yang menjadi dasar keputusan (COCOK: baris pertama; SELISIH: baris bermasalah terberat/pertama). */
  basis: SettlementCsvRow;
  /** Berkas asal `basis`: null = berkas yang sedang diimpor; selain itu nama berkas impor sebelumnya (keputusan LENGKET/pengganti ditetapkan oleh baris tersimpan). */
  basisFile: string | null;
  /** Penilaian per baris untuk baris BERKAS BARU (dasar hasil per baris di rincian impor), terlepas dari aturan lengket. */
  verdicts: { row: SettlementCsvRow; verdict: RowVerdict }[];
}

/** Keputusan untuk satu pembayaran dari SEMUA barisnya (≥ 1; baris kembar sudah dibuang pemanggil). */
export function decidePayment(expected: ExpectedPayment, rows: SettlementCsvRow[]): PaymentDecision {
  if (rows.length === 0) throw new Error("decidePayment: tidak ada baris");
  const verdicts = rows.map((row) => ({ row, verdict: judgeRow(expected, row) }));
  const bad = verdicts.filter((v) => !v.verdict.ok);
  if (bad.length === 0) return { status: "COCOK", reason: null, detail: null, basis: rows[0]!, basisFile: null, verdicts };
  const worst = [...bad].sort((a, b) => SETTLEMENT_REASON_ORDER.indexOf(a.verdict.reason!) - SETTLEMENT_REASON_ORDER.indexOf(b.verdict.reason!) || a.row.rowNo - b.row.rowNo)[0]!;
  const extra = bad.length > 1 ? ` (+${bad.length - 1} baris bermasalah lain)` : "";
  return { status: "SELISIH", reason: worst.verdict.reason, detail: `Baris ${worst.row.rowNo}: ${worst.verdict.detail}${extra}`, basis: worst.row, basisFile: null, verdicts };
}

/** Satu baris laporan yang diketahui untuk satu pembayaran: baris berkas baru (`fileName` null) atau baris tersimpan dari impor sebelumnya (nama berkasnya). */
export interface EvidenceRow { row: SettlementCsvRow; fileName: string | null }

/**
 * Nama berkas pada penanda letak baris "Baris N (berkas NAMA), tanggal D: …" TANPA tanda kurung (kurung → siku; R7-F3, tinjauan tahap 3): `evidenceCore` membuang penanda itu dengan mencari tanda kurung
 * penutup PERTAMA yang diikuti ": ", jadi ")" di dalam nama ("laporan (final): v2.csv") menghentikannya di dalam nama dan inti bukti ikut terbawa nama berkas — impor ulang bukti yang sama lalu
 * dianggap berubah dan menggugurkan catatan tinjauan. Hanya teks penanda yang berubah; `basisFile` (jejak audit) tetap nama asli.
 */
const fileLabel = (name: string): string => name.replace(/\(/g, "[").replace(/\)/g, "]");
/**
 * Muat nama berkas (`fileLabel`) ke paling banyak `room` karakter (R7-G2): yang terlalu panjang dipotong tanpa membelah pasangan surrogate dan diakhiri "…". Hanya dipakai untuk penanda letak baris;
 * tanda kurung sudah tidak ada di dalamnya, jadi "…" tidak mengubah cara `DETAIL_WHERE` mencari kurung penutup pertama. `room` < 1 (tidak mungkin pada masukan yang diizinkan parser) menghasilkan "…".
 */
const fitLabel = (label: string, room: number): string => (label.length <= room ? label : `${clipText(label, Math.max(room - 1, 0))}…`);

/**
 * Keputusan dengan RIWAYAT (R7-E1, P7R-1): lihat aturan LENGKET di kepala berkas. `fresh` = baris berkas yang sedang diimpor untuk pembayaran ini (≥ 1; kembar sudah dibuang pemanggil),
 * `history` = baris tersimpan dari impor sebelumnya untuk pembayaran yang sama (boleh kosong). Fungsi murni.
 */
export function decidePaymentWithHistory(expected: ExpectedPayment, fresh: SettlementCsvRow[], history: EvidenceRow[]): PaymentDecision {
  const base = decidePayment(expected, fresh);
  // Seluruh bukti: riwayat dulu (urutan impor), lalu berkas baru; kembar (isi sama + tanggal sama + peran tanggal sama) dihitung sekali.
  const seen = new Set<string>();
  const evidence: { e: EvidenceRow; verdict: RowVerdict; order: number }[] = [];
  for (const e of [...history, ...fresh.map((row): EvidenceRow => ({ row, fileName: null }))]) {
    const k = `${duplicateKey(e.row)}\u0002${e.row.settlementDate ?? ""}`;
    const kr = `${k}\u0002${e.row.dateRole}`; // R7-F1: peran tanggal ikut kunci — dua refund 10 Jan dengan peran berbeda adalah dua bukti, bukan kembar
    if (seen.has(kr)) continue;
    seen.add(kr);
    evidence.push({ e, verdict: judgeRow(expected, e.row), order: evidence.length });
  }
  const sticky = evidence.filter((x) => !x.verdict.ok && isStickyReason(x.verdict.reason));
  if (sticky.length === 0) return base; // tanpa baris lengket: perilaku lama (berkas terbaru menentukan)

  type Ev = (typeof evidence)[number];
  // Tanggal baris sebagai TITIK WAKTU (awal hari kalender WIB, ms epoch), bukan teks — perbandingan di bawah bilangan ini (R7-F1). `settlementDate` sudah WIB (dinormalkan parser).
  const dateOf = (x: Ev): number | null => { const d = x.e.row.settlementDate; return d === null ? null : dayStamp(d); };
  const roleOf = (x: Ev) => x.e.row.dateRole;
  const undated = sticky.some((x) => dateOf(x) === null);
  const latest = sticky.reduce<number | null>((m, x) => { const d = dateOf(x); return d !== null && (m === null || d > m) ? d : m; }, null);
  // R7-F1: peran tanggal baris lengket. Penggantian hanya mungkin bila SEMUA baris lengket berperan SATU peran yang dikenal; baris pengganti wajib berperan sama.
  const stickyRoles = [...new Set(sticky.map(roleOf))];
  const role: SettlementDateRole | null = stickyRoles.length === 1 ? stickyRoles[0]! : null; // null = campur
  const roleLocked = role === null || role === "UNKNOWN";
  // "Lebih baru" = tanggal STRICT lebih akhir daripada baris lengket terakhir DAN peran tanggal sama; baris tanpa tanggal atau berperan lain tidak pernah lebih baru; baris lengket tanpa tanggal atau
  // berperan campur/tak dikenal tidak dapat digantikan.
  const newer = undated || latest === null || roleLocked ? [] : evidence.filter((x) => dateOf(x) !== null && dateOf(x)! > latest && roleOf(x) === role);
  if (newer.length > 0 && newer.every((x) => x.verdict.ok)) {
    // R7-F2 (T2-2): penggantian hanya membatalkan baris LENGKET. Baris berkas baru yang bermasalah dengan alasan biasa (pending tanpa tanggal, nominal beda 14 Jan, peran tanggal lain, ...) tetap
    // menentukan — "berkas terakhir menentukan" (#134a) — sehingga hasilnya = keputusan berkas baru sendiri (`base`) bila itu SELISIH, persis hasil berkas yang sama tanpa riwayat. `base` di sini
    // = penilaian berkas baru TANPA baris lengketnya sendiri: di cabang ini SEMUA baris lengket berperan satu peran dan bertanggal ≤ `latest`, jadi seluruhnya tergantikan (refund 15 Jan + settlement
    // 20 Jan dalam SATU berkas tetap COCOK; yang dihitung hanya baris bermasalah lain). Penilaian per baris (`verdicts`) tetap memuat semua baris berkas baru.
    const own = base.verdicts.filter((v) => v.verdict.ok || !isStickyReason(v.verdict.reason)).map((v) => v.row);
    if (own.length > 0) {
      const ownDecision = decidePayment(expected, own);
      if (ownDecision.status === "SELISIH") return { ...ownDecision, verdicts: base.verdicts };
    }
    const last = newer.reduce((m, x) => (dateOf(x)! > dateOf(m)! || (dateOf(x) === dateOf(m) && x.order > m.order) ? x : m));
    return { status: "COCOK", reason: null, detail: null, basis: last.e.row, basisFile: last.e.fileName, verdicts: base.verdicts };
  }

  const rank = (x: Ev) => SETTLEMENT_REASON_ORDER.indexOf(x.verdict.reason!);
  const rep = [...sticky].sort((a, b) => rank(a) - rank(b) || (dateOf(b) ?? 0) - (dateOf(a) ?? 0) || a.order - b.order)[0]!;
  const others = evidence.filter((x) => !x.verdict.ok && x !== rep).length;
  const repDate = rep.e.row.settlementDate;
  const latestText = latest === null ? "" : sticky.find((x) => dateOf(x) === latest)!.e.row.settlementDate;
  const unlike = role !== null && role !== "UNKNOWN" ? evidence.filter((x) => dateOf(x) !== null && roleOf(x) !== role) : [];
  const why = undated
    ? "baris lengket ini tanpa tanggal, jadi tidak ada baris lain yang dapat dibuktikan lebih baru"
    : role === null
      ? `baris lengket memakai kolom tanggal yang berbeda (${stickyRoles.map((r) => DATE_ROLE_NOUN[r]).join(" dan ")}), jadi tanggalnya tidak dapat dibandingkan dengan baris mana pun`
      : role === "UNKNOWN"
        ? "kolom tanggal berkas baris lengket ini tidak dikenal (bukan tanggal settlement atau tanggal transaksi), jadi tidak ada baris lain yang dapat dibuktikan lebih baru"
        : (newer.length > 0 ? `ada ${newer.length} baris bertanggal setelah ${latestText} tetapi tidak semuanya sah` : `belum ada baris bertanggal setelah ${latestText} yang menyatakan lain`)
          + (unlike.length > 0 ? `; ${unlike.length} baris lain memakai ${[...new Set(unlike.map((x) => DATE_ROLE_NOUN[roleOf(x)]))].join(" dan ")} yang tidak dapat dibandingkan dengan ${DATE_ROLE_NOUN[role]}` : "");
  // Rincian = letak baris + INTI BUKTI (`rep.verdict.detail`, memuat ID transaksi baris; R7-G2) + jumlah baris lain + penjelasan lengket. Hanya yang terakhir yang boleh terpotong saat disimpan
  // (`SETTLEMENT_REASON_DETAIL_MAX`); agar inti, jumlah, dan penandanya SELALU masuk batas itu, satu-satunya bagian yang dapat memanjang tanpa batas pasti — NAMA BERKAS pada penanda letak (bukan
  // bukti; jejak audit `basisFile` tetap nama asli) — dipersingkat hanya bila rincian tidak muat. ID tidak pernah dipotong.
  const extraText = others > 0 ? ` (+${others} baris bermasalah lain)` : "";
  const dateText = repDate ? `, tanggal ${repDate}` : "";
  const fileText = rep.e.fileName === null
    ? ""
    : ` (berkas ${fitLabel(fileLabel(rep.e.fileName), SETTLEMENT_REASON_DETAIL_MAX - `Baris ${rep.e.row.rowNo} (berkas )${dateText}: ${rep.verdict.detail}${extraText}${DETAIL_LENGKET}`.length)})`;
  const detail = `Baris ${rep.e.row.rowNo}${fileText}${dateText}: ${rep.verdict.detail}${extraText}${history.length > 0 ? `${DETAIL_LENGKET}${why}` : ""}`;
  return { status: "SELISIH", reason: rep.verdict.reason, detail, basis: rep.e.row, basisFile: rep.e.fileName, verdicts: base.verdicts };
}

/** Panjang maksimal `reasonDetail` yang disimpan pada baris pencocokan: penulis (impor) memotongnya; `isSameSelisihState` membandingkan dengan nilai yang sudah terpotong itu. */
export const SETTLEMENT_REASON_DETAIL_MAX = 500;

const DETAIL_WHERE = /^Baris \d+(?: \(berkas [\s\S]*?\))?(?:, tanggal \d{4}-\d{2}-\d{2})?: /; // "Baris N", "Baris N (berkas F), tanggal D" — letak baris, bukan bukti
const DETAIL_LENGKET = " — LENGKET: "; // penjelasan mengapa baris lengket belum tergantikan — turunan himpunan bukti, bukan bukti
const DETAIL_EXTRA = / \(\+\d+ baris bermasalah lain\)$/; // jumlah baris bermasalah lain

/**
 * Inti BUKTI pada rincian alasan SELISIH: rincian penilaian baris dasar tanpa awalan letak baris/berkas/tanggal, tanpa penjelasan lengket, dan tanpa jumlah baris bermasalah lain (R7-F3).
 * Aman terhadap pemotongan `SETTLEMENT_REASON_DETAIL_MAX` (500 karakter) saat disimpan — dihitung ulang pada R7-G2 sesudah ID transaksi masuk inti alasan lengket dan dihitung ulang lagi pada susulannya
 * sesudah teks fraud status ikut di-escape, dengan batas masukan NYATA parser (settlement-csv.ts): ID ≤ 100 (`MAX_ID_CHARS`; ≤ 200 sesudah `evidenceText` memberi garis miring terbalik di depan setiap "—"),
 * teks status/fraud ≤ 60 (≤ 61 sesudah tersimpan dengan tanda petik rumus; fraud status ≤ 120 sesudah `evidenceText`: tanda petik dan karakter rumus 2 + 59 × 2, atau 60 × 2), nominal ≤ 15 digit
 * ("Rp-999.999.999.999.999" = 22 karakter), nomor baris ≤ 7 digit (berkas ≤ 1.000.000 karakter), nama berkas ≤ 200 (≤ 201 tersimpan). Alasan lengket (satu-satunya yang memuat nama berkas dan
 * penjelasan): letak "Baris N, tanggal D: " ≤ 35 + inti ≤ 385 (refund 114 + tanda ID 217 = 331; fraud 36 + 120 + 12 = 168 + tanda ID 217 = 385; tanda ID = `, ID transaksi "` 16 + ID 200 + `"` 1)
 * + jumlah ≤ 30 (" (+4999 baris bermasalah lain)") + penanda 12 = 462 TANPA nama berkas, ditambah " (berkas )" 10 dan nama berkas (≤ 201) = 673 pada masukan terburuk — tidak muat. Karena itu
 * `decidePaymentWithHistory` mempersingkat NAMA BERKAS pada penanda letak (bukan bukti; "…"; `basisFile` tetap nama asli) sampai letak + inti + jumlah + penanda ≤ 500: pada masukan terburuk
 * (fraud 60 "—" + ID 100 "—" + 4.999 baris lain) nama menyisakan 500 − 472 = 28 karakter (27 + "…"; tidak pernah < 1). Alasan lain (tanpa nama berkas/penjelasan): letak 15 + inti ≤ 259
 * (TRANSAKSI_BERBEDA; terbesar) + jumlah ≤ 30 = 304 < 500. Jadi inti (termasuk ID), jumlah, dan penandanya SELALU ada di 500 karakter pertama; yang terpotong hanya penjelasan lengket (teks ASCII:
 * pemotongan tidak pernah membelah pasangan surrogate). Inti sendiri tidak pernah dipotong. (Diuji: tests/unit/settlement-sticky-trx-id.test.ts — kasus terburuk dan fuzz.)
 */
export function evidenceCore(detail: string | null): string {
  let s = (detail ?? "").replace(DETAIL_WHERE, "");
  const at = s.indexOf(DETAIL_LENGKET);
  if (at >= 0) s = s.slice(0, at);
  return s.replace(DETAIL_EXTRA, "");
}

/** Bagian baris pencocokan yang ditulis impor untuk keadaan SELISIH (`reasonCode`, `reasonDetail`, `reportAmount`). */
export interface StoredSelisihState { reasonCode: string | null; reasonDetail: string | null; reportAmount: number | null }

/**
 * `true` bila keputusan `next` (SELISIH) menyatakan keadaan yang SAMA dengan yang tersimpan: kode alasan sama, nominal laporan sama, dan isi baris dasar sama (lihat "KEADAAN SELISIH YANG SAMA" di kepala
 * berkas). Dipakai perencana impor: sama = UNCHANGED (tidak ada penulisan; tinjauan lama berlaku); selain itu = UPDATED_SELISIH (baris pencocokan ditulis ulang dengan batch baru).
 */
export function isSameSelisihState(stored: StoredSelisihState, next: PaymentDecision): boolean {
  return next.status === "SELISIH" && stored.reasonCode === next.reason && stored.reportAmount === next.basis.grossAmount && evidenceCore(stored.reasonDetail) === evidenceCore(next.detail);
}

/** Sebutan peran tanggal pada keterangan alasan (bahasa Indonesia, untuk Finance). */
const DATE_ROLE_NOUN: Record<SettlementDateRole, string> = { SETTLEMENT: "tanggal settlement", TRANSACTION: "tanggal transaksi", UNKNOWN: "tanggal tak dikenal" };

/** Titik waktu (ms epoch) awal hari kalender WIB untuk "YYYY-MM-DD". Perbandingan "lebih baru" memakai bilangan ini, bukan teks tanggal (R7-F1). */
const dayStamp = (isoDate: string): number => Date.parse(`${isoDate}T00:00:00+07:00`);

/** Kunci baris kembar: isi yang sama persis (order id, id transaksi, nominal, status, fraud). Tanggal tidak ikut — baris yang sama diekspor dua kali dengan tanggal berbeda tetap kembar. */
export const duplicateKey = (r: SettlementCsvRow): string =>
  [r.orderId, r.transactionId ?? "", r.grossAmount, (r.statusText ?? "").toLowerCase().replace(/[^a-z0-9]/g, ""), (r.fraudStatusText ?? "").toLowerCase().replace(/[^a-z0-9]/g, "")].join("\u0001");
