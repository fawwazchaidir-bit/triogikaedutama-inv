import { parseCsv, parseDate, type DateFormat } from "@/lib/accounting/bank-csv";

/**
 * ═══════════ PARSER CSV LAPORAN SETTLEMENT MIDTRANS (R7-C2; keputusan CEO #113) — fungsi MURNI, tanpa DB ═══════════
 *
 * ⚠ FORMAT YANG DIASUMSIKAN, BUKAN FORMAT NYATA YANG SUDAH DIUJI. Saat ini tidak ada contoh berkas nyata dari dashboard Midtrans dan tidak ada akses ke
 * dokumentasinya, jadi parser ini TOLERAN: kolom dikenali dari DAFTAR ALIAS nama judul (bukan posisi), pemisah , ; atau TAB dideteksi otomatis, angka format
 * Indonesia maupun Inggris diterima, dan baris yang rusak dilaporkan per baris tanpa menggagalkan seluruh impor. Daftar alias di bawah adalah TEBAKAN yang
 * masuk akal — wajib diuji dengan berkas settlement NYATA sebelum go-live (syarat UAT; lihat docs/INTEGRASI-WEB-UTAMA.md §14c).
 *
 * Yang diwajibkan agar berkas dapat diproses: kolom ORDER ID dan kolom NOMINAL BRUTO (gross_amount). Selebihnya opsional: ID transaksi, status, jenis pembayaran,
 * status fraud, tanggal settlement. FMS membandingkan nominal BRUTO (yang di-charge Midtrans = nominal program + biaya layanan, `payment.grossAmount` pada kontrak) —
 * kolom nominal BERSIH setelah potongan (net/settlement amount/fee) sengaja TIDAK dipakai sebagai nominal: selisih pencairan dibereskan Finance (#109), bukan di sini.
 *
 * Keamanan teks: setiap nilai teks dari berkas dibersihkan (karakter kontrol & separuh pasangan surrogate dibuang) dan salinan yang DISIMPAN/DITAMPILKAN diawali
 * tanda petik bila dimulai `= + - @` (tab/CR), supaya tidak pernah menjadi rumus bila suatu saat diekspor ke spreadsheet. Angka tidak pernah disimpan sebagai teks.
 */

export const SETTLEMENT_MAX_CHARS = 1_000_000;
export const SETTLEMENT_MAX_ROWS = 5000;
/** Baris judul dicari di sekian baris pertama (berkas ekspor kadang memuat baris judul laporan/periode sebelum tabelnya). */
export const SETTLEMENT_HEADER_SCAN_LINES = 12;
export const MAX_ID_CHARS = 100;
export const MAX_LABEL_CHARS = 60;
const MAX_ISSUES = 200;
const MAX_RUPIAH = 999_999_999_999_999;

export type SettlementColumnRole = "orderId" | "transactionId" | "grossAmount" | "status" | "paymentType" | "fraudStatus" | "date";
export const REQUIRED_ROLES: readonly SettlementColumnRole[] = ["orderId", "grossAmount"];

/**
 * PERAN KOLOM TANGGAL (R7-F1, temuan T2-1). Kolom tanggal yang terpetakan (`date`) dapat berarti hal yang BERBEDA di berkas yang berbeda: waktu SETTLEMENT (kapan dana diselesaikan) atau waktu TRANSAKSI
 * (kapan pembeli membayar — refund memakai tanggal transaksi aslinya). Dua tanggal itu tidak boleh dibandingkan satu sama lain pada aturan lengket (settlement-match.ts), jadi setiap baris membawa
 * perannya. Peran diturunkan dari JUDUL kolom yang terpetakan (`classifyDateHeader`) — judul itu sudah tersimpan per batch (`mapping.date`), sehingga riwayat membaca peran yang sama tanpa kolom baru:
 *   SETTLEMENT  = judul settlement (settlement_time/date/at, waktu/tanggal settlement, tanggal penyelesaian);
 *   TRANSACTION = judul transaksi (transaction_time/date, tanggal/waktu transaksi);
 *   UNKNOWN     = judul generik (tanggal, date, time, paid_at), tak dikenal, atau tidak ada kolom tanggal / batch lama yang `mapping`-nya tidak memuat judul tanggal. GAGAL-AMAN: peran tak dikenal tidak pernah
 *                 menggantikan baris lengket dan baris lengket berperan tak dikenal tidak pernah digantikan (juga oleh sesama peran tak dikenal — tidak ada bukti keduanya berarti hal yang sama).
 */
