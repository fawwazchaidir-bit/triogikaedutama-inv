import "server-only";
import { z } from "zod";
import { prisma, transaction, type Tx } from "../db";
import { AppError, Errors } from "../errors";
import { parseInput } from "../validate";
import { assertCan, type Actor } from "../actor";
import { writeAudit } from "../audit";
import { dateToIso } from "../json";
import { formatRupiah } from "@/lib/finance/money";
import { clearingEntryViolation, clearingOpeningViolation, clearingPaymentViolation, isClearingPaymentAllowed, type ClearingAccountRef, type ClearingFenceViolation, type ClearingPaymentChannel } from "@/lib/integration/clearing-fence";
import { uuid } from "@/lib/validation/common";

/**
 * ═══════════ AKUN PENAMPUNG PAYMENT GATEWAY (keputusan CEO #108) ═══════════
 * Pembayaran peserta dari website WAJIB dicatat ke akun penampung "Midtrans (dalam penyelesaian)", bukan ke rekening bank biasa: uang Midtrans baru masuk
 * ke bank pada hari pencairan (T+n), dan pencairan itu dicatat Finance sebagai Transfer. Karena itu hanya akun yang DITETAPKAN Administrator sebagai
 * "akun penampung payment gateway" yang boleh menjadi akun penerima kredensial integrasi.
 *
 * Penanda disimpan di tabel INTEGRASI `integration_clearing_accounts` (kunci utama = akunnya), BUKAN kolom di `cash_accounts` — tabel kas lama tidak disentuh.
 * Pagar ada di dua tempat: (1) saat kredensial disimpan (`validateReceiving` di integration-clients.ts) dan (2) saat pembayaran diproses
 * (`precheckAccount` di participant-payments.ts; kredensial lama yang akunnya belum/tidak lagi bertanda ditolak ACCOUNT_NOT_CONFIGURED → kotak Pengecualian).
 * Penanda tidak dapat dicabut selama kredensial AKTIF masih memakai akunnya. Hanya Administrator (`integration:manage`); setiap tetapan/pencabutan diaudit.
 *
 * AKUN BARU SAJA (R7-E2; temuan audit P7R-2): sistem — bukan sekadar label Administrator — yang memastikan akun penampung bukan rekening operasional. Penandaan DITOLAK
 * bila akun sudah punya JEJAK apa pun (lihat `findAccountTraces`): pembayaran invoice, entri kas, transfer, saldo awal ≠ 0, rekening koran hasil impor (draft/final/arsip)
 * (pencocokan `bank_matches` selalu pada akun rekening korannya — trigger — dan ikut terhapus bersamanya, jadi tercakup), invoice ber-DP ke akun itu, atau pemeriksaan/alokasi pembayaran lama. Saldo awal 0 BUKAN jejak: akun yang baru dibuat dengan saldo awal 0 boleh ditandai.
 * Pesan galat menyebut JENIS dan jumlah jejak yang menghalangi (409 CLEARING_ACCOUNT_HAS_ACTIVITY).
 * Jurnal manual pada akun bagan akun kas tidak dihitung: sistem sudah melarangnya (`cash-accounts.ts`, `journals.ts`, `accrual-journals.ts`, `vendor-bills.ts`).
 *
 * AKUN BAGAN KHUSUS (R7-F4; temuan audit tahap 2 T2-4): buku besar dan neraca menghitung saldo per AKUN BAGAN (`coaAccountId`), bukan per akun kas. Bila akun penampung memakai akun bagan
 * yang sama dengan rekening bank (mis. 1-1200 Bank), saldo Midtrans "dalam penyelesaian" bercampur dengan saldo bank — padahal tujuan #108 justru memisahkannya, dan tidak ada keunikan
 * `coaAccountId` di basis data. Penandaan DITOLAK (409 CLEARING_ACCOUNT_SHARES_COA) bila akun kas LAIN — siapa pun: kas atau bank, aktif atau nonaktif, bertanda atau tidak — memakai akun
 * bagan yang sama dengan calon (`findCoaSharers`). Pemeriksaan berjalan di transaksi yang sama dengan pemeriksaan jejak, sesudah kunci akun `FOR UPDATE`, dan mengunci baris akun bagannya
 * `FOR UPDATE` (bertabrakan dengan `FOR KEY SHARE` dari FK pembuatan akun kas lain): akun kas yang SEDANG dibuat dengan akun bagan itu ditunggu lalu terlihat. Jalan keluarnya: Administrator
 * membuat akun bagan aset lancar BARU khusus Midtrans (mis. 1-1210 "Midtrans (dalam penyelesaian)") lebih dulu, lalu akun kas/bank barunya memakai akun bagan itu.
 *
 * ARAH BALIK (R7-G1; temuan audit tahap 3 T3-1): pagar R7-F4 hanya menjaga arah maju. Tanpanya, sesudah Midtrans ditetapkan pada 1-1210, pengguna dengan izin `finance:manage` masih dapat membuat
 * "Kas Kecil 2" pada 1-1210 sehingga saldo bercampur lagi. Kini `createCashAccount` MENOLAK (422 VALIDATION, galat kolom `coaAccountId`, `reason` COA_USED_BY_CLEARING_ACCOUNT; `assertCoaFreeOfClearingAccounts`)
 * akun bagan yang dipakai akun penampung — SEMUA baris penanda, aktif atau nonaktif, kas atau bank. Hanya akun penampung yang dihitung: akun bagan yang dipakai akun kas BIASA tetap boleh dipakai akun kas baru
 * (perilaku data lama tidak berubah). Satu-satunya penulis `cash_accounts.coaAccountId` adalah `createCashAccount` (ubah akun kas tidak dapat mengganti akun bagan; trigger basis data juga menahannya setelah ada mutasi),
 * jadi kedua pintu sudah tertutup. Jalan keluarnya sama untuk kedua arah: akun bagan aset lancar BARU khusus.
 * Penguncian KEDUA ARAH (tepat satu menang, tidak pernah keduanya): penetapan mengunci baris akun kas X `FOR UPDATE`, lalu baris akun bagan C `FOR UPDATE`, lalu memeriksa akun kas lain pada C; pembuatan akun kas Y
 * mengunci (baris `cash_accounts` default sejenisnya lewat `updateMany isDefault`, yang bisa saja X), lalu baris C `FOR KEY SHARE`, lalu memeriksa penanda pada C, lalu INSERT. Kedua sisi mengunci C SEBELUM
 * membaca tabel pihak lain dan menahannya sampai commit; `FOR KEY SHARE` bertabrakan dengan `FOR UPDATE`, jadi yang datang belakangan menunggu yang lebih dulu commit lalu melihat hasilnya. Urutan kunci
 * seragam cash_accounts → coa_accounts, sehingga tidak ada deadlock walau X adalah akun default sejenisnya (pemeriksaan sengaja SESUDAH `updateMany isDefault`). Kunci pembuatan sengaja `FOR KEY SHARE`, bukan `FOR UPDATE`:
 * `FOR UPDATE` bertabrakan dengan FK jalur jurnal/entri kas/tagihan yang sudah memegang kunci penasihat bersama `coa_cash_mapping` sementara INSERT akun kas meminta kunci eksklusifnya (deadlock; lihat `findClearingAccountsOnCoa`).
 *
 * Penyerialan terhadap penulisan jejak baru (READ COMMITTED): pemeriksaan jejak berjalan SETELAH `exclusiveLockAccount` (FOR UPDATE) dalam transaksi yang sama.
 * Semua penulis jejak mengunci baris akun: pencatat pembayaran/entri/transfer lewat `shareLockCashAccount` (FOR SHARE), sedangkan baris yang memuat FK ke akun
 * (rekening koran, pencocokan, DP invoice, pemeriksaan pembayaran) otomatis mengambil FOR KEY SHARE pada baris akun — keduanya bertabrakan dengan FOR UPDATE; ubah saldo awal
 * juga FOR UPDATE. Jadi jejak yang SEDANG ditulis menunggu (atau ditunggu) penandaan, lalu terlihat oleh pemeriksaan di bawah; tidak ada jejak yang lolos tanpa terhitung.
 * Batas: jejak yang ditulis SESUDAH penandaan commit sah-sah saja (akun penampung memang menerima pembayaran web); aturannya hanya melarang menandai akun yang SUDAH dipakai.
 *
 * Penguncian (READ COMMITTED): tetapkan/cabut mengunci baris akun FOR UPDATE; menyimpan kredensial & memproses pembayaran mengunci akun FOR SHARE sebelum membaca
 * penanda. Jadi pencabutan yang berbarengan dengan penyimpanan kredensial berujung salah satu ditolak (kredensial baru melihat penanda hilang, atau pencabutan
 * melihat kredensial yang baru tersimpan) — tidak pernah kedua-duanya lolos.
 *
 * PAGAR PENGGUNAAN AKUN PENAMPUNG (R7-G3; keputusan CEO #145, usulan W-9 OPSI B): uang pelanggan web masuk lewat mesin integrasi dan keluar lewat TRANSFER ke rekening bank; entri kas dan pembayaran MANUAL
 * lain di akun itu mencampur saldo Midtrans (#108). Pada akun yang bertanda penampung (aktif ATAU nonaktif; setelah dicabut akun kembali bebas):
 *   (a) entri kas manual HANYA berkategori 4-2100 (uang masuk) atau 6-1800 (uang keluar) — selisih pencairan (#109): `assertClearingEntryAllowed`, dipanggil `createEntryTx` (cash-entries.ts) sehingga
 *       entri manual, entri dari mutasi bank, pembayaran tagihan pemasok, setoran pajak, prabayar, dan pengganti Koreksi semuanya ikut dipagari;
 *   (b) pembayaran invoice manual HANYA pada invoice asal website (`invoices.externalSource` terisi) — pelunasan yang belum otomatis (#143): `assertClearingPaymentAllowed`, dipanggil `recordPayment` (payments.ts)
 *       dan `assertDpDetails` (invoices.ts; DP saat diajukan/diterbitkan — invoice lokal tidak punya externalSource, jadi pada praktiknya ditolak), serta penahan "CLEARING_ACCOUNT_PAYMENT_NOT_WEB" pada pratinjau/simpan
 *       pengaitan akun pembayaran lama (`buildAllocationPreview`, payment-checks.ts);
 *   (c) saldo awal dan tanggal saldo awal tidak dapat diubah (nilai yang SAMA bukan perubahan): `assertClearingOpeningUnchanged`, dipanggil `updateCashAccount` (cash-accounts.ts);
 *   (d) [R7-H1; keputusan CEO #155, melengkapi #145] refund (`refundPayment`, payments.ts) yang dibayar KELUAR dari akun penampung HANYA untuk invoice asal website: `assertClearingPaymentAllowed` jalur "REFUND",
 *       dipanggil sesudah `requireMoneyAccount` (kunci akun FOR SHARE) seperti `recordPayment`; refund invoice lokal ditolak dengan pesan yang mengarahkan ke akun asal pembayaran. Refund khusus PPh (uang 0)
 *       tidak mengeluarkan uang dari akun mana pun, jadi tidak dipagari.
 * TIDAK dipagari (teks keputusan): transfer (keluar, masuk, pembalikan), pembayaran dari mesin integrasi (`insertPaymentRowTx` lewat `recordWebPayment`), pembalikan pembayaran, pembalikan entri kas
 * (`reverseEntryTx`; baris REVERSAL memperbaiki entri yang SUDAH sah). Pagar sengaja TIDAK dipasang di `requireMoneyAccount` karena fungsi itu dipakai bersama jalur mesin; refund memanggilnya sendiri.
 * Galat: 422 VALIDATION, galat kolom yang sudah tampil pada formulir, `extra.reason` CLEARING_ACCOUNT_ENTRY_CATEGORY / CLEARING_ACCOUNT_PAYMENT_NOT_WEB / CLEARING_ACCOUNT_OPENING_LOCKED (bukan kode
 * Pengecualian); keputusan murni + pesan ada di `src/lib/integration/clearing-fence.ts`.
 * URUTAN KUNCI (READ COMMITTED; satu aturan bagi ketiga pagar): penanda dibaca SESUDAH kunci akun yang dipegang penulis — entri/pembayaran memegang baris `cash_accounts` FOR SHARE (`shareLockCashAccount` /
 * `requireMoneyAccount`), ubah akun memegangnya FOR UPDATE — lalu kueri penanda dijalankan (kueri baru = snapshot baru). Penetapan memegang baris yang sama FOR UPDATE sampai commit, jadi tepat satu urutan
 * yang mungkin: penulis lebih dulu → penetapan menunggu, melihat jejaknya (`findAccountTraces`), menolak 409; penetapan lebih dulu → penulis menunggu, melihat penanda yang baru commit, menolak 422.
 * Pagar hanya MEMBACA tabel penanda: tanpa kunci baru, urutan cash_accounts → coa_accounts tidak berubah, tidak ada tunggu-melingkar baru.
 */

