/**
 * REKONSILIASI INTEGRITAS DATA — jalankan berkala (mis. harian lewat cron) dan sebelum/sesudah backup & restore.
 *   npm run db:reconcile
 * Keluar dengan kode 1 bila ada ketidakcocokan. Hanya MEMBACA data.
 *
 * Pemeriksaan:
 *  1. cache invoices.paidAmount == Σ ledger pembayaran (uang + PPh dipotong pelanggan), balance == total − paid, status pembayaran sesuai
 *  2. identitas total: total = subtotal − diskon tambahan + pajak + biaya tambahan; subtotal == Σ nilai bersih baris
 *  3. invoice terbit/batal memiliki nomor, snapshot, dan nomor unik; draft tidak bernomor
 *  4. penghitung nomor tidak tertinggal dari nomor terbesar yang sudah terbit pada scope-nya
 *  5. setiap pembalikan menunjuk satu pembayaran asal dengan nominal berlawanan
 *  6. modul kas: entri/transfer tidak mendahului saldo awal akun, pembalikan persis berlawanan, arah sesuai jenis akun,
 *     entri berlaku memiliki penyetuju, satu akun default aktif per jenis, pembalikan pembayaran memakai akun asal
 *  7. buku besar (tahap 2): jurnal manual seimbang & ≥ 2 baris, pembalikan persis berlawanan, tidak mendahului mulai pembukuan,
 *     tidak menyentuh akun kas/bank atau akun cadangan, jurnal saldo awal hanya akun neraca; akun sistem (3-2100, 4-1100, 1-1450) ada & aktif;
 *  8. rekonsiliasi bank: rekening koran final — mutasi = selisih saldo, tiap baris cocok penuh, pencocokan sesuai transaksi buku, saldo menyambung,
 *     saldo bank + transaksi beredar = saldo buku
 *     akun lawan entri kas bukan akun kas/bank maupun akun cadangan; PPN per pembayaran ≤ PPN invoice, PPh dipotong ≤ nilai sebelum PPN, pembalikan = cermin (uang, PPh, PPN)
 * 7b. buku akrual (WP-01, keputusan #68–#75): akun khusus akrual (1-1310, 1-1500, 2-1300, 2-1310, 2-1400, 4-1900) ada & aktif; tidak ada jurnal manual kas
 *     (ENTRY) maupun entri kas yang memakainya; tidak ada jurnal manual kas (ENTRY) ke 1-1300/2-1100 bertanggal ≥ company_settings.accrualStartDate
 * 7d. jadwal prabayar (WP-08): hanya pengeluaran ke akun beban, nominal ≤ entri, periode sah (≤ 1.096 hari), urutan tanpa lubang, aturan berlaku
 *     (urutan 1 = tanggal entri, akhir manfaat > akhir bulan entri dan ≥ mulai buku akrual), tidak sekaligus tertaut tagihan, tidak dicatat setelah dibalik
 * 7c. nota kredit (WP-05): refund ≥ tanggal mulai buku akrual (dan ≥ tanggal invoice) punya nota kredit (kecuali pengembalian kelebihan bayar yang cerminnya melebihi total/pajak → peringatan); nota kredit refund = cermin refund-nya dan
 *     batal tepat bersama pembalikan refund-nya; Σ nota kredit terbit ≤ total & Σ PPN-nya ≤ pajak invoice; nomor sesuai status, penghitung tidak tertinggal
 * 12. buku akrual berjalan (P0-2/P0-4): buku akrual disusun SEKALI sampai hari ini; setiap diagnostik ERROR mesin (data sumber tidak sah) = galat;
 *     invarian I-1, I-2, I-3, I-6 per akhir bulan S … bulan berjalan + hari ini dan I-8 sub-buku PPN 2-1210 S … hari ini (R6-A1) = galat, I-4/I-5 = peringatan; pembalik jurnal pra-S yang masih
 *     menyisakan kaki 1-1300/2-1100/laba rugi di buku akrual (R10a, P0-1) = galat
 *  9. tutup buku bulanan: periode tertutup berurutan dari bulan mulai pembukuan tanpa celah, kunci buku = akhir periode tertutup terakhir,
 *     total aset pada foto tiap periode tertutup = hitung ulang SQL murni dari data sumber (mendeteksi perubahan diam-diam pada periode yang sudah ditutup)
 *  PERINGATAN (tidak menggagalkan): akun bersaldo negatif, akun nonaktif bersaldo ≠ 0, pengeluaran menunggu > 14 hari,
 *     penerimaan invoice belum dialokasikan ke kas (saldo 1-1450), pembayaran mendahului saldo awal akunnya (dikecualikan dari buku).
 */
import "dotenv/config";
import { PrismaClient } from "@prisma/client";

const prisma = new PrismaClient();
type Problem = { check: string; ref: string; detail: string };

/**
 * Pembalikan SALAH CATAT yang dilewati buku (keputusan Finance terbaru = RECORDING_ERROR, pembayaran asal berakun & bertanggal sebelum saldo awal akunnya, pembalik pada/sesudah
 * saldo awal): ikut dilewati bersama aslinya. Ditulis ulang di SQL murni — independen dari `loadExcludedReversalIds` aplikasi — untuk dipakai semua penghitung di bawah.
 */
const EXCLUDED_REV = `(SELECT r."id" FROM payments r JOIN payments o ON o."id" = r."reversesPaymentId" JOIN cash_accounts oa ON oa."id" = o."cashAccountId"
   WHERE r."entryType" = 'REVERSAL' AND o."cashAccountId" = r."cashAccountId" AND o."paymentDate" < oa."openingDate" AND r."paymentDate" >= oa."openingDate"
     AND (SELECT v."kind"::text FROM payment_reversal_reviews v WHERE v."reversalPaymentId" = r."id" ORDER BY v."seq" DESC LIMIT 1) = 'RECORDING_ERROR')`;