export type SettlementDateRole = "SETTLEMENT" | "TRANSACTION" | "UNKNOWN";
const SETTLEMENT_DATE_ALIASES = ["settlementtime", "settlementdate", "settlementat", "waktusettlement", "tanggalsettlement", "tanggalpenyelesaian"] as const;
const TRANSACTION_DATE_ALIASES = ["transactiontime", "transactiondate", "tanggaltransaksi", "waktutransaksi"] as const;
/** Judul generik: tidak menyatakan tanggal apa yang dimaksud → peran UNKNOWN (tetap dibaca sebagai tanggal baris, tetapi tidak dapat membuktikan apa pun terhadap baris lengket). */
const GENERIC_DATE_ALIASES = ["paidat", "tanggal", "date", "time"] as const;

/**
 * Alias judul kolom per peran, dalam bentuk TERNORMALISASI (huruf kecil, hanya a-z0-9): "Order ID", "order_id", "ORDER-ID" semuanya menjadi "orderid".
 * Urutan = prioritas bila beberapa kolom cocok (alias lebih awal menang; seri → kolom paling kiri). Pencocokan SAMA PERSIS (bukan "mengandung") agar
 * "Net Amount"/"Fee Amount" tidak keliru dibaca sebagai nominal bruto.
 */
export const HEADER_ALIASES: Record<SettlementColumnRole, readonly string[]> = {
  orderId: ["orderid", "midtransorderid", "merchantorderid", "ordernumber", "idorder", "nomororder", "noorder"],
  transactionId: ["transactionid", "midtranstransactionid", "transid", "trxid", "idtransaksi", "nomortransaksi", "notransaksi", "transactionnumber"],
  grossAmount: ["grossamount", "gross", "jumlahkotor", "totalamount", "transactionamount", "amount", "jumlah", "nominal", "total", "nilaitransaksi", "jumlahtransaksi"],
  status: ["transactionstatus", "status", "statustransaksi", "settlementstatus", "paymentstatus"],
  paymentType: ["paymenttype", "paymentmethod", "paymentchannel", "metodepembayaran", "tipepembayaran", "channel"],
  fraudStatus: ["fraudstatus", "statusfraud"],
  date: [...SETTLEMENT_DATE_ALIASES, ...TRANSACTION_DATE_ALIASES, ...GENERIC_DATE_ALIASES],
};
export const ROLE_LABELS: Record<SettlementColumnRole, string> = {
  orderId: "Order ID", transactionId: "ID transaksi", grossAmount: "Nominal bruto (gross_amount)", status: "Status", paymentType: "Jenis pembayaran", fraudStatus: "Status fraud", date: "Tanggal baris (settlement atau transaksi)",
};

/** Bentuk ternormalisasi judul kolom (huruf kecil, hanya a-z0-9). */
export const normalizeHeader = (s: string): string => s.toLowerCase().replace(/[^a-z0-9]/g, "");

/**
 * Peran kolom tanggal dari JUDUL kolom (R7-F1). Satu-satunya tempat peran ditentukan: parser (baris berkas baru) dan pembaca riwayat (`mapping.date` batch tersimpan) memakai fungsi ini,
 * sehingga baris baru dan baris lama selalu diberi peran dengan aturan yang sama. Judul kosong/tidak ada/asing → UNKNOWN.
 */
export function classifyDateHeader(header: string | null | undefined): SettlementDateRole {
  if (typeof header !== "string") return "UNKNOWN";
  const k = normalizeHeader(header);
  if ((SETTLEMENT_DATE_ALIASES as readonly string[]).includes(k)) return "SETTLEMENT";
  if ((TRANSACTION_DATE_ALIASES as readonly string[]).includes(k)) return "TRANSACTION";
  return "UNKNOWN";
}

// ───────────────────────────── Pembersihan teks ─────────────────────────────

const LONE_SURROGATE_ALL = /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/g;
const CONTROL = /[\u0000-\u001F\u007F-\u009F\u2028\u2029]/g;