export const clearingDesignateSchema = z.object({ cashAccountId: uuid });
export const clearingRevokeSchema = z.object({ reason: z.string().trim().min(5, "Alasan minimal 5 karakter").max(300) });

export interface ClearingAccountDto {
  cashAccountId: string;
  name: string;
  kind: "KAS" | "BANK";
  isActive: boolean;
  /** Tanggal saldo awal akun (YYYY-MM-DD). */
  openingDate: string;
  designatedAt: string;
  designatedByName: string | null;
  /** Kredensial AKTIF yang memakai akun ini sebagai akun penerima; selama tidak kosong penanda tidak dapat dicabut. */
  usedBy: { id: string; name: string }[];
}

/** Pesan baku (Indonesia) untuk akun yang bukan akun penampung — dipakai saat menyimpan kredensial (422) dan memproses pembayaran (409). */
export const NOT_CLEARING_FIELD_ERROR = "Bukan akun penampung payment gateway";
export function notClearingMessage(accountName: string, when: "save" | "process"): string {
  const base = `Akun "${accountName}" bukan akun penampung payment gateway. Pembayaran website wajib masuk ke akun penampung (mis. "Midtrans (dalam penyelesaian)"); rekening bank biasa ditolak (keputusan CEO #108).`;
  return when === "save"
    ? `${base} Pilih akun penampung yang tersedia, atau minta Administrator menetapkan akun ini lebih dulu di Pengaturan → Integrasi → Akun penampung payment gateway.`
    : `${base} Administrator perlu menetapkannya sebagai akun penampung atau memilih akun penampung di Pengaturan → Integrasi; setelah itu Finance menekan Proses ulang.`;
}

