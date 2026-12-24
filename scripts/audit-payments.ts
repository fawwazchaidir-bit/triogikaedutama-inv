/**
 * AUDIT DATABASE LENGKAP ATAS SEMUA PEMBAYARAN — HANYA MEMBACA; tidak mengubah apa pun.
 *   npm run db:audit-payments [-- --invoice 01151] [-- --all]
 *
 * Memakai mesin pemeriksaan yang SAMA dengan halaman Kas & Bank → Pemeriksaan pembayaran (satu sumber aturan), pada SELURUH baris pembayaran — bukan hanya yang tanpa akun:
 *   1. tanpa akun kas/bank (+ untuk tiap akun tujuan: boleh/ditahan, tanpa tombol timpa);
 *   2. sudah berakun tetapi mungkin salah rekening (metode vs jenis akun, mutasi bank serupa di akun lain, akun lain pada invoice yang sama, akun nonaktif);
 *   3. bertanggal sebelum atau tepat pada saldo awal akunnya;
 *   4. memiliki pembalikan atau refund;
 *   5. mungkin sudah dicatat pula sebagai penerimaan lain.
 * Menyatakan JUJUR berapa rekening terisi yang TERBUKTI (tercocok mutasi bank / dikonfirmasi) dan berapa yang BELUM terbukti: audit ini tidak membuktikan bahwa semua
 * rekening yang terisi sudah benar.
 * `--invoice <nomor|id>`: ringkasan semua pembayaran invoice itu + pemeriksaan DP (rekening yang benar-benar menerima; apakah sudah termasuk saldo awal masih harus dibuktikan Finance).
 * `--all`: cetak setiap pembayaran (bawaan: hanya yang berbendera atau belum terbukti).
 * `--amount 8400`: cari nominal itu di pembayaran, refund, entri kas, transfer, mutasi bank, dan jurnal (mis. menelusuri dugaan transaksi BPJS Rp8.400).
 */
import "dotenv/config";
import { PrismaClient } from "@prisma/client";
import { buildAllocationPreview, checkInvoiceDp, loadPaymentChecks, summarizeChecks } from "../src/server/services/payment-checks";

const prisma = new PrismaClient();
const rp = (v: bigint | number) => { const n = Number(v); return `${n < 0 ? "-" : ""}Rp${Math.abs(n).toLocaleString("id-ID")}`; };
const arg = (name: string) => { const i = process.argv.indexOf(`--${name}`); return i >= 0 ? process.argv[i + 1] : undefined; };
const FLAG_LABEL: Record<string, string> = {
  NO_ACCOUNT: "TANPA-AKUN", ACCOUNT_UNPROVEN: "AKUN-MUNGKIN-SALAH", BEFORE_OPENING: "SEBELUM-SALDO-AWAL(perlu-periksa)", AT_OPENING: "TEPAT-SALDO-AWAL", HAS_REVERSAL: "ADA-PEMBALIKAN", HAS_REFUND: "ADA-REFUND", POSSIBLE_DUPLICATE: "MUNGKIN-GANDA",
  SETTLEMENT_PENDING: "WEB-MENUNGGU-SETTLEMENT", SETTLEMENT_MISMATCH: "WEB-SELISIH-SETTLEMENT",
};