/** Buang karakter kontrol (jadi spasi), ganti separuh pasangan surrogate dengan U+FFFD, lipat spasi, pangkas. Tidak menambahkan apa pun pada nilai. */
export function cleanText(raw: string): string {
  return raw.replace(CONTROL, " ").replace(LONE_SURROGATE_ALL, "\uFFFD").replace(/\s+/g, " ").trim();
}

/** Nilai yang dibuka spreadsheet sebagai RUMUS bila dimulai dengan salah satu karakter ini (tab/CR ikut karena sebagian spreadsheet memangkasnya lebih dulu). */
const FORMULA_START = /^[=+\-@\t\r]/;
/** Salinan aman-spreadsheet: diawali tanda petik bila dimulai karakter rumus. Dipakai untuk setiap teks dari berkas yang DISIMPAN/DITAMPILKAN/DIEKSPOR. */
export const neutralizeFormula = (v: string): string => (FORMULA_START.test(v) ? `'${v}` : v);
/**
 * Kebalikan `neutralizeFormula` untuk teks yang DIBACA KEMBALI dari `integration_settlement_rows` (R7-E1: baris tersimpan dinilai ulang bersama baris berkas baru, jadi
 * id transaksi dan sejenisnya harus kembali ke bentuk aslinya agar dibandingkan apa adanya): tanda petik di depan dibuang hanya bila yang mengikutinya karakter rumus.
 */
export const restoreFormula = (v: string): string => (v.startsWith("'") && FORMULA_START.test(v.slice(1)) ? v.slice(1) : v);
/** Teks dari berkas untuk dikutip di pesan/tampilan: bersih, dipotong, dan aman-rumus. */
export function echo(raw: string, max = 40): string {
  const t = cleanText(raw);
  return neutralizeFormula(t.length > max ? `${clipText(t, max)}…` : t);
}

/**
 * Potong ke paling banyak `n` unit UTF-16 TANPA membelah pasangan surrogate (emoji): separuh pasangan bukan teks UTF-8 yang sah dan ditolak driver saat menulis ke
 * database (kolom teks maupun JSONB) — impor satu berkas yang teksnya kebetulan terpotong di tengah emoji akan gagal 500 (tinjauan adversarial tahap R). Dipakai untuk setiap
 * teks dari berkas yang dipotong sebelum disimpan atau dikutip.
 */
export function clipText(s: string, n: number): string {
  if (s.length <= n) return s;
  const last = s.charCodeAt(n - 1);
  return s.slice(0, last >= 0xd800 && last <= 0xdbff ? n - 1 : n);
}

// ───────────────────────────── Nominal ─────────────────────────────

export type MoneyParse = { value: number } | { error: string };

/**
 * Nominal Rupiah BULAT dari teks bebas. Menerima "1004440", "1.004.440", "1,004,440", "1004440.00", "1.004.440,00", "Rp 1.004.440", "IDR 1,004,440.00",
 * "(1.000)" dan "-1000" (negatif), tanpa pemisah ribuan maupun dengan. Aturan satu pemisah: bila hanya ada satu jenis pemisah dan tepat tiga digit sesudahnya
 * (mis. "1.000" / "1,000") dianggap pemisah RIBUAN — Rupiah tidak pernah berpecahan tiga angka desimal; selain itu dianggap desimal ("1000.50" → sen → galat,
 * "1000.00" → 1000). Dua jenis pemisah: yang terakhir = desimal. Sen non-nol, notasi ilmiah (berkas yang pernah dibuka/disimpan ulang di spreadsheet), dan
 * format tak dikenal ditolak dengan alasan, bukan ditebak.
 */