/** Apakah akun ini bertanda akun penampung? (Panggil SETELAH mengunci akun FOR SHARE bila hasilnya menentukan penulisan.) */
export async function isClearingAccount(db: Tx | typeof prisma, cashAccountId: string): Promise<boolean> {
  return !!(await db.integrationClearingAccount.findUnique({ where: { cashAccountId }, select: { cashAccountId: true } }));
}

/** Kunci eksklusif baris akun: serial dengan penyimpanan kredensial/pemrosesan pembayaran (FOR SHARE) dan dengan ubah/nonaktifkan akun. */
async function exclusiveLockAccount(tx: Tx, id: string): Promise<void> {
  const r = await tx.$queryRaw<{ id: string }[]>`SELECT id FROM cash_accounts WHERE id = ${id}::uuid FOR UPDATE`;
  if (r.length === 0) throw Errors.validation("Akun kas/bank tidak ditemukan.", { cashAccountId: "Pilih akun yang tersedia" });
}

export async function listClearingAccounts(actor: Actor): Promise<ClearingAccountDto[]> {
  assertCan(actor, "integration:manage");
  const rows = await prisma.integrationClearingAccount.findMany({
    include: { cashAccount: { select: { name: true, kind: true, isActive: true, openingDate: true } }, designatedBy: { select: { name: true } } },
    orderBy: { designatedAt: "asc" },
  });
  const users = rows.length === 0 ? [] : await prisma.apiClient.findMany({
    where: { isActive: true, receivingCashAccountId: { in: rows.map((r) => r.cashAccountId) } }, select: { id: true, name: true, receivingCashAccountId: true }, orderBy: { name: "asc" },
  });
  return rows.map((r) => ({
    cashAccountId: r.cashAccountId, name: r.cashAccount.name, kind: r.cashAccount.kind, isActive: r.cashAccount.isActive, openingDate: dateToIso(r.cashAccount.openingDate),
    designatedAt: r.designatedAt.toISOString(), designatedByName: r.designatedBy.name,
    usedBy: users.filter((u) => u.receivingCashAccountId === r.cashAccountId).map((u) => ({ id: u.id, name: u.name })),
  }));
}

