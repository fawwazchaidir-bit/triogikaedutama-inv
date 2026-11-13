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
 * `--invoice <nomor|id>`: ringkasan semua pembayaran invoice itu + pemeriksaan DP (rekening yang benar-benar menerima; sudah termasuk saldo awal atau belum).
 * `--all`: cetak setiap pembayaran (bawaan: hanya yang berbendera atau belum terbukti).
 */
import "dotenv/config";
import { PrismaClient } from "@prisma/client";
import { buildAllocationPreview, checkInvoiceDp, loadPaymentChecks, summarizeChecks } from "../src/server/services/payment-checks";

const prisma = new PrismaClient();
const rp = (n: number) => `${n < 0 ? "-" : ""}Rp${Math.abs(n).toLocaleString("id-ID")}`;
const arg = (name: string) => { const i = process.argv.indexOf(`--${name}`); return i >= 0 ? process.argv[i + 1] : undefined; };
const FLAG_LABEL: Record<string, string> = {
  NO_ACCOUNT: "TANPA-AKUN", ACCOUNT_UNPROVEN: "AKUN-MUNGKIN-SALAH", BEFORE_OPENING: "SEBELUM-SALDO-AWAL", AT_OPENING: "TEPAT-SALDO-AWAL", HAS_REVERSAL: "ADA-PEMBALIKAN", HAS_REFUND: "ADA-REFUND", POSSIBLE_DUPLICATE: "MUNGKIN-GANDA",
};

async function main() {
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
  console.log(`  4. ada pembalikan/refund (informasi)   : ${items.filter((i) => i.flags.includes("HAS_REVERSAL") || i.flags.includes("HAS_REFUND")).length}`);
  console.log(`  5. mungkin sudah dicatat sebagai penerimaan lain: ${sum.openByCategory.DUPLICATE}`);
  console.log(`Rekening terisi: ${accounted.length} pembayaran → TERBUKTI ${proofN("BANK_MATCHED")} cocok mutasi bank + ${proofN("CONFIRMED")} dikonfirmasi Finance; BELUM TERBUKTI ${proofN("NONE")} (${accounted.filter((i) => i.flags.includes("ACCOUNT_UNPROVEN")).length} di antaranya ada petunjuk keliru).`);
  if (proofN("NONE") > 0) console.log("  ⚠ Audit ini TIDAK membuktikan bahwa rekening yang belum terbukti sudah benar — cocokkan dengan mutasi bank (rekonsiliasi) atau konfirmasi dengan bukti.");
  console.log("");

  for (const it of items) {
    if (!all && it.flags.length === 0 && it.accountProof !== "NONE") continue;
    const tag = it.flags.length ? it.flags.map((f) => FLAG_LABEL[f]).join(" ") : "—";
    console.log(`${it.date}  ${(it.invoiceNumber ?? "—").padEnd(8)} ${it.customerName.slice(0, 26).padEnd(26)} ${rp(it.amount).padStart(15)}${it.isDownPayment ? " DP" : "   "}  akun=${(it.accountName ?? "—").padEnd(14)} bukti=${it.accountProof.padEnd(12)} ${it.open.length ? "⚠ PERLU-TINDAKAN " : "✓ "}${tag}`);
    for (const n of it.notes) console.log(`      · ${n}`);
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
        console.log(`• DP ${rp(p.amount)} ${p.date} akun ${p.accountName ?? "BELUM BERAKUN"}${p.accountOpeningDate ? ` (saldo awal ${p.accountOpeningDate}: ${p.openingRelation === "BEFORE" ? "DP SEBELUM saldo awal" : p.openingRelation === "AT" ? "DP TEPAT pada saldo awal" : "DP sesudah saldo awal"})` : ""}${p.reversed ? " [sudah dibalik]" : ""}`);
        console.log(`    ${p.conclusion}`);
        for (const l of p.bankLines) console.log(`    mutasi bank bernominal sama: ${l.accountName} ${l.date} ${rp(l.amount)} “${l.description}”${l.matched ? " (tercocok)" : " (belum tercocok)"}`);
      }
      for (const n of dp.notes) console.log(`  - ${n}`);
    } else console.log(`\nInvoice "${invoiceRef}" tidak ditemukan.`);
  }
  console.log("\nHANYA-BACA. Pengaitan/konfirmasi dilakukan Finance di aplikasi (alasan wajib, tercatat di audit log). Penahan keras (sebelum saldo awal akun tujuan, periode ditutup, rekonsiliasi FINAL) tidak punya tombol timpa.");
}

main().catch((e) => { console.error(e); process.exit(1); }).finally(() => prisma.$disconnect());