/** Satu kali rekonsiliasi; `process.exitCode` = 1 bila ada masalah (galat), 2 bila gagal berjalan. Diekspor agar test dapat memanggilnya di proses yang sama (P6-5). */
export async function main() {
  const problems: Problem[] = [];
  const add = (check: string, rows: { ref: string; detail: string }[]) => rows.forEach((r) => problems.push({ check, ...r }));
  const q = <T>(sql: string) => prisma.$queryRawUnsafe<T[]>(sql);

  add("cache pembayaran ≠ ledger", await q<{ ref: string; detail: string }>(`
    SELECT COALESCE(i."number", i."id"::text) AS ref,
           'paid cache=' || i."paidAmount" || ' ledger=' || COALESCE(SUM(p."amount" + p."withholdingAmount"), 0) AS detail
      FROM invoices i LEFT JOIN payments p ON p."invoiceId" = i."id"
     GROUP BY i."id" HAVING i."paidAmount" <> COALESCE(SUM(p."amount" + p."withholdingAmount"), 0)`));

  add("saldo/status pembayaran tidak konsisten", await q(`
    SELECT COALESCE("number", "id"::text) AS ref, 'total=' || "totalAmount" || ' paid=' || "paidAmount" || ' balance=' || "balanceAmount" || ' status=' || "paymentStatus" AS detail
      FROM invoices
     WHERE "balanceAmount" <> "totalAmount" - "paidAmount"
        OR ("status" NOT IN ('DRAFT','SUBMITTED') AND (
              ("paidAmount" = 0 AND "paymentStatus" <> 'UNPAID')
           OR ("paidAmount" > 0 AND "paidAmount" < "totalAmount" AND "paymentStatus" <> 'PARTIALLY_PAID')
           OR ("paidAmount" = "totalAmount" AND "totalAmount" > 0 AND "paymentStatus" <> 'PAID')))`));

  add("identitas total / subtotal tidak cocok", await q(`
    SELECT COALESCE(i."number", i."id"::text) AS ref,
           'total=' || i."totalAmount" || ' subtotal=' || i."subtotalAmount" || ' Σbaris=' || COALESCE(SUM(it."netAmount"), 0) AS detail
      FROM invoices i LEFT JOIN invoice_items it ON it."invoiceId" = i."id"
     GROUP BY i."id"
    HAVING i."totalAmount" <> i."subtotalAmount" - i."extraDiscountAmount" + i."taxAmount" + i."surchargeAmount"
        OR i."subtotalAmount" <> COALESCE(SUM(it."netAmount"), 0)`));

  add("invoice terbit/batal tanpa snapshot atau nomor", await q(`
    SELECT "id"::text AS ref, 'status=' || "status" AS detail FROM invoices
     WHERE "status" NOT IN ('DRAFT','SUBMITTED') AND ("number" IS NULL OR "companySnapshot" IS NULL OR "customerSnapshot" IS NULL OR "taxSnapshot" IS NULL OR "displaySnapshot" IS NULL)`));

  add("penghitung nomor tertinggal dari nomor terbit", await q(`
    SELECT s."scopeKey" AS ref, 'nextValue=' || s."nextValue" || ' nomor terbesar=' || m.mx AS detail
      FROM invoice_number_sequences s JOIN (SELECT "numberScope", MAX("numberSeq") AS mx FROM invoices WHERE "numberScope" IS NOT NULL GROUP BY 1) m ON m."numberScope" = s."scopeKey"
     WHERE s."nextValue" <= m.mx`));

  add("pembalikan pembayaran tidak valid", await q(`
    SELECT r."id"::text AS ref, 'reversal=' || r."amount" || ' asal=' || COALESCE(o."amount"::text, 'TIDAK ADA') AS detail
      FROM payments r LEFT JOIN payments o ON o."id" = r."reversesPaymentId"
     WHERE r."entryType" = 'REVERSAL' AND (o."id" IS NULL OR o."invoiceId" <> r."invoiceId" OR r."amount" <> -o."amount"
           OR r."withholdingAmount" <> -o."withholdingAmount" OR r."vatAmount" <> -o."vatAmount")`));

  add("refund pembayaran tidak valid (asal bukan pembayaran / invoice beda / nominal tidak sah / tanggal mendahului / pembayaran asal dibalik padahal refund masih berlaku)", await q(`
    SELECT r."id"::text AS ref, 'refund=' || r."amount" || ' PPh=' || r."withholdingAmount" || ' asal=' || COALESCE(o."amount"::text, 'TIDAK ADA') AS detail
      FROM payments r LEFT JOIN payments o ON o."id" = r."refundsPaymentId"
     WHERE r."entryType" = 'REFUND' AND (o."id" IS NULL OR o."entryType" <> 'PAYMENT' OR o."invoiceId" <> r."invoiceId"
           OR r."amount" > 0 OR (r."amount" = 0 AND r."withholdingAmount" >= 0) OR r."paymentDate" < o."paymentDate"
           OR (EXISTS (SELECT 1 FROM payments v WHERE v."reversesPaymentId" = o."id") AND NOT EXISTS (SELECT 1 FROM payments v2 WHERE v2."reversesPaymentId" = r."id")))`));

  add("pembalikan refund tidak valid (bukan cermin persis refund / invoice atau pembayaran asal beda / akun beda)", await q(`
    SELECT v."id"::text AS ref, 'pembalikan=' || v."amount" || '/' || v."withholdingAmount" || ' refund=' || COALESCE(r."amount"::text, 'TIDAK ADA') AS detail
      FROM payments v LEFT JOIN payments r ON r."id" = v."reversesPaymentId"
     WHERE v."entryType" = 'REFUND_REVERSAL' AND (r."id" IS NULL OR r."entryType" <> 'REFUND' OR r."invoiceId" <> v."invoiceId"
           OR r."refundsPaymentId" IS DISTINCT FROM v."refundsPaymentId" OR v."amount" <> -r."amount" OR v."withholdingAmount" <> -r."withholdingAmount"
           OR v."vatAmount" <> -r."vatAmount" OR v."cashAccountId" IS DISTINCT FROM r."cashAccountId")`));

  add("refund NETO melebihi pembayaran asal (uang / PPh dipotong / PPN) atau pembalikan refund melebihi refund", await q(`
    SELECT o."id"::text AS ref, 'asal=' || o."amount" || ' refund neto=' || -SUM(r."amount") || ' | PPh asal=' || o."withholdingAmount" || ' neto=' || -SUM(r."withholdingAmount") || ' | PPN asal=' || o."vatAmount" || ' neto=' || -SUM(r."vatAmount") AS detail
      FROM payments o JOIN payments r ON r."refundsPaymentId" = o."id" AND r."entryType" IN ('REFUND', 'REFUND_REVERSAL')
     GROUP BY o."id" HAVING -SUM(r."amount") > o."amount" OR -SUM(r."withholdingAmount") > o."withholdingAmount" OR -SUM(r."vatAmount") > o."vatAmount"
                        OR SUM(r."amount") > 0 OR SUM(r."withholdingAmount") > 0 OR SUM(r."vatAmount") > 0`));

  add("PPN pembayaran melebihi PPN invoice / PPh dipotong melebihi nilai sebelum PPN", await q(`
    SELECT COALESCE(i."number", i."id"::text) AS ref,
           'Σ PPN=' || SUM(p."vatAmount") || ' PPN invoice=' || i."taxAmount" || ' Σ PPh dipotong=' || SUM(p."withholdingAmount") || ' nilai sebelum PPN=' || (i."totalAmount" - i."taxAmount") AS detail
      FROM invoices i JOIN payments p ON p."invoiceId" = i."id"
     GROUP BY i."id" HAVING SUM(p."vatAmount") > i."taxAmount" OR SUM(p."vatAmount") < 0 OR SUM(p."withholdingAmount") > i."totalAmount" - i."taxAmount" OR SUM(p."withholdingAmount") < 0`));

  add("invoice batal masih memiliki saldo pembayaran", await q(`
    SELECT "number" AS ref, 'paid=' || "paidAmount" AS detail FROM invoices WHERE "status" = 'CANCELLED' AND "paidAmount" <> 0`));

  // ───────────── Modul kas & bank (basis kas) ─────────────
  add("entri kas mendahului saldo awal akun", await q(`
    SELECT e."id"::text AS ref, 'tanggal=' || e."entryDate" || ' saldo awal=' || a."openingDate" AS detail
      FROM cash_entries e JOIN cash_accounts a ON a."id" = e."cashAccountId" WHERE e."entryDate" < a."openingDate"`));
  add("transfer mendahului saldo awal akun / akun sama", await q(`
    SELECT t."id"::text AS ref, 'tanggal=' || t."transferDate" AS detail
      FROM cash_transfers t JOIN cash_accounts f ON f."id" = t."fromAccountId" JOIN cash_accounts g ON g."id" = t."toAccountId"
     WHERE t."transferDate" < f."openingDate" OR t."transferDate" < g."openingDate" OR t."fromAccountId" = t."toAccountId"`));
  add("pembalikan entri kas tidak valid", await q(`
    SELECT r."id"::text AS ref, 'pembalikan ' || r."amount" || ' vs asal ' || COALESCE(o."amount"::text, 'TIDAK ADA') AS detail
      FROM cash_entries r LEFT JOIN cash_entries o ON o."id" = r."reversesEntryId"
     WHERE r."entryType" = 'REVERSAL' AND (o."id" IS NULL OR o."entryType" <> 'ENTRY' OR o."status" <> 'APPROVED' OR o."cashAccountId" <> r."cashAccountId"
           OR o."counterAccountId" <> r."counterAccountId" OR o."amount" <> r."amount" OR o."direction" = r."direction")`));
  add("pembalikan transfer tidak valid", await q(`
    SELECT r."id"::text AS ref, 'pembalikan ' || r."amount" || ' vs asal ' || COALESCE(o."amount"::text, 'TIDAK ADA') AS detail
      FROM cash_transfers r LEFT JOIN cash_transfers o ON o."id" = r."reversesTransferId"
     WHERE r."entryType" = 'REVERSAL' AND (o."id" IS NULL OR o."entryType" <> 'ENTRY' OR o."fromAccountId" <> r."toAccountId" OR o."toAccountId" <> r."fromAccountId" OR o."amount" <> r."amount")`));
  add("arah entri tidak sesuai jenis akun lawan", await q(`
    SELECT e."id"::text AS ref, c."type" || ' arah ' || e."direction" AS detail
      FROM cash_entries e JOIN coa_accounts c ON c."id" = e."counterAccountId"
     WHERE e."entryType" = 'ENTRY' AND ((c."type" = 'BEBAN' AND e."direction" <> 'OUT') OR (c."type" = 'PENDAPATAN' AND e."direction" <> 'IN') OR NOT c."manualEntry" AND c."isSystem")`));
  add("entri berlaku tanpa penyetuju / entri menunggu dengan keputusan", await q(`
    SELECT "id"::text AS ref, 'status=' || "status" AS detail FROM cash_entries
     WHERE ("status" = 'APPROVED' AND ("approvedById" IS NULL OR "approvedAt" IS NULL)) OR ("status" = 'PENDING' AND ("approvedById" IS NOT NULL OR "rejectedById" IS NOT NULL))`));
  add("akun kas: default ganda / default nonaktif / bukan akun aset", await q(`
    SELECT COALESCE(a."name", k."kind"::text) AS ref, 'default aktif=' || COALESCE(k.n, 0) AS detail
      FROM (SELECT "kind", COUNT(*) AS n FROM cash_accounts WHERE "isDefault" AND "isActive" GROUP BY 1 HAVING COUNT(*) > 1) k LEFT JOIN cash_accounts a ON false
    UNION ALL SELECT "name", 'default tetapi nonaktif' FROM cash_accounts WHERE "isDefault" AND NOT "isActive"
    UNION ALL SELECT a."name", 'akun bagan akun bukan ASET (' || c."type" || ')' FROM cash_accounts a JOIN coa_accounts c ON c."id" = a."coaAccountId" WHERE c."type" <> 'ASET'`));
  add("pembalikan pembayaran memakai akun kas berbeda dari pembayaran asal", await q(`
    SELECT r."id"::text AS ref, 'akun asal=' || COALESCE(o."cashAccountId"::text, 'null') || ' pembalikan=' || COALESCE(r."cashAccountId"::text, 'null') AS detail
      FROM payments r JOIN payments o ON o."id" = r."reversesPaymentId"
     WHERE r."entryType" = 'REVERSAL' AND r."cashAccountId" IS DISTINCT FROM o."cashAccountId"`));

  // ───────────── Buku besar & jurnal manual (tahap 2) ─────────────
  add("akun sistem buku besar hilang / nonaktif", await q(`
    SELECT c."code" AS ref, 'tidak ada atau nonaktif' AS detail FROM (VALUES ('3-2100'), ('4-1100'), ('1-1450'), ('1-1310'), ('1-1500'), ('2-1300'), ('2-1310'), ('2-1400'), ('4-1900')) c("code")
      LEFT JOIN coa_accounts a ON a."code" = c."code" WHERE a."id" IS NULL OR NOT a."isActive"`));
  add("jurnal manual tidak seimbang / kurang dari dua baris", await q(`
    SELECT 'JU-' || lpad(j."numberSeq"::text, 6, '0') AS ref, 'debit=' || COALESCE(SUM(l."debit"), 0) || ' kredit=' || COALESCE(SUM(l."credit"), 0) || ' baris=' || COUNT(l."id") AS detail
      FROM journal_entries j LEFT JOIN journal_lines l ON l."journalId" = j."id"
     GROUP BY j."id" HAVING COALESCE(SUM(l."debit"), 0) <> COALESCE(SUM(l."credit"), 0) OR COUNT(l."id") < 2`));
  add("pembalikan jurnal tidak persis kebalikan jurnal asal", await q(`
    SELECT 'JU-' || lpad(r."numberSeq"::text, 6, '0') AS ref, 'akun ' || COALESCE(x."accountId"::text, '?') AS detail
      FROM journal_entries r
      JOIN LATERAL (
        SELECT COALESCE(a."accountId", b."accountId") AS "accountId"
          FROM (SELECT "accountId", SUM("debit") AS d, SUM("credit") AS c FROM journal_lines WHERE "journalId" = r."id" GROUP BY 1) a
          FULL JOIN (SELECT "accountId", SUM("debit") AS d, SUM("credit") AS c FROM journal_lines WHERE "journalId" = r."reversesJournalId" GROUP BY 1) b ON a."accountId" = b."accountId"
         WHERE COALESCE(a.d, 0) <> COALESCE(b.c, 0) OR COALESCE(a.c, 0) <> COALESCE(b.d, 0)
      ) x ON true
     WHERE r."entryType" = 'REVERSAL'`));
  add("jurnal mendahului tanggal mulai pembukuan / jurnal saldo awal salah tanggal", await q(`
    SELECT 'JU-' || lpad(j."numberSeq"::text, 6, '0') AS ref, 'tanggal=' || j."journalDate" || ' mulai=' || s.d AS detail
      FROM journal_entries j, (SELECT MIN("openingDate") AS d FROM cash_accounts) s
     WHERE s.d IS NULL OR j."journalDate" < s.d OR (j."kind" = 'OPENING' AND j."entryType" = 'ENTRY' AND j."journalDate" <> s.d)`));
  add("jurnal menyentuh akun kas/bank atau akun cadangan", await q(`
    SELECT 'JU-' || lpad(j."numberSeq"::text, 6, '0') AS ref, c."code" || ' ' || c."name" AS detail
      FROM journal_lines l JOIN journal_entries j ON j."id" = l."journalId" JOIN coa_accounts c ON c."id" = l."accountId"
     WHERE c."code" IN ('4-1100', '1-1450', '3-2200') OR EXISTS (SELECT 1 FROM cash_accounts k WHERE k."coaAccountId" = c."id")`));
  add("jurnal saldo awal memuat akun laba rugi", await q(`
    SELECT 'JU-' || lpad(j."numberSeq"::text, 6, '0') AS ref, c."code" AS detail
      FROM journal_lines l JOIN journal_entries j ON j."id" = l."journalId" JOIN coa_accounts c ON c."id" = l."accountId"
     WHERE j."kind" = 'OPENING' AND j."entryType" = 'ENTRY' AND c."type" IN ('PENDAPATAN', 'BEBAN')`));
  add("akun lawan entri kas adalah akun kas/bank atau akun cadangan", await q(`
    SELECT e."id"::text AS ref, c."code" || ' ' || c."name" AS detail
      FROM cash_entries e JOIN coa_accounts c ON c."id" = e."counterAccountId"
     WHERE c."code" IN ('4-1100', '1-1450', '3-2100') OR EXISTS (SELECT 1 FROM cash_accounts k WHERE k."coaAccountId" = c."id")`));

  // ───────────── Buku akrual: pagar buku kas (WP-01) ─────────────
  // Akun khusus akrual dikelola sub-buku akrual; 1-1300/2-1100 dikelola sub-buku invoice/tagihan mulai accrualStartDate. Pembalik jurnal lama tidak dihitung
  // (jurnal lama tidak terpengaruh — sama dengan pagar trigger `trg_journal_lines_check`).
  add("jurnal manual kas menyentuh akun yang dikelola buku akrual", await q(`
    SELECT 'JU-' || lpad(j."numberSeq"::text, 6, '0') AS ref, c."code" || ' ' || c."name" || ' tanggal=' || j."journalDate" AS detail
      FROM journal_lines l JOIN journal_entries j ON j."id" = l."journalId" JOIN coa_accounts c ON c."id" = l."accountId"
      LEFT JOIN company_settings s ON s."id" = 1
     WHERE j."entryType" = 'ENTRY'
       AND (c."code" IN ('1-1310', '1-1500', '2-1300', '2-1310', '2-1400', '4-1900')
            OR (c."code" IN ('1-1300', '2-1100') AND s."accrualStartDate" IS NOT NULL AND j."journalDate" >= s."accrualStartDate"))`));
  add("akun lawan entri kas adalah akun khusus buku akrual", await q(`
    SELECT e."id"::text AS ref, c."code" || ' ' || c."name" AS detail
      FROM cash_entries e JOIN coa_accounts c ON c."id" = e."counterAccountId"
     WHERE c."code" IN ('1-1310', '1-1500', '2-1300', '2-1310', '2-1400', '4-1900')`));

  // ───────────── Buku akrual: nota kredit (WP-05) ─────────────
  add("refund ≥ tanggal mulai buku akrual tanpa nota kredit (jalankan npm run accrual:backfill-credit-notes)", await q(`
    SELECT p."id"::text AS ref, 'refund ' || p."paymentDate" || ' invoice=' || COALESCE(i."number", i."id"::text) AS detail
      FROM payments p JOIN invoices i ON i."id" = p."invoiceId" JOIN company_settings s ON s."id" = 1
     WHERE p."entryType" = 'REFUND' AND s."accrualStartDate" IS NOT NULL AND p."paymentDate" >= s."accrualStartDate" AND p."paymentDate" >= i."invoiceDate"
       AND NOT EXISTS (SELECT 1 FROM credit_notes c WHERE c."refundPaymentId" = p."id")
       AND NOT ((SELECT COALESCE(SUM(c."amount"), 0) FROM credit_notes c WHERE c."invoiceId" = i."id" AND c."status" = 'ISSUED') - (p."amount" + p."withholdingAmount") > i."totalAmount"
            OR (SELECT COALESCE(SUM(x."amount" + x."withholdingAmount"), 0) FROM payments x WHERE x."invoiceId" = i."id")
               + (SELECT COALESCE(SUM(c."amount"), 0) FROM credit_notes c WHERE c."invoiceId" = i."id" AND c."status" = 'ISSUED') - (p."amount" + p."withholdingAmount") > i."totalAmount"
            OR (SELECT COALESCE(SUM(c."vatAmount"), 0) FROM credit_notes c WHERE c."invoiceId" = i."id" AND c."status" = 'ISSUED') - p."vatAmount" > i."taxAmount")`));
  add("nota kredit refund tidak sama dengan refund-nya / status tidak mengikuti pembalikan refund", await q(`
    SELECT COALESCE(c."number", c."id"::text) AS ref,
           'nk=' || c."amount" || '/' || c."vatAmount" || ' ' || c."creditNoteDate" || ' ' || c."status" || ' refund=' || -(p."amount" + p."withholdingAmount") || '/' || -p."vatAmount" || ' ' || p."paymentDate"
           || ' pembalikan=' || COALESCE(r."id"::text, '-') AS detail
      FROM credit_notes c JOIN payments p ON p."id" = c."refundPaymentId"
      LEFT JOIN payments r ON r."reversesPaymentId" = p."id" AND r."entryType" = 'REFUND_REVERSAL'
     WHERE p."entryType" <> 'REFUND' OR c."invoiceId" <> p."invoiceId" OR c."amount" <> -(p."amount" + p."withholdingAmount") OR c."vatAmount" <> -p."vatAmount"
        OR c."creditNoteDate" <> p."paymentDate" OR c."status" NOT IN ('ISSUED', 'CANCELLED')
        OR (r."id" IS NULL AND c."status" <> 'ISSUED')
        OR (r."id" IS NOT NULL AND (c."status" <> 'CANCELLED' OR c."cancelPaymentId" IS DISTINCT FROM r."id" OR c."cancelDate" IS DISTINCT FROM r."paymentDate"))`));
  add("nota kredit terbit melebihi total/PPN invoice", await q(`
    SELECT COALESCE(i."number", i."id"::text) AS ref, 'Σ nota kredit=' || SUM(c."amount") || ' total=' || i."totalAmount" || ' Σ PPN=' || SUM(c."vatAmount") || ' pajak=' || i."taxAmount" AS detail
      FROM credit_notes c JOIN invoices i ON i."id" = c."invoiceId" WHERE c."status" = 'ISSUED'
     GROUP BY i."id" HAVING SUM(c."amount") > i."totalAmount" OR SUM(c."vatAmount") > i."taxAmount"`));
  add("nota kredit: nomor tidak sesuai status / penghitung tertinggal", await q(`
    SELECT COALESCE(c."number", c."id"::text) AS ref, 'status=' || c."status" || ' nomor=' || COALESCE(c."number", '-') AS detail
      FROM credit_notes c
     WHERE (c."status" IN ('ISSUED', 'CANCELLED')) <> (c."number" IS NOT NULL)
    UNION ALL
    SELECT c."numberScope" AS ref, 'nomor terbesar=' || MAX(c."numberSeq") || ' penghitung berikutnya=' || COALESCE(MAX(q."nextValue"), 0) AS detail
      FROM credit_notes c LEFT JOIN credit_note_number_sequences q ON q."scopeKey" = c."numberScope"
     WHERE c."numberSeq" IS NOT NULL GROUP BY c."numberScope" HAVING COALESCE(MAX(q."nextValue"), 0) <= MAX(c."numberSeq")`));

  // ───────────── Buku akrual: jurnal penyesuaian akrual (WP-06) ─────────────
  add("jurnal akrual tidak seimbang / kurang dari dua baris", await q(`
    SELECT 'JA-' || lpad(j."numberSeq"::text, 6, '0') AS ref, 'debit=' || COALESCE(SUM(l."debit"), 0) || ' kredit=' || COALESCE(SUM(l."credit"), 0) || ' baris=' || COUNT(l."id") AS detail
      FROM accrual_journals j LEFT JOIN accrual_journal_lines l ON l."journalId" = j."id"
     GROUP BY j."id" HAVING COALESCE(SUM(l."debit"), 0) <> COALESCE(SUM(l."credit"), 0) OR COUNT(l."id") < 2`));
  add("pembalikan jurnal akrual tidak persis kebalikan jurnal asal", await q(`
    SELECT 'JA-' || lpad(r."numberSeq"::text, 6, '0') AS ref, 'akun ' || COALESCE(x."accountId"::text, '?') AS detail
      FROM accrual_journals r
      JOIN LATERAL (
        SELECT COALESCE(a."accountId", b."accountId") AS "accountId"
          FROM (SELECT "accountId", SUM("debit") AS d, SUM("credit") AS c FROM accrual_journal_lines WHERE "journalId" = r."id" GROUP BY 1) a
          FULL JOIN (SELECT "accountId", SUM("debit") AS d, SUM("credit") AS c FROM accrual_journal_lines WHERE "journalId" = r."reversesId" GROUP BY 1) b ON a."accountId" = b."accountId"
         WHERE COALESCE(a.d, 0) <> COALESCE(b.c, 0) OR COALESCE(a.c, 0) <> COALESCE(b.d, 0)
      ) x ON true
     WHERE r."entryType" = 'REVERSAL'`));
  add("jurnal akrual memakai akun kas/bank atau akun selain akun penyesuaian", await q(`
    SELECT 'JA-' || lpad(j."numberSeq"::text, 6, '0') AS ref, c."code" || ' ' || c."name" AS detail
      FROM accrual_journal_lines l JOIN accrual_journals j ON j."id" = l."journalId" JOIN coa_accounts c ON c."id" = l."accountId"
     WHERE EXISTS (SELECT 1 FROM cash_accounts k WHERE k."coaAccountId" = c."id")
        OR NOT ((c."type" IN ('PENDAPATAN', 'BEBAN') AND c."code" <> '4-1900') OR c."code" IN ('1-1310', '2-1400'))`));
  add("jurnal akrual salah tanggal (sebelum tanggal mulai buku akrual / pembuka bukan pada tanggal mulai)", await q(`
    SELECT 'JA-' || lpad(j."numberSeq"::text, 6, '0') AS ref, 'tanggal=' || j."journalDate" || ' mulai=' || COALESCE(s."accrualStartDate"::text, 'KOSONG') AS detail
      FROM accrual_journals j LEFT JOIN company_settings s ON s."id" = 1
     WHERE s."accrualStartDate" IS NULL OR j."journalDate" < s."accrualStartDate" OR (j."kind" = 'OPENING' AND j."journalDate" <> s."accrualStartDate")`));
  add("pembalikan manual jurnal akrual setelah pembalik otomatisnya berlaku", await q(`
    SELECT 'JA-' || lpad(r."numberSeq"::text, 6, '0') AS ref, 'asal=' || o."journalDate" || ' pembalikan=' || r."journalDate" AS detail
      FROM accrual_journals r JOIN accrual_journals o ON o."id" = r."reversesId"
     WHERE o."kind" <> 'OPENING' AND (r."journalDate" < o."journalDate"
        OR (o."autoReverse" AND r."journalDate" >= (date_trunc('month', o."journalDate") + interval '1 month')::date))`));

  // ───────────── Buku akrual: tagihan pemasok & tautan pembayaran (WP-07) ─────────────
  const TP = `'TP-' || lpad(b."numberSeq"::text, 6, '0')`;
  add("tagihan pemasok: Σ baris + PPN ≠ total / tanpa baris", await q(`
    SELECT ${TP} AS ref, 'baris=' || COALESCE(SUM(l."amount"), 0) || ' ppn=' || b."vatAmount" || ' total=' || b."total" || ' jumlah baris=' || COUNT(l."id") AS detail
      FROM vendor_bills b LEFT JOIN vendor_bill_lines l ON l."billId" = b."id"
     GROUP BY b."id" HAVING COUNT(l."id") = 0 OR COALESCE(SUM(l."amount"), 0) + b."vatAmount" <> b."total"`));
  add("tagihan pemasok: baris memakai akun selain beban / akun kas-bank", await q(`
    SELECT ${TP} AS ref, c."code" || ' ' || c."name" AS detail
      FROM vendor_bill_lines l JOIN vendor_bills b ON b."id" = l."billId" JOIN coa_accounts c ON c."id" = l."coaAccountId"
     WHERE c."type" <> 'BEBAN' OR EXISTS (SELECT 1 FROM cash_accounts k WHERE k."coaAccountId" = c."id")`));
  add("tagihan pemasok: tanda pembuka tidak sesuai tanggal mulai buku akrual", await q(`
    SELECT ${TP} AS ref, 'tanggal=' || b."billDate" || ' pembuka=' || b."isOpening" || ' mulai=' || COALESCE(s."accrualStartDate"::text, 'KOSONG') AS detail
      FROM vendor_bills b LEFT JOIN company_settings s ON s."id" = 1
     WHERE s."accrualStartDate" IS NULL OR b."isOpening" <> (b."billDate" < s."accrualStartDate")`));
  add("tagihan pemasok: disetujui oleh pencatatnya sendiri padahal sempat menunggu persetujuan (maker = checker)", await q(`
    SELECT ${TP} AS ref, 'disetujui lewat jalur persetujuan oleh pencatatnya sendiri' AS detail
      FROM vendor_bills b WHERE b."approvedById" = b."createdById"
       AND EXISTS (SELECT 1 FROM audit_logs a WHERE a."entityType" = 'VendorBill' AND a."entityId" = b."id"::text AND a."action" = 'vendorbill.approve')`));
  add("tagihan pemasok: disetujui tanpa salinan nama pemasok / salinan pada tagihan belum disetujui (K-14)", await q(`
    SELECT ${TP} AS ref, 'disetujui=' || (b."approvedAt" IS NOT NULL) || ' salinan=' || COALESCE(b."vendorNameSnapshot", 'KOSONG') AS detail
      FROM vendor_bills b WHERE (b."approvedAt" IS NULL) <> (b."vendorNameSnapshot" IS NULL) OR (b."vendorNpwpSnapshot" IS NOT NULL AND b."approvedAt" IS NULL)`));
  add("tagihan pemasok di atas Rp1.000.000 tanpa bukti", await q(`
    SELECT ${TP} AS ref, 'total=' || b."total" AS detail FROM vendor_bills b WHERE b."total" > 1000000 AND b."proofFileId" IS NULL`));
  add("tautan pembayaran tagihan tidak sah (entri bukan pengeluaran / akun lawan bukan akun baris / tanggal sebelum tagihan / tagihan belum disetujui)", await q(`
    SELECT ${TP} AS ref, 'entri ' || e."id" || ' ' || e."entryType" || '/' || e."direction" || ' ' || e."entryDate" || ' tautan=' || p."amount" AS detail
      FROM vendor_bill_payments p JOIN vendor_bills b ON b."id" = p."billId" JOIN cash_entries e ON e."id" = p."cashEntryId"
     WHERE e."entryType" <> 'ENTRY' OR e."direction" <> 'OUT' OR b."approvedById" IS NULL
        OR NOT EXISTS (SELECT 1 FROM vendor_bill_lines l WHERE l."billId" = b."id" AND l."coaAccountId" = e."counterAccountId")
        OR (NOT b."isOpening" AND e."entryDate" < b."billDate")`));
  add("tautan pembayaran melebihi nominal entri kas", await q(`
    SELECT p."cashEntryId"::text AS ref, 'tertaut=' || SUM(p."amount") || ' nominal=' || e."amount" AS detail
      FROM vendor_bill_payments p JOIN cash_entries e ON e."id" = p."cashEntryId" GROUP BY p."cashEntryId", e."amount" HAVING SUM(p."amount") > e."amount"`));
  add("tagihan pemasok: pembayaran hidup (entri menunggu/disetujui, belum dibalik) melebihi total", await q(`
    SELECT ${TP} AS ref, 'dibayar=' || SUM(p."amount") || ' total=' || b."total" AS detail
      FROM vendor_bill_payments p JOIN vendor_bills b ON b."id" = p."billId" JOIN cash_entries e ON e."id" = p."cashEntryId"
     WHERE e."status" IN ('PENDING', 'APPROVED') AND NOT EXISTS (SELECT 1 FROM cash_entries r WHERE r."reversesEntryId" = e."id")
     GROUP BY b."id", b."numberSeq", b."total" HAVING SUM(p."amount") > b."total"`));
  // Σ tautan BERLAKU pada setiap tanggal entri tertaut (termasuk tautan yang entrinya dibalik kemudian, selama [tanggal entri, tanggal pembalikan))
  // tidak boleh melebihi total — bila melebihi, mesin akrual menolak membangun buku (entri bertanggal mundur ke rentang tautan yang sudah dibalik).
  add("tagihan pemasok: Σ pembayaran tertaut yang berlaku pada suatu tanggal melebihi total", await q(`
    WITH l AS (
      SELECT p."billId", p."amount", e."entryDate" AS d, (SELECT MIN(r."entryDate") FROM cash_entries r WHERE r."reversesEntryId" = e."id") AS rd
        FROM vendor_bill_payments p JOIN cash_entries e ON e."id" = p."cashEntryId" WHERE e."status" IN ('PENDING', 'APPROVED'))
    SELECT ${TP} AS ref, 'tanggal=' || t.d || ' berlaku=' || SUM(l."amount") || ' total=' || b."total" AS detail
      FROM (SELECT DISTINCT "billId", d FROM l) t JOIN l ON l."billId" = t."billId" AND l.d <= t.d AND (l.rd IS NULL OR l.rd > t.d)
      JOIN vendor_bills b ON b."id" = t."billId"
     GROUP BY b."id", b."numberSeq", b."total", t.d HAVING SUM(l."amount") > b."total"`));
  add("tagihan pemasok dibatalkan/ditolak/menunggu tetapi masih punya pembayaran hidup", await q(`
    SELECT ${TP} AS ref, b."status" || ' dibayar=' || SUM(p."amount") AS detail
      FROM vendor_bill_payments p JOIN vendor_bills b ON b."id" = p."billId" JOIN cash_entries e ON e."id" = p."cashEntryId"
     WHERE b."status" <> 'APPROVED' AND e."status" IN ('PENDING', 'APPROVED') AND NOT EXISTS (SELECT 1 FROM cash_entries r WHERE r."reversesEntryId" = e."id")
     GROUP BY b."id", b."numberSeq", b."status"`));

  // ───────────── Buku akrual: jadwal beban dibayar di muka (WP-08) ─────────────
  const PB = `'entri ' || e."entryDate" || ' ' || e."id"`;
  add("jadwal prabayar pada entri yang bukan pengeluaran ke akun beban", await q(`
    SELECT ${PB} AS ref, e."entryType" || '/' || e."direction" || ' akun ' || c."code" || ' (' || c."type" || ')' AS detail
      FROM prepaid_schedules p JOIN cash_entries e ON e."id" = p."cashEntryId" JOIN coa_accounts c ON c."id" = e."counterAccountId"
     WHERE e."entryType" <> 'ENTRY' OR e."direction" <> 'OUT' OR c."type" <> 'BEBAN' GROUP BY e."id", e."entryDate", e."entryType", e."direction", c."code", c."type"`));
  add("jadwal prabayar: nominal melebihi nominal entri / periode tidak sah / lebih dari 1.096 hari", await q(`
    SELECT ${PB} AS ref, 'urutan ' || p."seq" || ' nominal=' || p."amount" || ' entri=' || e."amount" || ' manfaat ' || p."coverageStart" || '..' || p."coverageEnd" AS detail
      FROM prepaid_schedules p JOIN cash_entries e ON e."id" = p."cashEntryId"
     WHERE p."amount" <= 0 OR p."amount" > e."amount" OR p."coverageStart" > p."coverageEnd" OR p."coverageEnd" - p."coverageStart" > 1095`));
  add("jadwal prabayar: urutan berlubang", await q(`
    SELECT p."cashEntryId"::text AS ref, 'jumlah=' || COUNT(*) || ' urutan terbesar=' || MAX(p."seq") AS detail
      FROM prepaid_schedules p GROUP BY p."cashEntryId" HAVING MAX(p."seq") <> COUNT(*) OR MIN(p."seq") <> 1`));
  add("jadwal prabayar: berlaku tidak sesuai aturan (urutan 1 ≠ tanggal entri / akhir manfaat ≤ akhir bulan entri / berakhir sebelum mulai buku akrual; perubahan sebelum tanggal entri)", await q(`
    SELECT ${PB} AS ref, 'urutan ' || p."seq" || ' berlaku ' || p."effectiveFrom" || ' manfaat ' || p."coverageStart" || '..' || p."coverageEnd" || ' mulai buku akrual ' || COALESCE(s."accrualStartDate"::text, 'KOSONG') AS detail
      FROM prepaid_schedules p JOIN cash_entries e ON e."id" = p."cashEntryId" LEFT JOIN company_settings s ON s."id" = 1
     WHERE (p."seq" = 1 AND (p."effectiveFrom" <> e."entryDate" OR p."coverageEnd" <= (date_trunc('month', e."entryDate") + interval '1 month - 1 day')::date
                             OR s."accrualStartDate" IS NULL OR p."coverageEnd" < s."accrualStartDate"))
        OR (p."seq" > 1 AND (p."effectiveFrom" < e."entryDate" OR p."reason" IS NULL OR length(btrim(p."reason")) < 5))`));
  add("entri kas tertaut tagihan pemasok sekaligus berjadwal prabayar", await q(`
    SELECT ${PB} AS ref, 'tautan tagihan=' || (SELECT COUNT(*) FROM vendor_bill_payments v WHERE v."cashEntryId" = e."id") AS detail
      FROM cash_entries e WHERE EXISTS (SELECT 1 FROM prepaid_schedules p WHERE p."cashEntryId" = e."id")
       AND EXISTS (SELECT 1 FROM vendor_bill_payments v WHERE v."cashEntryId" = e."id")`));
  add("jadwal prabayar dicatat setelah entrinya dibalik", await q(`
    SELECT ${PB} AS ref, 'urutan ' || p."seq" || ' dicatat ' || p."createdAt" || ' dibalik ' || r."createdAt" AS detail
      FROM prepaid_schedules p JOIN cash_entries e ON e."id" = p."cashEntryId" JOIN cash_entries r ON r."reversesEntryId" = e."id"
     WHERE p."createdAt" > r."createdAt"`));

  // ───────────── Pembalikan atas pembayaran pra-saldo-awal ─────────────
  add("pembalikan salah catat (dilewati buku) tetapi sudah dicocokkan dengan mutasi bank — uang bergerak nyata, bukan salah catat", await q(`
    SELECT r."id"::text AS ref, 'pembalik=' || r."amount" || ' tanggal=' || r."paymentDate" AS detail
      FROM payments r WHERE r."id" IN ${EXCLUDED_REV} AND EXISTS (SELECT 1 FROM bank_matches m WHERE m."sourceType" = 'PAYMENT' AND m."sourceId" = r."id")`));

  // ───────────── Pengaitan akun pembayaran lama (Tahap 2) ─────────────
  add("alokasi akun: akun pada baris pembayaran ≠ akun pada jejak ALLOCATE", await q(`
    SELECT c."paymentId"::text AS ref, 'jejak akun=' || c."accountId" || ' baris akun=' || COALESCE(p."cashAccountId"::text, 'KOSONG') AS detail
      FROM payment_account_checks c JOIN payments p ON p."id" = c."paymentId"
     WHERE c."kind" = 'ALLOCATE' AND p."cashAccountId" IS DISTINCT FROM c."accountId"`));
  add("alokasi akun: tanggal baris mendahului saldo awal akun tujuan (penahan keras dilanggar)", await q(`
    SELECT c."paymentId"::text AS ref, 'tanggal=' || p."paymentDate" || ' saldo awal=' || a."openingDate" AS detail
      FROM payment_account_checks c JOIN payments p ON p."id" = c."paymentId" JOIN cash_accounts a ON a."id" = c."accountId"
     WHERE c."kind" = 'ALLOCATE' AND p."paymentDate" < a."openingDate"`));
  add("alokasi akun: pembalik berakun berbeda dari pembayaran aslinya", await q(`
    SELECT r."id"::text AS ref, 'pembalik akun=' || COALESCE(r."cashAccountId"::text, 'KOSONG') || ' asli akun=' || COALESCE(o."cashAccountId"::text, 'KOSONG') AS detail
      FROM payments r JOIN payments o ON o."id" = r."reversesPaymentId"
     WHERE r."entryType" = 'REVERSAL' AND r."cashAccountId" IS DISTINCT FROM o."cashAccountId"`));

  // ───────────── Rekonsiliasi bank ─────────────
  add("rekonsiliasi bank: mutasi ≠ saldo awal/akhir atau baris belum cocok penuh (rekening koran final)", await q(`
    SELECT s."id"::text AS ref, 'saldo awal=' || s."openingBalance" || ' akhir=' || s."closingBalance" || ' Σ mutasi=' || COALESCE(l.sum, 0) || ' baris belum cocok=' || COALESCE(l.bad, 0) AS detail
      FROM bank_statements s
      LEFT JOIN (SELECT x."statementId", SUM(x."amount") AS sum,
                        COUNT(*) FILTER (WHERE x."amount" <> COALESCE((SELECT SUM(m."amount") FROM bank_matches m WHERE m."lineId" = x."id"), 0)) AS bad
                   FROM bank_statement_lines x GROUP BY 1) l ON l."statementId" = s."id"
     WHERE s."status" = 'FINALIZED' AND (s."openingBalance" + COALESCE(l.sum, 0) <> s."closingBalance" OR COALESCE(l.bad, 0) > 0)`));
  add("rekonsiliasi bank: pencocokan tidak sesuai transaksi buku (nilai/akun/tanggal/status)", await q(`
    WITH items AS (
      SELECT a."id" AS acct, 'PAYMENT' AS t, p."id" AS sid, p."paymentDate" AS d, p."amount" AS amt FROM payments p JOIN cash_accounts a ON a."id" = p."cashAccountId" WHERE p."paymentDate" >= a."openingDate" AND p."id" NOT IN ${EXCLUDED_REV}
      UNION ALL SELECT a."id", 'CASH_ENTRY', e."id", e."entryDate", CASE WHEN e."direction" = 'IN' THEN e."amount" ELSE -e."amount" END FROM cash_entries e JOIN cash_accounts a ON a."id" = e."cashAccountId" WHERE e."status" = 'APPROVED' AND e."entryDate" >= a."openingDate"
      UNION ALL SELECT a."id", 'TRANSFER', t."id", t."transferDate", t."amount" FROM cash_transfers t JOIN cash_accounts a ON a."id" = t."toAccountId" WHERE t."transferDate" >= a."openingDate"
      UNION ALL SELECT a."id", 'TRANSFER', t."id", t."transferDate", -t."amount" FROM cash_transfers t JOIN cash_accounts a ON a."id" = t."fromAccountId" WHERE t."transferDate" >= a."openingDate"
    )
    SELECT m."id"::text AS ref, m."sourceType" || ' ' || m."sourceId" || ' nilai=' || m."amount" || ' sumber=' || COALESCE(i.amt::text, 'TIDAK ADA') AS detail
      FROM bank_matches m JOIN bank_statements s ON s."id" = m."statementId"
      LEFT JOIN items i ON i.acct = m."cashAccountId" AND i.t = m."sourceType"::text AND i.sid = m."sourceId"
     WHERE i.sid IS NULL OR i.amt <> m."amount" OR i.d > s."periodEnd" OR s."cashAccountId" <> m."cashAccountId"`));
  add("rekonsiliasi bank: rekening koran final tidak menyambung / selisih rekonsiliasi ≠ 0", await q(`
    WITH items AS (
      SELECT a."id" AS acct, 'PAYMENT' AS t, p."id" AS sid, p."paymentDate" AS d, p."amount" AS amt FROM payments p JOIN cash_accounts a ON a."id" = p."cashAccountId" WHERE p."paymentDate" >= a."openingDate" AND p."id" NOT IN ${EXCLUDED_REV}
      UNION ALL SELECT a."id", 'CASH_ENTRY', e."id", e."entryDate", CASE WHEN e."direction" = 'IN' THEN e."amount" ELSE -e."amount" END FROM cash_entries e JOIN cash_accounts a ON a."id" = e."cashAccountId" WHERE e."status" = 'APPROVED' AND e."entryDate" >= a."openingDate"
      UNION ALL SELECT a."id", 'TRANSFER', t."id", t."transferDate", t."amount" FROM cash_transfers t JOIN cash_accounts a ON a."id" = t."toAccountId" WHERE t."transferDate" >= a."openingDate"
      UNION ALL SELECT a."id", 'TRANSFER', t."id", t."transferDate", -t."amount" FROM cash_transfers t JOIN cash_accounts a ON a."id" = t."fromAccountId" WHERE t."transferDate" >= a."openingDate"
    )
    SELECT s."id"::text AS ref, 'bank=' || s."closingBalance" || ' + beredar=' || o.outst || ' ≠ buku=' || b.book AS detail
      FROM bank_statements s JOIN cash_accounts a ON a."id" = s."cashAccountId"
      CROSS JOIN LATERAL (SELECT a."openingBalance" + COALESCE(SUM(i.amt), 0) AS book FROM items i WHERE i.acct = s."cashAccountId" AND i.d <= s."periodEnd") b
      CROSS JOIN LATERAL (
        SELECT COALESCE(SUM(i.amt), 0) AS outst FROM items i
         WHERE i.acct = s."cashAccountId" AND i.d <= s."periodEnd"
           AND NOT EXISTS (SELECT 1 FROM bank_matches m JOIN bank_statements ms ON ms."id" = m."statementId"
                            WHERE m."cashAccountId" = i.acct AND m."sourceType"::text = i.t AND m."sourceId" = i.sid AND ms."periodStart" <= s."periodStart")
      ) o
     WHERE s."status" = 'FINALIZED' AND s."closingBalance" + o.outst <> b.book
    UNION ALL
    SELECT s."id"::text, 'saldo awal=' || s."openingBalance" || ' ≠ saldo akhir periode sebelumnya=' || p."closingBalance"
      FROM bank_statements s JOIN bank_statements p ON p."cashAccountId" = s."cashAccountId" AND p."periodEnd" = s."periodStart" - 1
     WHERE s."status" = 'FINALIZED' AND p."status" = 'FINALIZED' AND s."openingBalance" <> p."closingBalance"`));

  // ───── 9. Tutup buku bulanan ─────
  add("periode tertutup: celah urutan / mendahului mulai pembukuan", await q(`
    WITH closed AS (SELECT "year" * 12 + "month" AS idx, "year", "month" FROM accounting_periods WHERE "status" = 'CLOSED'),
         s AS (SELECT EXTRACT(YEAR FROM MIN("openingDate"))::int * 12 + EXTRACT(MONTH FROM MIN("openingDate"))::int AS first FROM cash_accounts)
    SELECT c."year" || '-' || lpad(c."month"::text, 2, '0') AS ref, 'mulai pembukuan idx=' || COALESCE(s.first::text, '-') || ' periode idx=' || c.idx AS detail
      FROM closed c CROSS JOIN s
     WHERE s.first IS NULL OR c.idx < s.first OR (c.idx > s.first AND NOT EXISTS (SELECT 1 FROM closed p WHERE p.idx = c.idx - 1))`));
  add("kunci buku ≠ akhir periode tertutup terakhir", await q(`
    SELECT 'company_settings' AS ref, 'kunci=' || COALESCE(cs."booksLockedThrough"::text, '-') || ' seharusnya=' || COALESCE(x.e::text, '-') AS detail
      FROM company_settings cs
      LEFT JOIN LATERAL (SELECT MAX((make_date("year", "month", 1) + interval '1 month' - interval '1 day')::date) AS e FROM accounting_periods WHERE "status" = 'CLOSED') x ON true
     WHERE cs."id" = 1 AND cs."booksLockedThrough" IS DISTINCT FROM x.e`));
  add("foto periode tertutup ≠ hitung ulang SQL (total aset berubah sejak ditutup)", await q(`
    SELECT ap."year" || '-' || lpad(ap."month"::text, 2, '0') AS ref,
           'foto=' || (ap."snapshot"->'balanceSheet'->>'assets') || ' hitung ulang=' || o.assets AS detail
      FROM accounting_periods ap
      CROSS JOIN LATERAL (SELECT (make_date(ap."year", ap."month", 1) + interval '1 month' - interval '1 day')::date AS d) e
      CROSS JOIN LATERAL (SELECT (
          (SELECT COALESCE(SUM(a."openingBalance"), 0) FROM cash_accounts a WHERE a."openingDate" <= e.d)
        + (SELECT COALESCE(SUM(p."amount" + p."withholdingAmount"), 0) FROM payments p LEFT JOIN cash_accounts a ON a."id" = p."cashAccountId"
            WHERE p."paymentDate" <= e.d AND (p."cashAccountId" IS NULL OR p."paymentDate" >= a."openingDate") AND p."id" NOT IN ${EXCLUDED_REV})
        + (SELECT COALESCE(SUM(CASE WHEN en."direction" = 'IN' THEN en."amount" ELSE -en."amount" END), 0)
             FROM cash_entries en JOIN coa_accounts c ON c."id" = en."counterAccountId"
            WHERE en."status" = 'APPROVED' AND en."entryDate" <= e.d AND c."type" <> 'ASET')
        + (SELECT COALESCE(SUM(l."debit" - l."credit"), 0)
             FROM journal_lines l JOIN journal_entries j ON j."id" = l."journalId" JOIN coa_accounts c ON c."id" = l."accountId"
            WHERE j."journalDate" <= e.d AND c."type" = 'ASET')
        )::bigint AS assets) o
     WHERE ap."status" = 'CLOSED' AND (ap."snapshot"->'balanceSheet'->>'assets')::bigint <> o.assets`));

  // ───── 10. Saldo awal akrual terkunci (WP-09) ─────
  add("saldo awal akrual: kunci aktif tidak sesuai tanggal mulai / foto kas Desember", await q(`
    SELECT o."id"::text AS ref, 'mulai=' || COALESCE(s."accrualStartDate"::text, 'KOSONG') || ' kunci=' || o."startDate"
           || ' periode S−1=' || COALESCE(ap."status"::text, 'TIDAK ADA') || ' hash kas foto=' || left(COALESCE(o."snapshot"->>'cashTbHash', '-'), 12)
           || ' hash tutup buku=' || left(COALESCE(ap."snapshotHash", '-'), 12) AS detail
      FROM accrual_openings o JOIN company_settings s ON s."id" = 1
      LEFT JOIN accounting_periods ap ON ap."year" = EXTRACT(YEAR FROM o."startDate" - 1)::int AND ap."month" = EXTRACT(MONTH FROM o."startDate" - 1)::int
     WHERE o."reopenedAt" IS NULL
       AND (s."accrualStartDate" IS DISTINCT FROM o."startDate" OR ap."status" IS DISTINCT FROM 'CLOSED'
            OR ap."snapshotHash" IS DISTINCT FROM o."snapshot"->>'cashTbHash')`));
  add("saldo awal akrual: utang usaha pada foto ≠ Σ sisa tagihan pembuka (hitung ulang SQL)", await q(`
    SELECT o."id"::text AS ref, 'foto=' || (o."snapshot"->'totals'->>'payable') || ' SQL=' || COALESCE(x.rem, 0) AS detail
      FROM accrual_openings o
      CROSS JOIN LATERAL (
        SELECT SUM(GREATEST(b."total" - COALESCE((
                 SELECT SUM(v."amount") FROM vendor_bill_payments v JOIN cash_entries e ON e."id" = v."cashEntryId"
                  WHERE v."billId" = b."id" AND e."status" = 'APPROVED' AND e."entryDate" < o."startDate"
                    AND NOT EXISTS (SELECT 1 FROM cash_entries r WHERE r."reversesEntryId" = e."id" AND r."entryDate" < o."startDate")), 0), 0)) AS rem
          FROM vendor_bills b
         WHERE b."isOpening" AND b."approvedById" IS NOT NULL AND b."billDate" < o."startDate"
           AND (b."cancelDate" IS NULL OR b."cancelDate" >= o."startDate")) x
     WHERE o."reopenedAt" IS NULL AND (o."snapshot"->'totals'->>'payable')::bigint <> COALESCE(x.rem, 0)`));
  {
    // Hitung ulang penuh dengan mesin aplikasi (foto + hash). Pemeriksaan SQL di atas tetap independen dari kode aplikasi.
    const { verifyAccrualOpening } = await import("../src/server/services/accrual-opening");
    const v = await verifyAccrualOpening().catch((e: unknown) => ({ ok: false, message: `buku akrual tidak dapat dihitung ulang: ${e instanceof Error ? e.message : String(e)}` }));
    if (v && !v.ok) problems.push({ check: "saldo awal akrual: foto ≠ hitung ulang mesin akrual", ref: "accrual_openings", detail: v.message });
    if (v?.ok) console.log(`Saldo awal akrual terkunci: ${v.message}.`);
  }

  // ───── 11. Foto buku akrual per bulan (WP-10) ─────
  add("buku akrual: foto aktif tanpa periode kas tertutup", await q(`
    SELECT s."year" || '-' || lpad(s."month"::text, 2, '0') AS ref, 'periode kas=' || COALESCE(ap."status"::text, 'TIDAK ADA') AS detail
      FROM accounting_period_accrual_snapshots s
      LEFT JOIN accounting_periods ap ON ap."year" = s."year" AND ap."month" = s."month"
     WHERE s."supersededAt" IS NULL AND ap."status" IS DISTINCT FROM 'CLOSED'`));
  add("buku akrual: foto aktif tidak berurutan dari bulan mulai buku akrual / sebelum bulan mulai", await q(`
    WITH f AS (
      SELECT s."year", s."month", make_date(s."year", s."month", 1) AS m,
             row_number() OVER (ORDER BY s."year", s."month") AS n
        FROM accounting_period_accrual_snapshots s WHERE s."supersededAt" IS NULL)
    SELECT f."year" || '-' || lpad(f."month"::text, 2, '0') AS ref,
           'mulai=' || COALESCE(cs."accrualStartDate"::text, 'KOSONG') || ' urutan=' || f.n AS detail
      FROM f JOIN company_settings cs ON cs."id" = 1
     WHERE cs."accrualStartDate" IS NULL
        OR f.m <> (date_trunc('month', cs."accrualStartDate") + (f.n - 1) * interval '1 month')::date`));
  add("buku akrual: foto aktif tanpa kunci saldo awal akrual yang berlaku", await q(`
    SELECT s."year" || '-' || lpad(s."month"::text, 2, '0') AS ref, 'kunci foto=' || s."openingId" || ' kunci aktif=' || COALESCE(o."id"::text, 'TIDAK ADA') AS detail
      FROM accounting_period_accrual_snapshots s
      LEFT JOIN accrual_openings o ON o."reopenedAt" IS NULL
     WHERE s."supersededAt" IS NULL AND (o."id" IS NULL OR o."id" <> s."openingId")`));
  // Bulan kas tertutup tanpa foto akrual SAH bila ditutup SEBELUM saldo awal akrual dikunci (keputusan 8 Des 2026: kas boleh ditutup dulu, buku akrual
  // dibekukan menyusul; halaman Tutup Buku menampilkannya "Belum dibekukan"). Ditutup SETELAH kunci yang berlaku tanpa foto = melewati trigger
  // `accounting_periods_zz_accrual_required`.
  add("buku akrual: bulan ≥ mulai buku akrual ditutup setelah saldo awal dikunci tanpa foto akrual", await q(`
    SELECT ap."year" || '-' || lpad(ap."month"::text, 2, '0') AS ref, 'ditutup ' || ap."closedAt" || ', saldo awal dikunci ' || o."lockedAt" AS detail
      FROM accounting_periods ap JOIN company_settings cs ON cs."id" = 1
      JOIN accrual_openings o ON o."reopenedAt" IS NULL
     WHERE ap."status" = 'CLOSED' AND cs."accrualStartDate" IS NOT NULL
       AND make_date(ap."year", ap."month", 1) >= date_trunc('month', cs."accrualStartDate")::date
       AND ap."closedAt" > o."lockedAt" + interval '5 minutes' -- toleransi selisih jam aplikasi (closedAt) vs database (lockedAt)
       AND NOT EXISTS (SELECT 1 FROM accounting_period_accrual_snapshots s WHERE s."supersededAt" IS NULL AND s."year" = ap."year" AND s."month" = ap."month")`));
  {
    // Hitung ulang penuh dengan mesin aplikasi: isi foto ↔ hash, dan buku akrual sekarang ↔ hash.
    const { verifyAccrualSnapshots } = await import("../src/server/services/accrual-periods");
    const v = await verifyAccrualSnapshots().catch((e: unknown) => {
      problems.push({ check: "buku akrual: foto tidak dapat diverifikasi (buku akrual gagal dihitung ulang)", ref: "accounting_period_accrual_snapshots", detail: e instanceof Error ? e.message : String(e) });
      return null;
    });
    for (const r of v ?? []) {
      if (!r.stored) problems.push({ check: "buku akrual: isi foto tidak cocok dengan hash-nya", ref: r.key, detail: "neraca saldo tersimpan ≠ snapshotHash" });
      if (!r.recomputed) problems.push({ check: "buku akrual: foto ≠ hitung ulang mesin akrual (angka periode beku berubah)", ref: r.key, detail: "hash neraca saldo akrual berubah" });
    }
    if (v?.length) console.log(`Buku akrual dibekukan: ${v.length} bulan (${v.filter((r) => r.ok).length} foto cocok).`);
  }

  // ───── 12. Buku akrual berjalan (P0-2 diagnostik mesin; P0-4 invarian I-1…I-6 per akhir bulan S … bulan berjalan + hari ini; R6-A1 I-8; P0-1 R10a) ─────
  const accrualWarnings: string[] = [];
  {
    const { checkRunningAccrualBook } = await import("../src/server/services/accrual-integrity");
    const { describeDiagnostic } = await import("../src/lib/accounting/accrual/types");
    const r = await checkRunningAccrualBook().catch((e: unknown) => {
      problems.push({ check: "buku akrual berjalan: tidak dapat disusun", ref: "buku akrual", detail: e instanceof Error ? e.message : String(e) });
      return null;
    });
    for (const d of r?.diagnostics ?? []) problems.push({ check: `buku akrual berjalan: data tidak sah (${d.code})`, ref: d.sourceId, detail: describeDiagnostic(d) });
    for (const v of r?.errors ?? []) problems.push({ check: `buku akrual berjalan: invarian ${v.code} gagal`, ref: v.date, detail: v.message });
    for (const m of r?.r10aLeaks ?? []) problems.push({ check: "buku akrual berjalan: pembalik jurnal sebelum tanggal mulai tidak dialihkan ke 3-2100 (R10a)", ref: "journal_entries", detail: m });
    for (const m of r?.r10aListMismatch ?? []) problems.push({ check: "buku akrual berjalan: daftar pembalik jurnal sebelum tanggal mulai berbeda antara pemuat dan SQL independen (P-05)", ref: "journal_entries", detail: m });
    for (const v of r?.warnings ?? []) accrualWarnings.push(`buku akrual berjalan: ${v.code} per ${v.date} — ${v.message}`);
    if (!r) {
      const { runningAccrualSkipReason } = await import("../src/server/services/accrual-integrity");
      const why = await runningAccrualSkipReason().catch(() => null);
      if (why) console.log(`12. Buku akrual berjalan: dilewati — ${why}`);
    }
    if (r) console.log(`Buku akrual berjalan per ${r.asOf}: ${r.dates.length} tanggal diperiksa (akhir bulan ${r.startDate.slice(0, 7)} … ${r.asOf.slice(0, 7)} + hari ini), ${r.diagnostics.length} diagnostik galat, ${r.errors.length} galat invarian, ${r.warnings.length} peringatan (${r.ms} ms).`);
  }

  // Saldo per akun dihitung ulang di SQL murni (independen dari kode aplikasi).
  const balances = await q<{ name: string; isActive: boolean; bal: bigint }>(`
    SELECT a."name", a."isActive", a."openingBalance"
      + COALESCE((SELECT SUM(p."amount") FROM payments p WHERE p."cashAccountId" = a."id" AND p."paymentDate" >= a."openingDate" AND p."id" NOT IN ${EXCLUDED_REV}), 0)
      + COALESCE((SELECT SUM(CASE WHEN e."direction" = 'IN' THEN e."amount" ELSE -e."amount" END) FROM cash_entries e WHERE e."cashAccountId" = a."id" AND e."status" = 'APPROVED' AND e."entryDate" >= a."openingDate"), 0)
      + COALESCE((SELECT SUM(t."amount") FROM cash_transfers t WHERE t."toAccountId" = a."id" AND t."transferDate" >= a."openingDate"), 0)
      - COALESCE((SELECT SUM(t."amount") FROM cash_transfers t WHERE t."fromAccountId" = a."id" AND t."transferDate" >= a."openingDate"), 0) AS bal
      FROM cash_accounts a ORDER BY a."name"`);
  const warnings: string[] = [...accrualWarnings];
  for (const b of balances) {
    if (b.bal < 0n) warnings.push(`saldo NEGATIF pada ${b.name}: ${b.bal}`);
    if (!b.isActive && b.bal !== 0n) warnings.push(`akun nonaktif ${b.name} masih bersaldo ${b.bal}`);
  }
  const vatGap = await q<{ ref: string; detail: string }>(`
    SELECT COALESCE(i."number", i."id"::text) AS ref, 'Σ PPN=' || SUM(p."vatAmount") || ' PPN invoice=' || i."taxAmount" AS detail
      FROM invoices i JOIN payments p ON p."invoiceId" = i."id"
     WHERE i."paymentStatus" = 'PAID' AND i."taxAmount" > 0 GROUP BY i."id" HAVING SUM(p."vatAmount") <> i."taxAmount"`);
  for (const g of vatGap) warnings.push(`invoice lunas ${g.ref}: ${g.detail} (selisih pembulatan/pembayaran lama; tinjau di rekap PPN)`);
  // Keputusan #91 (C-13, opsi A) — INFORMASI (bukan galat/peringatan): invoice lunas dengan nota kredit terbit yang Σ PPN pembayaran + Σ PPN nota
  // kredit ≠ pajak invoice (pelunasan terakhir berupa pembayaran setelah nota kredit, ≤ Rp1/invoice). Buku kas tidak diubah; SQL independen.
  // R6-A5: selisih > Rp1 = GALAT (bukan pembulatan); P6-2: juga pada invoice berpembayaran < S (keterangan saja).
  const vatResidual = await q<{ ref: string; residual: bigint; legacy: boolean }>(`
    SELECT COALESCE(i."number", i."id"::text) AS ref, i."taxAmount" - COALESCE(p.vat, 0) - n.vat AS residual,
           EXISTS (SELECT 1 FROM payments lp JOIN company_settings s ON s."id" = 1
                    WHERE lp."invoiceId" = i."id" AND s."accrualStartDate" IS NOT NULL AND lp."paymentDate" < s."accrualStartDate") AS legacy
      FROM invoices i
      JOIN (SELECT "invoiceId", SUM(amount) AS amount, SUM("vatAmount") AS vat FROM credit_notes WHERE status = 'ISSUED' GROUP BY "invoiceId") n ON n."invoiceId" = i."id"
      LEFT JOIN (SELECT "invoiceId", SUM(amount + "withholdingAmount") AS settled, SUM("vatAmount") AS vat FROM payments GROUP BY "invoiceId") p ON p."invoiceId" = i."id"
     WHERE i.status = 'ISSUED' AND i."taxAmount" > 0 AND COALESCE(p.settled, 0) + n.amount >= i."totalAmount"
       AND i."taxAmount" - COALESCE(p.vat, 0) - n.vat <> 0`);
  // C-04: alasan nota kredit manual < 5 karakter (data lama lewat SQL/restore) — CHECK `credit_notes_reason_min5` dibiarkan NOT VALID; baris itu
  // tidak dapat diajukan/diterbitkan/dibatalkan sampai alasannya dilengkapi.
  const shortReason = await q<{ ref: string }>(`
    SELECT COALESCE("number", "id"::text) AS ref FROM credit_notes
     WHERE "refundPaymentId" IS NULL AND (length(btrim("reason")) < 5 OR ("cancelReason" IS NOT NULL AND length(btrim("cancelReason")) < 5))`);
  if (shortReason.length) warnings.push(`${shortReason.length} nota kredit manual beralasan < 5 karakter (${shortReason.slice(0, 10).map((r) => r.ref).join(", ")}) — constraint credit_notes_reason_min5 belum tervalidasi; lengkapi alasannya lewat Administrator`);
  // R6-A5 (audit PR #6 A-09): hanya |selisih| ≤ Rp1 per invoice yang berlabel pembulatan (#91, INFO); di atas itu = GALAT.
  const isRounding = (r: { residual: unknown }) => Math.abs(Number(r.residual)) <= 1; // SUM(bigint) = numeric → Decimal/bigint/string; dibandingkan sebagai angka
  const rounding = vatResidual.filter(isRounding), beyondRounding = vatResidual.filter((r) => !isRounding(r));
  // P6-2 (audit 21 Des): SEMUA selisih > Rp1 = GALAT (kriteria R6-A5 apa adanya). Pada invoice yang punya pembayaran sebelum tanggal mulai buku akrual
  // keterangannya menyebut kemungkinan PPN pembayaran lama (informasi saja). Menurunkannya menjadi peringatan = usulan U-3, menunggu CEO.
  for (const r of beyondRounding) {
    problems.push({ check: "PPN: selisih di luar pembulatan setelah nota kredit (> Rp1, bukan pembulatan #91)", ref: r.ref,
      detail: `pajak − Σ PPN pembayaran − Σ PPN nota kredit = ${r.residual}${r.legacy ? " (invoice punya pembayaran sebelum tanggal mulai buku akrual — periksa juga PPN pembayaran lama di rekap PPN)" : ""}` });
  }
  if (rounding.length) console.log(`ℹ INFO (keputusan #91): ${rounding.length} invoice lunas dengan selisih pembulatan PPN setelah nota kredit (≤ Rp1; buku kas tidak diubah): ${rounding.slice(0, 10).map((r) => `${r.ref}=${r.residual}`).join(", ")}${rounding.length > 10 ? ", …" : ""}`);
  const unalloc = await q<{ n: bigint; total: bigint | null }>(`SELECT COUNT(*) AS n, SUM("amount") AS total FROM payments WHERE "cashAccountId" IS NULL`);
  if (unalloc[0] && unalloc[0].n > 0n) warnings.push(`${unalloc[0].n} baris pembayaran invoice belum dialokasikan ke akun kas/bank (saldo penampung 1-1450 = ${unalloc[0].total})`);
  const preOpen = await q<{ n: bigint }>(`SELECT COUNT(*) AS n FROM payments p JOIN cash_accounts a ON a."id" = p."cashAccountId" WHERE p."paymentDate" < a."openingDate"`);
  if (preOpen[0] && preOpen[0].n > 0n) warnings.push(`${preOpen[0].n} baris pembayaran berakun bertanggal sebelum saldo awal akunnya — PERLU PEMERIKSAAN: buku tidak menghitungnya (tidak masuk saldo akun, buku besar & laba rugi), tetapi belum tentu uangnya sudah termasuk saldo awal; periksa lewat db:audit-payments / halaman Pemeriksaan pembayaran`);
  const unrev = await q<{ n: bigint; total: bigint | null }>(`
    SELECT COUNT(*) AS n, SUM(r."amount") AS total FROM payments r JOIN payments o ON o."id" = r."reversesPaymentId" JOIN cash_accounts a ON a."id" = o."cashAccountId"
     WHERE r."entryType" = 'REVERSAL' AND o."cashAccountId" = r."cashAccountId" AND o."paymentDate" < a."openingDate" AND r."paymentDate" >= a."openingDate"
       AND NOT EXISTS (SELECT 1 FROM payment_reversal_reviews v WHERE v."reversalPaymentId" = r."id")`);
  if (unrev[0] && unrev[0].n > 0n) warnings.push(`${unrev[0].n} pembalikan atas pembayaran bertanggal sebelum saldo awal akunnya BELUM diklasifikasikan (salah catat atau uang nyata; sementara tetap dihitung, nilai ${unrev[0].total}) — periksa di Kas & Bank → Pembalikan perlu klasifikasi`);
  const overCredit = await q<{ ref: string; detail: string }>(`
    SELECT COALESCE(i."number", i."id"::text) AS ref, 'dibayar=' || i."paidAmount" || ' nota kredit=' || SUM(c."amount") || ' total=' || i."totalAmount" AS detail
      FROM invoices i JOIN credit_notes c ON c."invoiceId" = i."id" AND c."status" = 'ISSUED'
     WHERE i."status" = 'ISSUED' GROUP BY i."id" HAVING i."paidAmount" + SUM(c."amount") > i."totalAmount"`);
  const overRefund = await q<{ ref: string; detail: string }>(`
    SELECT p."id"::text AS ref, 'refund ' || p."paymentDate" || ' ' || -(p."amount" + p."withholdingAmount") || ' invoice=' || COALESCE(i."number", i."id"::text) AS detail
      FROM payments p JOIN invoices i ON i."id" = p."invoiceId" JOIN company_settings s ON s."id" = 1
     WHERE p."entryType" = 'REFUND' AND s."accrualStartDate" IS NOT NULL AND p."paymentDate" >= s."accrualStartDate" AND p."paymentDate" >= i."invoiceDate"
       AND NOT EXISTS (SELECT 1 FROM credit_notes c WHERE c."refundPaymentId" = p."id")
       AND NOT EXISTS (SELECT 1 FROM payments r WHERE r."reversesPaymentId" = p."id" AND r."entryType" = 'REFUND_REVERSAL') -- sudah dibalik: tanpa dampak
       AND ((SELECT COALESCE(SUM(c."amount"), 0) FROM credit_notes c WHERE c."invoiceId" = i."id" AND c."status" = 'ISSUED') - (p."amount" + p."withholdingAmount") > i."totalAmount"
            OR (SELECT COALESCE(SUM(x."amount" + x."withholdingAmount"), 0) FROM payments x WHERE x."invoiceId" = i."id")
               + (SELECT COALESCE(SUM(c."amount"), 0) FROM credit_notes c WHERE c."invoiceId" = i."id" AND c."status" = 'ISSUED') - (p."amount" + p."withholdingAmount") > i."totalAmount"
            OR (SELECT COALESCE(SUM(c."vatAmount"), 0) FROM credit_notes c WHERE c."invoiceId" = i."id" AND c."status" = 'ISSUED') - p."vatAmount" > i."taxAmount")`);
  for (const g of overRefund) warnings.push(`refund ${g.ref} (${g.detail}) tanpa nota kredit: cerminnya akan membuat dibayar bersih + nota kredit melebihi total/pajak invoice — dibayar ulang setelah refund / kelebihan bayar (data sebelum WP-05); tinjau bersama akuntan`);
  for (const g of overCredit) warnings.push(`invoice ${g.ref}: pembayaran bersih + nota kredit melebihi total (${g.detail}) — data sebelum WP-05 (dibayar ulang setelah refund); tinjau bersama akuntan`);
  const stale = await q<{ n: bigint }>(`SELECT COUNT(*) AS n FROM cash_entries WHERE "status" = 'PENDING' AND "createdAt" < now() - interval '14 days'`);
  if (stale[0] && stale[0].n > 0n) warnings.push(`${stale[0].n} pengeluaran menunggu persetujuan lebih dari 14 hari`);
  if (balances.length) console.log(`Saldo kas/bank (hitung ulang SQL): ${balances.map((b) => `${b.name}=${b.bal}`).join("; ")}`);
  for (const w of warnings) console.warn(`⚠ PERINGATAN: ${w}`);

  const [{ n: invoices }] = await q<{ n: bigint }>(`SELECT COUNT(*) AS n FROM invoices`) as [{ n: bigint }];
  const [{ n: payments }] = await q<{ n: bigint }>(`SELECT COUNT(*) AS n FROM payments`) as [{ n: bigint }];
  console.log(`Diperiksa: ${invoices} invoice, ${payments} baris pembayaran.`);
  if (problems.length === 0) {
    console.log("✔ Rekonsiliasi bersih: tidak ada ketidakcocokan.");
    return;
  }
  console.error(`✘ Ditemukan ${problems.length} masalah:`);
  for (const p of problems) console.error(`  - [${p.check}] ${p.ref}: ${p.detail}`);
  process.exitCode = 1;
}

/** Untuk test di proses yang sama (P6-5). */
export const disconnect = () => prisma.$disconnect();

// Dijalankan sebagai skrip (`npm run db:reconcile` / `tsx scripts/reconcile.ts`); bila diimpor (test) tidak berjalan otomatis.
if (/reconcile(\.[cm]?[jt]s)?$/.test(process.argv[1] ?? "")) main().catch((e) => { console.error(e); process.exitCode = 2; }).finally(() => prisma.$disconnect());