export type AccountTraceKind = "PAYMENT" | "CASH_ENTRY" | "TRANSFER" | "OPENING_BALANCE" | "BANK_STATEMENT" | "DP_INVOICE" | "PAYMENT_CHECK";
export interface AccountTrace { kind: AccountTraceKind; count: number; label: string }

/**
 * Semua JEJAK yang membuat sebuah akun kas/bank bukan lagi "akun baru khusus payment gateway" (R7-E2, P7R-2). Kosong = akun masih bersih.
 * Hitungan memakai semua baris tanpa menyaring status: entri kas yang masih menunggu persetujuan/ditolak, pembayaran pembalik/refund, dan rekening koran yang diarsipkan
 * tetap jejak (akun itu pernah dipakai). Panggil di dalam transaksi SETELAH `exclusiveLockAccount` agar tidak ada penulisan jejak yang terlewat (lihat kepala berkas).
 */
export async function findAccountTraces(tx: Tx, a: { id: string; openingBalance: bigint }): Promise<AccountTrace[]> {
  const id = a.id;
  const payments = await tx.payment.count({ where: { cashAccountId: id } });
  const entries = await tx.cashEntry.count({ where: { cashAccountId: id } });
  const transfers = await tx.cashTransfer.count({ where: { OR: [{ fromAccountId: id }, { toAccountId: id }] } });
  const statements = await tx.bankStatement.count({ where: { cashAccountId: id } });
  const dpInvoices = await tx.invoice.count({ where: { dpCashAccountId: id } });
  const checks = await tx.paymentAccountCheck.count({ where: { accountId: id } });
  const out: AccountTrace[] = [];
  if (payments > 0) out.push({ kind: "PAYMENT", count: payments, label: `${payments} pembayaran invoice` });
  if (entries > 0) out.push({ kind: "CASH_ENTRY", count: entries, label: `${entries} entri kas masuk/keluar` });
  if (transfers > 0) out.push({ kind: "TRANSFER", count: transfers, label: `${transfers} transfer antar akun` });
  if (a.openingBalance !== 0n) out.push({ kind: "OPENING_BALANCE", count: 1, label: `saldo awal tidak nol (${formatRupiah(a.openingBalance, "PLAIN")})` });
  if (statements > 0) out.push({ kind: "BANK_STATEMENT", count: statements, label: `${statements} rekening koran hasil impor` });
  if (dpInvoices > 0) out.push({ kind: "DP_INVOICE", count: dpInvoices, label: `${dpInvoices} invoice dengan DP ke akun ini` });
  if (checks > 0) out.push({ kind: "PAYMENT_CHECK", count: checks, label: `${checks} pemeriksaan/alokasi pembayaran lama` });
  return out;
}

/** Pesan baku (Indonesia) untuk akun yang sudah punya jejak: menyebut JENIS dan jumlah jejaknya serta cara memperbaikinya. */
export function accountInUseMessage(accountName: string, traces: AccountTrace[]): string {
  const labels = traces.map((t) => t.label);
  const list = labels.length > 1 ? `${labels.slice(0, -1).join(", ")} dan ${labels[labels.length - 1]}` : labels[0]!;
  return `Akun "${accountName}" sudah dipakai: ada ${list}. Hanya akun BARU khusus payment gateway (saldo awal nol, belum ada transaksi maupun impor rekening koran) yang dapat menjadi akun penampung (keputusan CEO #108). `
    + `Buat akun kas/bank baru, mis. "Midtrans (dalam penyelesaian)" dengan saldo awal 0, di Pengaturan → Keuangan → Akun kas & bank, lalu tetapkan akun baru itu.`;
}