export function parseRupiah(raw: string): MoneyParse {
  let s = cleanText(raw);
  if (s === "") return { error: "Nominal kosong" };
  let negative = false;
  if (/^\(.*\)$/.test(s)) { negative = true; s = s.slice(1, -1).trim(); }
  s = s.replace(/^(rp|idr)\.?\s*/i, "").replace(/\s*idr$/i, "").replace(/[\s\u00a0]/g, "");
  if (s.startsWith("-")) { negative = !negative; s = s.slice(1); } else if (s.startsWith("+")) s = s.slice(1);
  if (s.endsWith("-")) { negative = !negative; s = s.slice(0, -1); }
  if (/e[+-]?\d/i.test(s)) return { error: `Nominal dalam notasi ilmiah ("${echo(raw)}"): berkas tampaknya sudah dibuka dan disimpan ulang di spreadsheet — unduh ulang dari dashboard Midtrans` };
  if (!/^[0-9.,]+$/.test(s) || !/\d/.test(s)) return { error: `Format nominal tidak dikenali: "${echo(raw)}"` };
  const dots = s.split(".").length - 1, commas = s.split(",").length - 1;
  let intStr: string, fracStr = "";
  const bad = (): MoneyParse => ({ error: `Format nominal tidak dikenali: "${echo(raw)}"` });
  const groupsOk = (v: string, sep: string) => new RegExp(`^\\d{1,3}(\\${sep}\\d{3})+$`).test(v);
  if (dots > 0 && commas > 0) {
    const dec = s.lastIndexOf(".") > s.lastIndexOf(",") ? "." : ",";
    const th = dec === "." ? "," : ".";
    const at = s.lastIndexOf(dec);
    const left = s.slice(0, at), right = s.slice(at + 1);
    if (right.includes(th) || !groupsOk(left, th) || right === "") return bad();
    intStr = left.split(th).join(""); fracStr = right;
  } else if (dots > 0 || commas > 0) {
    const sep = dots > 0 ? "." : ",";
    const n = dots > 0 ? dots : commas;
    if (n > 1) {
      if (!groupsOk(s, sep)) return bad();
      intStr = s.split(sep).join("");
    } else {
      const at = s.indexOf(sep);
      const left = s.slice(0, at), right = s.slice(at + 1);
      if (left === "" && right === "") return bad();
      if (right.length === 3 && left.length >= 1 && left.length <= 3 && left !== "0") intStr = left + right; // ribuan: "1.000" / "1,000"
      else { intStr = left === "" ? "0" : left; fracStr = right; }
    }
  } else intStr = s;
  if (!/^\d+$/.test(intStr) || (fracStr !== "" && !/^\d+$/.test(fracStr))) return bad();
  if (/[1-9]/.test(fracStr)) return { error: `Nominal berpecahan sen tidak didukung: "${echo(raw)}"` };
  const value = Number(intStr);
  if (!Number.isSafeInteger(value) || value > MAX_RUPIAH) return { error: `Nominal terlalu besar: "${echo(raw)}"` };
  return { value: negative && value !== 0 ? -value : value };
}

// ───────────────────────────── Status transaksi ─────────────────────────────

/**
 * Makna status pada baris laporan:
 *  SETTLED     = selesai/terselesaikan (settlement, capture, ...) → dapat membuktikan pembayaran;
 *  REFUND      = uang dikembalikan/ditarik (refund, chargeback) → SELISIH;
 *  NOT_SETTLED = belum/tidak pernah selesai (pending, expire, cancel, deny, failure, ...) → SELISIH;
 *  UNKNOWN     = teks status yang tidak dikenali → SELISIH (gagal-aman: tidak pernah dianggap bukti);
 *  MISSING     = tidak ada kolom status ATAU selnya kosong. Pembeda ada di baris (`SettlementCsvRow.statusColumn`), bukan di sini: pada berkas TANPA kolom status baris tetap dapat
 *                membuktikan (laporan settlement hanya memuat yang diselesaikan; berkasnya diberi PERINGATAN), tetapi pada berkas yang PUNYA kolom status, sel yang kosong (atau hanya spasi)
 *                BUKAN bukti → SELISIH `STATUS_TIDAK_DIKENAL` (R7-E5, temuan P7R-3; lihat `judgeRow`).
 */
export type SettlementStatusKind = "SETTLED" | "REFUND" | "NOT_SETTLED" | "UNKNOWN" | "MISSING";
const SETTLED_STATUS = new Set(["settlement", "settled", "capture", "captured", "success", "sukses", "berhasil", "paid", "lunas", "selesai"]);
const REFUND_STATUS = new Set(["refund", "refunded", "partialrefund", "partialrefunded", "chargeback", "chargedback", "partialchargeback", "pengembalian", "pengembaliandana"]);
const NOT_SETTLED_STATUS = new Set(["pending", "authorize", "authorized", "authorise", "authorised", "cancel", "canceled", "cancelled", "expire", "expired", "deny", "denied", "failure", "failed", "void", "voided", "batal", "dibatalkan", "gagal", "kedaluwarsa", "ditolak", "menunggu"]);

