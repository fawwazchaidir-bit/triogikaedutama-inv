/**
 * AUDIT PEMBAYARAN TANPA AKUN KAS/BANK (data lama) — HANYA MEMBACA; tidak mengubah apa pun.
 *   npm run db:audit-payments
 * Tujuan: memberi gambaran sebelum pengaitan data lama (Tahap 2): berapa pembayaran invoice yang belum dialokasikan ke akun kas/bank, dan mana yang aman/tidak
 * untuk dikaitkan. Pembayaran baru WAJIB berakun sejak Tahap 1, jadi daftar ini hanya berisi data lama.
 *
 * Per pembayaran ditampilkan: invoice, pelanggan, tanggal, nominal (uang + PPh), apakah sudah dibalik, ada refund, dan penanda yang MENAHAN pengaitan:
 *  • SEBELUM-SALDO-AWAL  : tanggal lebih awal dari saldo awal SEMUA akun aktif (pengaitan menghapus pendapatan/PPN/PPh dari buku besar → ditahan)
 *  • REKON-FINAL         : ada rekening koran FINAL (akun mana pun) dengan akhir periode ≥ tanggal pembayaran (mengubah saldo buku yang sudah final)
 *  • PERIODE-TUTUP       : ada periode akuntansi yang sudah ditutup dengan akhir ≥ tanggal pembayaran (foto + hash)
 *  • MIRIP-ENTRI         : ada entri kas masuk bernominal sama dalam ±7 hari (kemungkinan DOBEL CATAT sebagai penerimaan lain)
 */
import "dotenv/config";
import { PrismaClient } from "@prisma/client";

const prisma = new PrismaClient();
const iso = (d: Date) => d.toISOString().slice(0, 10);
const rp = (n: bigint | number) => `Rp${Number(n).toLocaleString("id-ID")}`;

async function main() {
  const [accounts, finals, closed] = await Promise.all([
    prisma.cashAccount.findMany({ where: { isActive: true }, select: { id: true, name: true, openingDate: true } }),
    prisma.bankStatement.findMany({ where: { status: "FINALIZED" }, select: { cashAccountId: true, periodEnd: true } }),
    prisma.accountingPeriod.findMany({ where: { status: "CLOSED" }, select: { year: true, month: true } }),
  ]);
  const earliestOpening = accounts.length ? iso(accounts.map((a) => a.openingDate).sort((x, y) => x.getTime() - y.getTime())[0]!) : null;
  const closedEnds = closed.map((p) => iso(new Date(Date.UTC(p.year, p.month, 0)))); // akhir bulan (month 1-12)
  const rows = await prisma.payment.findMany({
    where: { entryType: "PAYMENT", cashAccountId: null },
    include: { invoice: { select: { number: true, customerNameSnapshot: true } }, reversal: { select: { id: true } }, refunds: { select: { id: true } } },
    orderBy: [{ paymentDate: "asc" }, { createdAt: "asc" }],
  });
  console.log(`Akun kas/bank aktif: ${accounts.length}${earliestOpening ? ` (saldo awal paling awal ${earliestOpening})` : " — BELUM ADA akun: buat akun lebih dulu"}`);
  console.log(`Pembayaran invoice TANPA akun: ${rows.length}\n`);
  if (rows.length === 0) { console.log("Tidak ada data lama yang perlu dikaitkan."); return; }

  const tally = { sebelum: 0, final: 0, tutup: 0, mirip: 0, bersih: 0, dibalik: 0 };
  for (const p of rows) {
    const d = iso(p.paymentDate);
    const flags: string[] = [];
    if (earliestOpening && d < earliestOpening) flags.push("SEBELUM-SALDO-AWAL");
    if (finals.some((s) => iso(s.periodEnd) >= d)) flags.push("REKON-FINAL");
    if (closedEnds.some((e) => e >= d)) flags.push("PERIODE-TUTUP");
    const lo = new Date(Date.parse(`${d}T00:00:00Z`) - 7 * 86_400_000), hi = new Date(Date.parse(`${d}T00:00:00Z`) + 7 * 86_400_000);
    const sim = await prisma.cashEntry.count({ where: { direction: "IN", entryType: "ENTRY", status: { in: ["APPROVED", "PENDING"] }, reversal: { is: null }, amount: p.amount, entryDate: { gte: lo, lte: hi } } });
    if (sim > 0) flags.push(`MIRIP-ENTRI(${sim})`);
    const note = [p.reversal ? "sudah-dibalik" : "", p.refunds.length ? `refund(${p.refunds.length})` : ""].filter(Boolean).join(",");
    if (p.reversal) tally.dibalik++;
    if (flags.includes("SEBELUM-SALDO-AWAL")) tally.sebelum++;
    if (flags.includes("REKON-FINAL")) tally.final++;
    if (flags.includes("PERIODE-TUTUP")) tally.tutup++;
    if (flags.some((f) => f.startsWith("MIRIP"))) tally.mirip++;
    if (flags.length === 0 && !p.reversal) tally.bersih++; // yang sudah dibalik tidak lagi perlu dikaitkan
    console.log(`${d}  ${(p.invoice.number ?? "—").padEnd(8)} ${p.invoice.customerNameSnapshot.slice(0, 28).padEnd(28)} uang ${rp(p.amount).padStart(14)}${p.withholdingAmount > 0n ? ` + PPh ${rp(p.withholdingAmount)}` : ""}  ${note ? `[${note}] ` : ""}${flags.length ? `⚠ ${flags.join(" ")}` : "✓ tanpa penanda penahan"}`);
  }
  console.log(`\nRingkasan: ${tally.bersih} tanpa penanda penahan · ${tally.sebelum} sebelum saldo awal · ${tally.final} terdampak rekonsiliasi FINAL · ${tally.tutup} terdampak periode tutup · ${tally.mirip} mirip entri kas (cek dobel catat) · ${tally.dibalik} sudah dibalik.`);
  console.log("Penanda hanya informasi; pengaitan sebenarnya (Tahap 2) memeriksa ulang saat dilakukan. Jangan membalik/mencatat ulang pembayaran ini secara manual sebelum Tahap 2.");
}

main().catch((e) => { console.error(e); process.exit(1); }).finally(() => prisma.$disconnect());