export interface CoaSharer { id: string; name: string; kind: "KAS" | "BANK"; isActive: boolean }

/**
 * Akun kas/bank LAIN (siapa pun: kas atau bank, aktif atau nonaktif, bertanda penampung atau tidak) yang memakai akun bagan yang sama dengan `a` (R7-F4, T2-4), urut nama.
 * Mengunci baris akun bagan `FOR UPDATE` lebih dulu: pembuatan akun kas lain yang SEDANG berjalan dengan akun bagan itu memegang `FOR KEY SHARE` (FK) pada baris yang sama, jadi pemeriksaan
 * menunggunya selesai lalu melihat barisnya (READ COMMITTED: kueri sesudah kunci memakai snapshot baru). Panggil di dalam transaksi SETELAH `exclusiveLockAccount`.
 * Sisi lawannya (akun penampung yang SUDAH memakai akun bagan, saat akun kas baru dibuat): `findClearingAccountsOnCoa` (R7-G1).
 */
export async function findCoaSharers(tx: Tx, a: { id: string; coaAccountId: string }): Promise<CoaSharer[]> {
  await tx.$queryRaw`SELECT id FROM coa_accounts WHERE id = ${a.coaAccountId}::uuid FOR UPDATE`;
  return tx.cashAccount.findMany({
    where: { coaAccountId: a.coaAccountId, NOT: { id: a.id } }, select: { id: true, name: true, kind: true, isActive: true }, orderBy: { name: "asc" },
  });
}

/** Pesan baku (Indonesia) untuk akun penampung yang berbagi akun bagan: menyebut akun bagannya, SEMUA akun yang berbagi, akibatnya, dan cara memperbaikinya. */
export function sharedCoaMessage(accountName: string, coa: { code: string; name: string }, sharers: CoaSharer[]): string {
  const labels = sharers.map((s) => `"${s.name}"${s.isActive ? "" : " (nonaktif)"}`);
  const list = labels.length > 1 ? `${labels.slice(0, -1).join(", ")} dan ${labels[labels.length - 1]}` : labels[0]!;
  return `Akun "${accountName}" memakai akun bagan ${coa.code} (${coa.name}) yang juga dipakai akun kas/bank lain: ${list}. Saldo akun penampung akan bercampur dengan saldo akun itu di buku besar dan neraca, `
    + `padahal akun penampung payment gateway wajib terpisah (keputusan CEO #108). `
    + `Buat akun bagan aset lancar BARU khusus Midtrans (mis. 1-1210 "Midtrans (dalam penyelesaian)", jenis Aset, tanpa centang "Dapat dipilih pada pencatatan kas manual") di Pengaturan → Keuangan → Bagan akun, `
    + `buat akun kas/bank baru yang memakai akun bagan itu (saldo awal 0), lalu tetapkan akun baru itu.`;
}

export interface CoaClearingAccount { id: string; name: string; isActive: boolean }

/**
 * ARAH BALIK (R7-G1, T3-1): akun penampung (bertanda di `integration_clearing_accounts` — SEMUA baris: aktif atau nonaktif, kas atau bank) yang memakai akun bagan `coaAccountId`, urut nama.
 * Akun kas biasa yang kebetulan memakai akun bagan yang sama TIDAK dihitung (perilaku data lama tidak berubah). Dipanggil `createCashAccount` SEBELUM menyisipkan akun kas baru.
 * Mengunci baris akun bagan `FOR KEY SHARE` lebih dulu (kunci yang SAMA dengan yang diambil FK saat INSERT akun kas, tetapi diambil SEBELUM pemeriksaan dan ditahan sampai commit).
 * Ia bertabrakan dengan `FOR UPDATE` milik `findCoaSharers` (arah maju), jadi penetapan yang SEDANG berjalan pada akun bagan itu ditunggu lalu terlihat (READ COMMITTED: kueri sesudah
 * kunci memakai snapshot baru), dan sebaliknya penetapan yang datang kemudian menunggu pembuatan akun kas ini lalu melihat akun kas barunya — tepat satu yang menang.
 * Mengapa BUKAN `FOR UPDATE`: jalur jurnal manual, entri kas, tagihan pemasok, dan templat akrual mengambil kunci penasihat BERSAMA `coa_cash_mapping` lebih dulu, baru FK mereka mengambil
 * `FOR KEY SHARE` pada baris akun bagan; INSERT akun kas mengambil kunci penasihat EKSKLUSIF yang sama. `FOR UPDATE` di sini membuat kedua jalur saling menunggu (deadlock 40P01, terbukti
 * di tes); `FOR KEY SHARE` saling kompatibel dengan FK mereka sehingga tidak ada tunggu-melingkar baru.
 * Urutan kunci terhadap penetapan: penetapan mengunci baris cash_accounts X lalu coa_accounts C; pembuatan akun kas HARUS memanggil ini SESUDAH `updateMany isDefault` (yang menyentuh baris
 * akun default sejenisnya, bisa X) — bukan sebelumnya — agar urutannya juga cash_accounts → coa_accounts. Panggil di dalam transaksi yang SAMA dengan INSERT akun kas.
 */