export function classifyStatus(text: string | null): SettlementStatusKind {
  if (text === null || cleanText(text) === "") return "MISSING";
  const k = normalizeHeader(text);
  if (SETTLED_STATUS.has(k)) return "SETTLED";
  if (REFUND_STATUS.has(k)) return "REFUND";
  if (NOT_SETTLED_STATUS.has(k)) return "NOT_SETTLED";
  return "UNKNOWN";
}
/** `fraud_status` = accept (huruf besar/kecil tidak dibedakan). */
export const isFraudAccept = (text: string | null): boolean => text !== null && normalizeHeader(text) === "accept";

// ───────────────────────────── Berkas ─────────────────────────────

export interface SettlementCsvRow {
  /** Nomor record pada berkas (baris judul = baris pertama yang berisi judul; baris preamble dihitung) — penunjuk untuk pesan galat. */
  rowNo: number;
  /** Kunci pencarian (bersih, BELUM diberi tanda petik). */
  orderId: string;
  transactionId: string | null;
  /** Rupiah bulat, bertanda. */
  grossAmount: number;
  statusText: string | null;
  paymentType: string | null;
  fraudStatusText: string | null;
  /**
   * YYYY-MM-DD = TANGGAL KALENDER WIB (Asia/Jakarta, UTC+7), null bila kosong atau tidak terbaca (peringatan). Ini penentu "lebih baru" pada aturan LENGKET (R7-E1): kolom tanggal yang terpetakan
   * (peran `date`: alias settlement didahulukan, lalu transaksi, lalu generik; lihat `HEADER_ALIASES`). Teks berzona (akhiran Z/UTC/GMT atau offset ±HH:MM) DINORMALKAN ke WIB sebelum tanggalnya
   * diambil (R7-F1): 2027-01-10T17:30:00Z = 11 Jan 00:30 WIB → "2027-01-11". Teks TANPA zona dianggap WIB (asumsi kontrak §8.11 butir 3a).
   */
  settlementDate: string | null;
  /** Peran kolom tanggal berkas asal baris ini (R7-F1): hanya baris berperan SAMA (dan dikenal) yang boleh membandingkan tanggalnya pada aturan lengket. Lihat `SettlementDateRole`. */
  dateRole: SettlementDateRole;
  /**
   * Berkas asal baris ini MEMILIKI kolom status (terdeteksi di judul). Pembeda "sel status kosong" (berkas punya kolom → bukan bukti, R7-E5) dari "berkas tanpa kolom status"
   * (baris diperlakukan seperti sebelumnya). Untuk baris tersimpan, dibaca dari `mapping` berkas impornya.
   */
  statusColumn: boolean;
}
export interface SettlementCsvIssue { row: number; severity: "ERROR" | "WARNING"; message: string }
export interface ColumnMapping { column: number; header: string }

export interface SettlementCsvOk {
  ok: true;
  delimiter: string;
  /** Nomor record baris judul. */
  headerRowNo: number;
  headers: string[];
  mapping: Partial<Record<SettlementColumnRole, ColumnMapping>>;
  dateFormat: DateFormat;
  rows: SettlementCsvRow[];
  /** Galat (baris ditolak) dan peringatan (baris tetap diproses), dipangkas ke 200; `errorCount` = jumlah baris yang ditolak. */
  issues: SettlementCsvIssue[];
  errorCount: number;
  warningCount: number;
}
export interface SettlementCsvFail { ok: false; reason: "EMPTY" | "TOO_BIG" | "TOO_MANY_ROWS" | "NO_HEADER"; message: string; headers?: string[] }
export type SettlementCsvResult = SettlementCsvOk | SettlementCsvFail;