/** `--amount N`: cari nominal N (atau PPh dipotong N) di semua sumber uang — pembayaran, refund, entri kas, transfer, mutasi bank, baris jurnal. HANYA-BACA. */
async function searchAmount(n: number) {
  const rows = async <T,>(q: string) => prisma.$queryRawUnsafe<T[]>(q.replaceAll("$N", String(Math.trunc(n))));
  const d = (x: Date) => x.toISOString().slice(0, 10);
  console.log(`Pencarian nominal ${rp(n)} (HANYA-BACA)\n`);
  const pays = await rows<{ date: Date; type: string; amount: bigint; wh: bigint; inv: string | null; acct: string | null; ref: string | null; dp: boolean }>(`
    SELECT p."paymentDate" AS date, p."entryType"::text AS type, p."amount" AS amount, p."withholdingAmount" AS wh, i."number" AS inv, a."name" AS acct, p."reference" AS ref, p."isDownPayment" AS dp
      FROM payments p JOIN invoices i ON i."id" = p."invoiceId" LEFT JOIN cash_accounts a ON a."id" = p."cashAccountId"
     WHERE abs(p."amount") = $N OR abs(p."withholdingAmount") = $N OR abs(p."vatAmount") = $N ORDER BY p."paymentDate"`);
  console.log(`Pembayaran/pembalik/refund (${pays.length}):`);
  for (const x of pays) console.log(`  ${d(x.date)} ${x.type}${x.dp ? " (DP)" : ""} invoice ${x.inv ?? "—"} akun ${x.acct ?? "BELUM BERAKUN"} uang ${rp(x.amount)} PPh ${rp(x.wh)}${x.ref ? ` ref ${x.ref}` : ""}`);
  const ents = await rows<{ date: Date; dir: string; amount: bigint; acct: string; cat: string; descr: string; status: string; ref: string | null }>(`
    SELECT e."entryDate" AS date, e."direction"::text AS dir, e."amount" AS amount, a."name" AS acct, c."name" AS cat, e."description" AS descr, e."status"::text AS status, e."reference" AS ref
      FROM cash_entries e JOIN cash_accounts a ON a."id" = e."cashAccountId" JOIN coa_accounts c ON c."id" = e."counterAccountId" WHERE e."amount" = $N ORDER BY e."entryDate"`);
  console.log(`\nEntri kas (${ents.length}):`);
  for (const x of ents) console.log(`  ${d(x.date)} ${x.dir === "IN" ? "MASUK" : "KELUAR"} ${rp(x.amount)} ${x.acct} — ${x.cat}: ${x.descr}${x.ref ? ` (bukti ${x.ref})` : ""} [${x.status}]`);
  const trs = await rows<{ date: Date; amount: bigint; from: string; to: string }>(`SELECT t."transferDate" AS date, t."amount" AS amount, f."name" AS "from", g."name" AS "to" FROM cash_transfers t JOIN cash_accounts f ON f."id" = t."fromAccountId" JOIN cash_accounts g ON g."id" = t."toAccountId" WHERE t."amount" = $N ORDER BY t."transferDate"`);
  console.log(`\nTransfer antar akun (${trs.length}):`);
  for (const x of trs) console.log(`  ${d(x.date)} ${rp(x.amount)} ${x.from} → ${x.to}`);
  const bank = await rows<{ date: Date; amount: bigint; descr: string; acct: string; matched: bigint }>(`
    SELECT l."txDate" AS date, l."amount" AS amount, l."description" AS descr, a."name" AS acct, (SELECT COUNT(*) FROM bank_matches m WHERE m."lineId" = l."id") AS matched
      FROM bank_statement_lines l JOIN bank_statements s ON s."id" = l."statementId" JOIN cash_accounts a ON a."id" = s."cashAccountId" WHERE abs(l."amount") = $N ORDER BY l."txDate"`);
  console.log(`\nMutasi bank yang diimpor (${bank.length}):`);
  for (const x of bank) console.log(`  ${d(x.date)} ${x.acct} ${rp(x.amount)} “${x.descr}” ${x.matched > 0n ? "(tercocok)" : "(BELUM tercocok)"}`);
  const jl = await rows<{ date: Date; num: number; debit: bigint; credit: bigint; code: string; descr: string }>(`
    SELECT j."journalDate" AS date, j."numberSeq" AS num, l."debit" AS debit, l."credit" AS credit, c."code" AS code, j."description" AS descr
      FROM journal_lines l JOIN journal_entries j ON j."id" = l."journalId" JOIN coa_accounts c ON c."id" = l."accountId" WHERE l."debit" = $N OR l."credit" = $N ORDER BY j."journalDate"`);
  console.log(`\nBaris jurnal manual (${jl.length}):`);
  for (const x of jl) console.log(`  ${d(x.date)} JU-${String(x.num).padStart(6, "0")} ${x.code} debit ${rp(x.debit)} kredit ${rp(x.credit)} — ${x.descr}`);
  console.log("\nHANYA-BACA. Nominal yang sama pada beberapa sumber belum berarti transaksi yang sama: bandingkan tanggal, akun, dan rekening koran.");
}