export async function findClearingAccountsOnCoa(tx: Tx, coaAccountId: string): Promise<CoaClearingAccount[]> {
  await tx.$queryRaw`SELECT id FROM coa_accounts WHERE id = ${coaAccountId}::uuid FOR KEY SHARE`;
  return tx.cashAccount.findMany({
    where: { coaAccountId, clearingMark: { isNot: null } }, select: { id: true, name: true, isActive: true }, orderBy: { name: "asc" },
  });
}

const labelList = (clearing: CoaClearingAccount[]): string => {
  const labels = clearing.map((c) => `"${c.name}"${c.isActive ? "" : " (nonaktif)"}`);
  return labels.length > 1 ? `${labels.slice(0, -1).join(", ")} dan ${labels[labels.length - 1]}` : labels[0]!;
};

/** Pesan baku (Indonesia) untuk akun kas/bank baru pada akun bagan milik akun penampung: menyebut akun bagannya, SEMUA akun penampung yang memakainya, akibatnya, dan cara memperbaikinya. */
export function clearingCoaMessage(coa: { code: string; name: string }, clearing: CoaClearingAccount[]): string {
  return `Akun kas/bank baru tidak dapat memakai akun bagan ${coa.code} (${coa.name}): akun bagan itu sudah dipakai akun penampung payment gateway ${labelList(clearing)}. `
    + `Saldo akun baru akan bercampur dengan saldo akun penampung di buku besar dan neraca, padahal akun penampung payment gateway wajib terpisah (keputusan CEO #108). `
    + `Buat akun bagan aset lancar BARU (jenis Aset, tanpa centang "Dapat dipilih pada pencatatan kas manual") di Pengaturan → Keuangan → Bagan akun, lalu pilih akun bagan baru itu untuk akun kas/bank ini.`;
}

/**
 * Pagar ARAH BALIK untuk `createCashAccount` (R7-G1, T3-1): tolak 422 `COA_USED_BY_CLEARING_ACCOUNT` bila akun bagan yang dipilih sudah dipakai akun penampung.
 * Galat kolom `coaAccountId` dibuat mandiri (formulir Akun kas & bank hanya menampilkan teks kolom bila ada galat kolom), `message` memuat penjelasan lengkap,
 * dan `reason`/`coa`/`clearingAccounts` memberi penelepon alasan baku yang stabil. Lihat `findClearingAccountsOnCoa` untuk syarat penguncian.
 */
export async function assertCoaFreeOfClearingAccounts(tx: Tx, coa: { id: string; code: string; name: string }): Promise<void> {
  const clearing = await findClearingAccountsOnCoa(tx, coa.id);
  if (clearing.length > 0) {
    throw new AppError(
      "VALIDATION", clearingCoaMessage(coa, clearing),
      { coaAccountId: `Dipakai akun penampung payment gateway ${labelList(clearing)}: saldo akan bercampur (keputusan CEO #108). Buat akun bagan aset lancar BARU lalu pilih akun itu.` },
      { reason: "COA_USED_BY_CLEARING_ACCOUNT", coa: { code: coa.code, name: coa.name }, clearingAccounts: clearing.map((c) => ({ id: c.id, name: c.name, isActive: c.isActive })) },
    );
  }
}

// ───────────────────────────── PAGAR PENGGUNAAN (R7-G3, keputusan CEO #145) ─────────────────────────────

/**
 * Penanda akun penampung beserta namanya (SEMUA baris: akun aktif ATAU nonaktif; pencabutan menghapus barisnya sehingga akun yang sudah dicabut kembali bebas), atau `null` bila bukan penampung.
 * Kueri biasa TANPA kunci baris — kunci diambil PEMANGGIL lebih dulu (lihat `assertClearingEntryAllowed`); karena READ COMMITTED, kueri ini HARUS berjalan sesudah kunci itu didapat.
 */
async function clearingMark(db: Tx | typeof prisma, cashAccountId: string): Promise<{ id: string; name: string } | null> {
  const row = await db.integrationClearingAccount.findUnique({ where: { cashAccountId }, select: { cashAccount: { select: { id: true, name: true } } } });
  return row?.cashAccount ?? null;
}

const fenceError = (v: ClearingFenceViolation): AppError => new AppError("VALIDATION", v.message, v.fieldErrors, { reason: v.reason, ...v.extra });