/** Pemetaan peran → kolom untuk satu baris judul (alias lebih awal menang; satu kolom hanya satu peran; seri → kolom paling kiri). */
export function mapHeaders(headers: string[]): Partial<Record<SettlementColumnRole, ColumnMapping>> {
  const norm = headers.map(normalizeHeader);
  const taken = new Set<number>();
  const out: Partial<Record<SettlementColumnRole, ColumnMapping>> = {};
  // Peran wajib & paling spesifik lebih dulu agar kolom ber-judul ganda ("Amount") tidak diambil peran lain.
  for (const role of ["orderId", "transactionId", "fraudStatus", "grossAmount", "status", "paymentType", "date"] as SettlementColumnRole[]) {
    for (const alias of HEADER_ALIASES[role]) {
      const i = norm.findIndex((h, idx) => h === alias && !taken.has(idx));
      if (i >= 0) { out[role] = { column: i, header: cleanText(headers[i] ?? "") }; taken.add(i); break; }
    }
  }
  return out;
}
const hasRequired = (m: Partial<Record<SettlementColumnRole, ColumnMapping>>) => REQUIRED_ROLES.every((r) => m[r]);

/**
 * Buang tanda kutip di kedua ujung (deret kutip di awal dan di akhir). Ditulis sebagai perulangan linear: bentuk regex `/^"+|"+$/g` kuadratik pada sel berisi jutaan
 * tanda kutip di tengah (`x""""…""y`) — satu berkas 1 juta karakter dapat menahan server berpuluh menit (tinjauan adversarial tahap R).
 */
function trimQuotes(s: string): string {
  let a = 0, b = s.length;
  while (a < b && s.charCodeAt(a) === 34) a++;
  while (b > a && s.charCodeAt(b - 1) === 34) b--;
  return s.slice(a, b);
}
/** Pecah satu baris mentah secara kasar (tanpa menangani kutip bersarang) hanya untuk MENCARI baris judul. */
const roughCells = (line: string, delim: string) => line.split(delim).map((c) => trimQuotes(c.trim()));

/** Format tanggal: DMY bila ada tanggal berpola a/b/tahun dengan a > 12, MDY bila b > 12; selain itu DMY (kebiasaan Indonesia). Tanggal ISO tidak terpengaruh. */
export function detectDateFormat(samples: string[]): DateFormat {
  let dmy = false, mdy = false;
  for (const s of samples) {
    const m = /^(\d{1,2})[/.-](\d{1,2})[/.-]\d{2,4}/.exec(s.trim());
    if (!m) continue;
    if (Number(m[1]) > 12) dmy = true;
    if (Number(m[2]) > 12) mdy = true;
  }
  return mdy && !dmy ? "MDY" : "DMY";
}

const WIB_OFFSET_MINUTES = 7 * 60;
/** Jam pada teks tanggal diikuti akhiran zona: Z/UTC/GMT, WIB, atau offset ±HH, ±HHMM, ±HH:MM. Zona dikenali HANYA bila didahului jam (akhiran "-2027" pada "3-Feb-2027" bukan zona). */
const ZONED_TIME = /(\d{1,2}):(\d{2})(?::\d{2}(?:\.\d+)?)?\s*(Z|UTC|GMT|WIB|[+-]\d{2}(?::?\d{2})?)$/i;

/** Offset zona dalam menit dari UTC; null bila offset di luar jangkauan (jam > 14 atau menit > 59). */
function zoneOffsetMinutes(zone: string): number | null {
  const z = zone.toUpperCase();
  if (z === "Z" || z === "UTC" || z === "GMT") return 0;
  if (z === "WIB") return WIB_OFFSET_MINUTES;
  const m = /^([+-])(\d{2}):?(\d{2})?$/.exec(z);
  if (!m) return null;
  const hours = Number(m[2]), minutes = Number(m[3] ?? "0");
  if (hours > 14 || minutes > 59) return null;
  return (m[1] === "-" ? -1 : 1) * (hours * 60 + minutes);
}