async function main() {
  const amt = arg("amount");
  if (amt) { await searchAmount(Number(amt.replace(/[^\d]/g, ""))); return; }
  const invoiceRef = arg("invoice");
  const all = process.argv.includes("--all");
  const accounts = await prisma.cashAccount.findMany({ where: { isActive: true }, orderBy: { name: "asc" }, select: { id: true, name: true, openingDate: true } });
  const items = await loadPaymentChecks(prisma, invoiceRef ? { invoice: invoiceRef } : {});
  const sum = summarizeChecks(items);
  console.log(`Akun kas/bank aktif: ${accounts.length}${accounts.length ? ` (${accounts.map((a) => `${a.name} saldo awal ${a.openingDate.toISOString().slice(0, 10)}`).join("; ")})` : " — BELUM ada akun"}`);
  console.log(`Baris pembayaran diperiksa${invoiceRef ? ` (invoice ${invoiceRef})` : " (SEMUA)"}: ${items.length}\n`);

  const accounted = items.filter((i) => i.accountId);
  const proofN = (p: string) => accounted.filter((i) => i.accountProof === p).length;
  console.log("Ringkasan (perlu tindakan):");
  console.log(`  1. tanpa akun                          : ${sum.openByCategory.NO_ACCOUNT}`);
  console.log(`  2. rekening mungkin salah              : ${sum.openByCategory.ACCOUNT}`);
  console.log(`  3. sebelum/tepat saldo awal            : ${sum.openByCategory.OPENING}`);
  console.log(`  4. ada pembalikan/refund (informasi)   : ${sum.flaggedByCategory.REVERSAL_REFUND}`);
  console.log(`  5. mungkin sudah dicatat sebagai penerimaan lain: ${sum.openByCategory.DUPLICATE}`);
  console.log(`  Perlu perhatian (total pembayaran)     : ${sum.open}`);
  // Penandaan "data uji — sudah diperiksa": aturan yang sama dengan halaman (mesin pemeriksaan yang sama). Fakta tidak disembunyikan: yang ditandai tetap terlihat di bawah.
  console.log(`Data uji (penandaan Finance): sudah ditinjau & syarat masih terpenuhi ${sum.testData.reviewed}; TIDAK BERLAKU LAGI (syarat berubah) ${sum.testData.stale}; dibuka kembali ${sum.testData.reopened}; memenuhi syarat tetapi BELUM ditandai ${sum.testData.eligibleUnreviewed}.`);
  if (sum.testData.stale > 0) console.log("  ⚠ Ada penandaan data uji yang syaratnya sudah berubah: transaksinya dihitung BELUM selesai diperiksa dan tampil kembali di daftar perlu tindakan.");
  // Pembayaran asal web (R7-C2, #113): terbukti HANYA bila dicocokkan dengan laporan settlement Midtrans; sisanya belum terbukti (peringatan) atau SELISIH (temuan).
  const web = items.filter((i) => i.settlement);
  if (web.length > 0) console.log(`Pembayaran web (settlement Midtrans): ${web.length} → TERBUKTI (cocok laporan) ${sum.settlement.matched}; BELUM terbukti (menunggu settlement) ${sum.settlement.pending}; SELISIH (perlu ditinjau) ${sum.settlement.mismatch}.`);
  console.log(`Rekening terisi: ${accounted.length} pembayaran → TERBUKTI ${proofN("BANK_MATCHED")} cocok mutasi bank + ${proofN("CONFIRMED")} dikonfirmasi Finance; BELUM TERBUKTI ${proofN("NONE")} (${accounted.filter((i) => i.flags.includes("ACCOUNT_UNPROVEN")).length} di antaranya ada petunjuk keliru).`);
  if (proofN("NONE") > 0) console.log("  ⚠ Audit ini TIDAK membuktikan bahwa rekening yang belum terbukti sudah benar — cocokkan dengan mutasi bank (rekonsiliasi) atau konfirmasi dengan bukti.");
  console.log("");

  for (const it of items) {
    if (!all && it.flags.length === 0 && it.accountProof !== "NONE") continue;
    const tag = (it.flags.length ? it.flags.map((f) => FLAG_LABEL[f]).join(" ") : "—") + (it.testData.state === "REVIEWED" ? " [DATA-UJI:SUDAH-DITINJAU]" : it.testData.state === "STALE" ? " [DATA-UJI:TIDAK-BERLAKU-LAGI]" : it.testData.state === "REOPENED" ? " [DATA-UJI:DIBUKA-KEMBALI]" : "");
    console.log(`${it.date}  ${(it.invoiceNumber ?? "—").padEnd(8)} ${it.customerName.slice(0, 26).padEnd(26)} ${rp(it.amount).padStart(15)}${it.isDownPayment ? " DP" : "   "}  akun=${(it.accountName ?? "—").padEnd(14)} bukti=${it.accountProof.padEnd(12)} ${it.open.length || it.settlement?.status === "SELISIH" ? "⚠ PERLU-TINDAKAN " : "✓ "}${tag}`);
    for (const n of it.notes) console.log(`      · ${n}`);
    // Kondisi pembalik dibaca LANGSUNG dari baris pembaliknya (bukan disimpulkan dari tampilan pembayaran asli) — dasar penandaan data uji.
    if (it.testData.reversal && !it.accountId) {
      const rv = it.testData.reversal, td = it.testData;
      console.log(`      → pembalik: ${rv.date} ${rp(rv.amount)} PPh ${rp(rv.withholding)} PPN ${rp(rv.vat)}; akun pembalik: ${rv.hasAccount ? "SUDAH BERAKUN" : "BELUM BERAKUN"}; invoice ${it.invoiceStatus}`);
      console.log(`      → data uji: ${td.eligibility.eligible ? "MEMENUHI semua syarat server" : `TIDAK memenuhi syarat — ${td.eligibility.checks.filter((c) => !c.ok).map((c) => c.detail).join("; ")}`}${td.current ? `; ${td.state === "REVIEWED" ? "DITANDAI" : "penandaan tidak berlaku lagi"} oleh ${td.current.byName} ${td.current.at.slice(0, 10)}: “${td.current.reason}”` : ""}`);
    }
    if (!it.accountId) {
      const row: string[] = [];
      for (const a of accounts) {
        const pv = await buildAllocationPreview(prisma, it.paymentId, a.id).catch(() => null);
        row.push(`${a.name}: ${pv ? (pv.allowed ? "boleh" : `DITAHAN (${pv.holds.map((h) => h.code).join(",")})`) : "—"}`);
      }
      console.log(`      → pengaitan per akun tujuan (tanpa tombol timpa): ${row.join(" | ")}`);
    }
  }

  if (invoiceRef) {
    const dp = await checkInvoiceDp(prisma, invoiceRef);
    if (dp) {
      console.log(`\n══ PEMERIKSAAN DP — invoice ${dp.invoiceNumber ?? "—"} (${dp.customerName}); DP tercantum ${rp(dp.dpAmount)} ══`);
      if (dp.declaredAtDraft) console.log(`Rincian DP di draft: tanggal ${dp.declaredAtDraft.date ?? "—"}, akun ${dp.declaredAtDraft.accountName ?? "—"}`);
      for (const p of dp.payments) {
        console.log(`• DP ${rp(p.amount)} ${p.date} akun ${p.accountName ?? "BELUM BERAKUN"}${p.accountOpeningDate ? ` (saldo awal ${p.accountOpeningDate}: ${p.openingRelation === "BEFORE" ? (p.confirmedInOpening ? "DP sebelum saldo awal — DIKONFIRMASI Finance sudah termasuk" : "DP SEBELUM saldo awal — PERLU PEMERIKSAAN") : p.openingRelation === "AT" ? "DP TEPAT pada saldo awal" : "DP sesudah saldo awal"})` : ""}${p.reversed ? " [sudah dibalik]" : ""}`);
        console.log(`    Dampak buku: ${p.bookEffect === "ACCOUNT_BALANCE" ? "dihitung di saldo rekening" : p.bookEffect === "UNALLOCATED_ONLY" ? "hanya di akun penampung 1-1450 (belum masuk saldo rekening)" : p.bookEffect === "SKIPPED_BEFORE_OPENING" ? "tidak dihitung di saldo rekening (sebelum saldo awal)" : "sudah dibalik"}`);
        console.log(`    ${p.conclusion}`);
        for (const l of p.bankLines) console.log(`    mutasi bank bernominal sama: ${l.accountName} ${l.date} ${rp(l.amount)} “${l.description}”${l.matched ? " (tercocok)" : " (belum tercocok)"}`);
      }
      for (const n of dp.notes) console.log(`  - ${n}`);
    } else console.log(`\nInvoice "${invoiceRef}" tidak ditemukan.`);
  }
  console.log("\nHANYA-BACA. Pengaitan/konfirmasi dilakukan Finance di aplikasi (alasan wajib, tercatat di audit log). Penahan keras (sebelum saldo awal akun tujuan, periode ditutup, rekonsiliasi FINAL) tidak punya tombol timpa.");
}

main().catch((e) => { console.error(e); process.exit(1); }).finally(() => prisma.$disconnect());