/**
 * Pagar (a): entri kas MANUAL pada akun penampung hanya 4-2100 (masuk) atau 6-1800 (keluar). Dipanggil `createEntryTx` (cash-entries.ts) — satu-satunya pembuat entri kas bertipe ENTRY, jadi
 * entri manual, entri dari baris mutasi bank, pembayaran tagihan pemasok, setoran pajak, prabayar, dan pengganti Koreksi semuanya lewat sini (keputusan #145 tidak membuat pengecualian lain).
 * Pembalikan entri (`reverseEntryTx`), transfer, dan pembayaran mesin tidak melewatinya (sengaja: memperbaiki yang sudah sah / tidak dibatasi).
 * URUTAN KUNCI: panggil SESUDAH `shareLockCashAccount` (FOR SHARE pada baris akun) dalam transaksi yang sama. Penetapan (`designateClearingAccount`) memegang baris itu FOR UPDATE dan menahannya
 * sampai commit, jadi (1) penulis yang SEDANG berjalan menahan penetapan lalu terlihat sebagai jejak (409 CLEARING_ACCOUNT_HAS_ACTIVITY), dan (2) penulis yang menunggu penetapan melihat penanda baru
 * (READ COMMITTED: kueri sesudah kunci memakai snapshot baru) lalu menolak. Pagar ini hanya MEMBACA tabel penanda — tidak ada kunci baru, jadi urutan cash_accounts → coa_accounts tidak berubah.
 */
export async function assertClearingEntryAllowed(tx: Tx, a: { cashAccountId: string; direction: "IN" | "OUT"; counter: { code: string; name: string } }): Promise<void> {
  const mark = await clearingMark(tx, a.cashAccountId);
  if (!mark) return;
  const v = clearingEntryViolation({ account: mark, direction: a.direction, counter: a.counter });
  if (v) throw fenceError(v);
}

/**
 * Bentuk masukan pagar (b) dan refund (#155): invoice yang dibayar (id + nomor + asalnya). `originCashAccountId` hanya dibaca jalur "REFUND" (akun tempat pembayaran asal diterima; nama akun itu dicari
 * HANYA bila refund ditolak, untuk pesan jalan keluar).
 */
export interface ClearingPaymentInput { cashAccountId: string; invoice: { id: string; number: string | null; externalSource: string | null }; channel: ClearingPaymentChannel; originCashAccountId?: string | null }

/**
 * Pelanggaran aturan (b) bila akun `cashAccountId` adalah akun penampung dan invoicenya bukan asal website; `null` bila boleh. Dipakai `assertClearingPaymentAllowed` (menolak 422) dan pratinjau
 * pengaitan akun (`buildAllocationPreview` di payment-checks.ts: penahan "CLEARING_ACCOUNT_PAYMENT_NOT_WEB", yang pada transaksi simpan ikut dibaca ulang SESUDAH kunci akun).
 */
export async function clearingPaymentHold(db: Tx | typeof prisma, a: ClearingPaymentInput): Promise<ClearingFenceViolation | null> {
  const mark = await clearingMark(db, a.cashAccountId);
  if (!mark) return null;
  let origin: ClearingAccountRef | null = null;
  if (a.channel === "REFUND" && a.originCashAccountId && a.originCashAccountId !== a.cashAccountId && !isClearingPaymentAllowed(a.invoice)) {
    origin = await db.cashAccount.findUnique({ where: { id: a.originCashAccountId }, select: { id: true, name: true } });
  }
  return clearingPaymentViolation({ account: mark, invoice: a.invoice, channel: a.channel, origin });
}

/**
 * Pagar (b): pembayaran invoice MANUAL (`recordPayment`, DP saat diajukan/diterbitkan `assertDpDetails`) pada akun penampung hanya untuk invoice asal website (`externalSource` terisi).
 * Sengaja BUKAN di `requireMoneyAccount`: fungsi itu dipakai juga jalur mesin integrasi (`recordWebPayment`), yang tidak dipagari; refund (R7-H1, #155) memanggil pagar ini sendiri (jalur "REFUND").
 * URUTAN KUNCI sama seperti `assertClearingEntryAllowed`: panggil SESUDAH `requireMoneyAccount` (yang mengunci akun FOR SHARE) dalam transaksi yang sama.
 */
export async function assertClearingPaymentAllowed(tx: Tx, a: ClearingPaymentInput): Promise<void> {
  const v = await clearingPaymentHold(tx, a);
  if (v) throw fenceError(v);
}

/**
 * Pagar (c): saldo awal dan tanggal saldo awal akun penampung tidak dapat diubah. `next` memuat nilai yang DIKIRIM (tidak ada = tidak diubah); nilai yang sama dengan yang tersimpan bukan perubahan.
 * Dipanggil `updateCashAccount` SESUDAH ia mengunci baris akun FOR UPDATE (bertabrakan dengan FOR UPDATE penetapan, jadi tepat satu menang) — satu-satunya penulis saldo awal selain pembuatan akun.
 */
export async function assertClearingOpeningUnchanged(
  tx: Tx, a: { cashAccountId: string; current: { openingBalance: bigint; openingDate: string }; next: { openingBalance?: bigint; openingDate?: string } },
): Promise<void> {
  const mark = await clearingMark(tx, a.cashAccountId);
  if (!mark) return;
  const v = clearingOpeningViolation({ account: mark, current: a.current, next: a.next });
  if (v) throw fenceError(v);
}