/**
 * Tanggal dari teks bebas ("2027-01-10 14:03:22", "2027-01-10T14:03:22+07:00", "10/01/2027", "10-Jan-2027") → tanggal kalender WIB (YYYY-MM-DD), atau null.
 *
 * ZONA WAKTU (R7-F1, T2-1): teks berzona dinormalkan ke WIB lebih dulu — titik waktunya digeser dari zona asalnya ke UTC+7 lalu tanggal kalender WIB-nya diambil, jadi "2027-01-10T17:30:00Z"
 * (= 11 Jan 00:30 WIB) → "2027-01-11" dan "2027-01-10T23:30:00-05:00" (= 11 Jan 11:30 WIB) → "2027-01-11". Teks TANPA zona dianggap sudah WIB (tanggalnya dipakai apa adanya) — itu ASUMSI yang
 * dicatat di kontrak §8.11 butir 3a dan wajib diperiksa saat UAT berkas Midtrans nyata (§14c). Jam di luar jangkauan (mis. 25:00) atau offset di luar jangkauan pada teks berzona = tanggal tak terbaca
 * (null; baris diproses tanpa tanggal — gagal-aman). Pada teks tanpa zona jam tidak dibaca (perilaku lama).
 */
export function parseReportDate(raw: string, fmt: DateFormat): string | null {
  const s = cleanText(raw).replace(/^(\d{4}-\d{2}-\d{2})T(?=\d)/, "$1 ");
  if (s === "") return null;
  // Tanggal kalender pada zona ASAL teks (parseDate membuang jam dan segala yang mengikutinya).
  const day = parseDate(s, fmt);
  if (day === null) return null;
  const z = ZONED_TIME.exec(s);
  if (!z) return day; // tanpa zona → dianggap WIB
  const offset = zoneOffsetMinutes(z[3]!);
  const hour = Number(z[1]), minute = Number(z[2]);
  if (offset === null || hour > 23 || minute > 59) return null;
  // Menit sejak tengah malam di zona asal, digeser ke WIB; pembagi 1440 memberi selisih hari (−1, 0, atau +1).
  const wibMinutes = hour * 60 + minute - offset + WIB_OFFSET_MINUTES;
  const shiftDays = Math.floor(wibMinutes / 1440);
  if (shiftDays === 0) return day;
  const shifted = new Date(Date.parse(`${day}T00:00:00Z`) + shiftDays * 86_400_000);
  return shifted.toISOString().slice(0, 10);
}

/**
 * Parse berkas CSV settlement. Tidak melempar: berkas tak sah dikembalikan sebagai `{ ok: false }` beserta alasan; baris yang rusak dilaporkan di `issues`
 * tanpa menghentikan yang lain. Hanya header yang tak dikenali (tanpa kolom order id + nominal bruto), berkas kosong, dan berkas terlalu besar menggagalkan seluruhnya.
 */
export function parseSettlementCsv(textRaw: string): SettlementCsvResult {
  if (textRaw.length > SETTLEMENT_MAX_CHARS) return { ok: false, reason: "TOO_BIG", message: `Berkas terlalu besar (maksimal ${SETTLEMENT_MAX_CHARS / 1000} ribu karakter). Unduh laporan per periode yang lebih pendek.` };
  const text = textRaw.replace(/^\uFEFF/, "");
  if (text.trim() === "") return { ok: false, reason: "EMPTY", message: "Berkas kosong." };

  // 1) Cari baris judul di baris-baris awal (mengabaikan baris judul laporan/periode di atas tabel).
  const lines = text.split(/\r?\n|\r/);
  let headerLine = -1;
  for (let i = 0, seen = 0; i < lines.length && seen < SETTLEMENT_HEADER_SCAN_LINES; i++) {
    if (lines[i]!.trim() === "") continue;
    seen++;
    for (const d of [",", ";", "\t"]) {
      if (hasRequired(mapHeaders(roughCells(lines[i]!, d)))) { headerLine = i; break; }
    }
    if (headerLine >= 0) break;
  }
  if (headerLine < 0) {
    const first = parseCsv(text).rows[0] ?? [];
    return {
      ok: false, reason: "NO_HEADER", headers: first.slice(0, 20).map((h) => echo(h)),
      message: `Judul kolom tidak dikenali: berkas harus memiliki kolom Order ID dan Nominal bruto (gross_amount). Judul yang terbaca: ${first.slice(0, 12).map((h) => `"${echo(h)}"`).join(", ") || "(tidak ada)"}. Kolom nominal BERSIH (net/settlement amount) tidak dipakai.`,
    };
  }
  const { delimiter, rows: all } = parseCsv(lines.slice(headerLine).join("\n"));
  const headers = all[0] ?? [];
  const mapping = mapHeaders(headers);
  if (!hasRequired(mapping)) return { ok: false, reason: "NO_HEADER", headers: headers.map((h) => echo(h)), message: "Judul kolom tidak dikenali (Order ID dan Nominal bruto wajib ada)." };
  const body = all.slice(1);
  if (body.length === 0) return { ok: false, reason: "EMPTY", message: "Berkas hanya berisi baris judul, tanpa data." };
  if (body.length > SETTLEMENT_MAX_ROWS) return { ok: false, reason: "TOO_MANY_ROWS", message: `Berkas berisi ${body.length} baris; maksimal ${SETTLEMENT_MAX_ROWS} baris per impor. Unduh laporan per periode yang lebih pendek.` };

  const cell = (r: string[], role: SettlementColumnRole): string => { const m = mapping[role]; return m ? cleanText(r[m.column] ?? "") : ""; };
  const dateFormat = detectDateFormat(mapping.date ? body.map((r) => cell(r, "date")) : []);
  const dateRole = classifyDateHeader(mapping.date?.header); // R7-F1: satu peran untuk seluruh berkas (satu kolom tanggal)
  const rows: SettlementCsvRow[] = [];
  const issues: SettlementCsvIssue[] = [];
  let errorCount = 0, warningCount = 0;
  const issue = (row: number, severity: SettlementCsvIssue["severity"], message: string) => {
    if (severity === "ERROR") errorCount++; else warningCount++;
    if (issues.length < MAX_ISSUES) issues.push({ row, severity, message });
  };
  if (!mapping.status) issue(0, "WARNING", "Berkas tidak memiliki kolom status: semua baris dianggap sudah settlement. Refund/chargeback/expire tidak akan terdeteksi — gunakan laporan yang memuat kolom status bila ada.");
  for (const [k, r] of body.entries()) {
    const rowNo = headerLine + k + 2; // baris preamble + baris judul + posisi 1-basis
    const orderId = cell(r, "orderId");
    if (orderId === "") { issue(rowNo, "ERROR", "Order ID kosong"); continue; }
    if (orderId.length > MAX_ID_CHARS) { issue(rowNo, "ERROR", `Order ID terlalu panjang (> ${MAX_ID_CHARS} karakter): "${echo(orderId)}"`); continue; }
    const trx = cell(r, "transactionId");
    if (trx.length > MAX_ID_CHARS) { issue(rowNo, "ERROR", `ID transaksi terlalu panjang (> ${MAX_ID_CHARS} karakter): "${echo(trx)}"`); continue; }
    const money = parseRupiah(cell(r, "grossAmount"));
    if ("error" in money) { issue(rowNo, "ERROR", money.error); continue; }
    let settlementDate: string | null = null;
    const rawDate = cell(r, "date");
    if (rawDate !== "") {
      settlementDate = parseReportDate(rawDate, dateFormat);
      if (settlementDate === null) issue(rowNo, "WARNING", `Tanggal tidak terbaca: "${echo(rawDate)}" (baris tetap diproses tanpa tanggal)`);
    }
    const label = (role: SettlementColumnRole): string | null => { const v = clipText(cell(r, role), MAX_LABEL_CHARS); return v === "" ? null : v; };
    rows.push({ rowNo, orderId, transactionId: trx === "" ? null : trx, grossAmount: money.value, statusText: label("status"), paymentType: label("paymentType"), fraudStatusText: label("fraudStatus"), dateRole, settlementDate, statusColumn: mapping.status !== undefined });
  }
  return { ok: true, delimiter, headerRowNo: headerLine + 1, headers: headers.map((h) => echo(h)), mapping, dateFormat, rows, issues, errorCount, warningCount };
}

// ───────────────────────────── Hash isi (idempotensi impor) ─────────────────────────────

/** Bentuk baku isi untuk SHA-256: BOM dibuang dan akhir baris dinormalkan ke LF — berkas yang sama dengan akhir baris berbeda dianggap berkas yang sama. */
export const canonicalizeCsvText = (text: string): string => text.replace(/^\uFEFF/, "").replace(/\r\n?/g, "\n");