/**
 * Tetapkan akun kas/bank AKTIF sebagai akun penampung payment gateway ("Tetapkan sebagai akun penampung gateway"). Hanya Administrator; diaudit.
 * Hanya AKUN BARU yang masih bersih (tanpa jejak, lihat `findAccountTraces`) yang dapat ditandai; akun berjejak ditolak 409 CLEARING_ACCOUNT_HAS_ACTIVITY.
 * Akun bagannya juga harus KHUSUS (R7-F4): akun kas lain yang memakai akun bagan yang sama menolak penandaan 409 CLEARING_ACCOUNT_SHARES_COA (`findCoaSharers`).
 */
export async function designateClearingAccount(actor: Actor, raw: unknown): Promise<ClearingAccountDto> {
  assertCan(actor, "integration:manage");
  const { cashAccountId } = parseInput(clearingDesignateSchema, raw);
  await transaction(async (tx) => {
    await exclusiveLockAccount(tx, cashAccountId);
    const a = await tx.cashAccount.findUniqueOrThrow({ where: { id: cashAccountId }, select: { name: true, kind: true, isActive: true, openingBalance: true, coaAccountId: true, coaAccount: { select: { code: true, name: true } } } });
    if (!a.isActive) throw Errors.validation("Akun kas/bank tidak aktif.", { cashAccountId: "Pilih akun aktif" });
    if (await isClearingAccount(tx, cashAccountId)) throw Errors.conflict(`Akun "${a.name}" sudah ditetapkan sebagai akun penampung payment gateway.`);
    const traces = await findAccountTraces(tx, { id: cashAccountId, openingBalance: a.openingBalance });
    if (traces.length > 0) {
      throw Errors.conflict(accountInUseMessage(a.name, traces), { reason: "CLEARING_ACCOUNT_HAS_ACTIVITY", traces: traces.map((t) => ({ kind: t.kind, count: t.count })) });
    }
    const sharers = await findCoaSharers(tx, { id: cashAccountId, coaAccountId: a.coaAccountId });
    if (sharers.length > 0) {
      throw Errors.conflict(sharedCoaMessage(a.name, a.coaAccount, sharers), {
        reason: "CLEARING_ACCOUNT_SHARES_COA", coa: { code: a.coaAccount.code, name: a.coaAccount.name }, sharedWith: sharers.map((x) => ({ id: x.id, name: x.name, kind: x.kind, isActive: x.isActive })),
      });
    }
    await tx.integrationClearingAccount.create({ data: { cashAccountId, designatedById: actor.userId } });
    await writeAudit(tx, actor, {
      action: "integration.clearing-account.designate", entityType: "CashAccount", entityId: cashAccountId,
      summary: `Akun "${a.name}" ditetapkan sebagai akun penampung payment gateway`, after: { cashAccountId, name: a.name, kind: a.kind, clearingAccount: true },
    });
  });
  return (await listClearingAccounts(actor)).find((c) => c.cashAccountId === cashAccountId)!;
}

/**
 * Cabut penanda akun penampung. Ditolak selama kredensial AKTIF masih memakai akun itu sebagai akun penerima (ganti akun penerimanya atau cabut kredensialnya
 * lebih dulu). Alasan wajib (≥ 5 karakter) dan diaudit — mencabut penanda melonggarkan pagar #108.
 */
export async function revokeClearingAccount(actor: Actor, cashAccountId: string, raw: unknown): Promise<void> {
  assertCan(actor, "integration:manage");
  const id = uuid.parse(cashAccountId);
  const { reason } = parseInput(clearingRevokeSchema, raw);
  await transaction(async (tx) => {
    await exclusiveLockAccount(tx, id);
    const row = await tx.integrationClearingAccount.findUnique({ where: { cashAccountId: id }, include: { cashAccount: { select: { name: true } } } });
    if (!row) throw Errors.notFound("Penanda akun penampung");
    const used = await tx.apiClient.findMany({ where: { isActive: true, receivingCashAccountId: id }, select: { name: true }, orderBy: { name: "asc" } });
    if (used.length > 0) {
      throw Errors.conflict(
        `Akun "${row.cashAccount.name}" masih dipakai kredensial aktif sebagai akun penerima (${used.map((u) => u.name).join(", ")}). Ganti akun penerima kredensial itu atau cabut kredensialnya lebih dulu.`,
        { reason: "CLEARING_ACCOUNT_IN_USE", credentials: used.map((u) => u.name) },
      );
    }
    await tx.integrationClearingAccount.delete({ where: { cashAccountId: id } });
    await writeAudit(tx, actor, {
      action: "integration.clearing-account.revoke", entityType: "CashAccount", entityId: id,
      summary: `Penanda akun penampung payment gateway dicabut dari akun "${row.cashAccount.name}"`, before: { cashAccountId: id, name: row.cashAccount.name, clearingAccount: true }, reason,
    });
  });
}
