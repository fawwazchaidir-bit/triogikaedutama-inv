/**
 * DIAGNOSA PEMBALIKAN ATAS PEMBAYARAN PRA-SALDO-AWAL — HANYA MEMBACA; tidak mengubah apa pun.
 *   npm run db:diagnose-reversals -- [--account "BNI"] [--from 2026-11-08] [--to 2026-11-12] [--bank mutasi.csv]
 *
 * Untuk SALINAN data riil (mis. kasus invoice 01151): buku MELEWATI pembayaran bertanggal sebelum saldo awal akunnya, tetapi pembaliknya (bertanggal hari koreksi) dihitung,
 * sehingga saldo akun kurang sebesar pembayaran itu sejak tanggal pembalik. Skrip ini:
 *   1. mendaftar pembalikan yang perlu diklasifikasikan (asal dilewati buku, pembalik dihitung) beserta keputusan yang berlaku, bukti bank, dan pembayaran pengganti;
 *   2. menampilkan saldo buku akun PER TANGGAL (hitung ulang SQL, independen dari aplikasi) — "sekarang" dan "jika pembalik yang belum diputuskan dinyatakan salah catat";
 *   3. bila `--bank` diberi CSV mutasi bank (format yang sama dengan impor rekonsiliasi), membandingkan mutasi harian & kumulatif buku vs bank, menandai tanggal awal
 *      menyimpang, dan menyebut pembalikan yang nilainya sama dengan selisih sebagai KANDIDAT penyebab.
 * Tidak ada aturan umum: pembalik yang berkaitan dengan uang nyata (mis. pengembalian dana lewat bank) tetap dihitung; keputusan per pembalikan dilakukan Finance di
 * Kas & Bank → Pembalikan perlu klasifikasi.
 */
import "dotenv/config";
import { readFileSync } from "node:fs";
import { PrismaClient } from "@prisma/client";
import { detectMapping, parseCsv, parseStatementLines } from "../src/lib/accounting/bank-csv";

const prisma = new PrismaClient();
const rp = (n: bigint | number) => `${Number(n) < 0 ? "-" : ""}Rp${Math.abs(Number(n)).toLocaleString("id-ID")}`;
const iso = (d: Date) => d.toISOString().slice(0, 10);
const arg = (name: string) => { const i = process.argv.indexOf(`--${name}`); return i >= 0 ? process.argv[i + 1] : undefined; };
const addDay = (d: string, n: number) => new Date(Date.parse(`${d}T00:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);

/** Pembalikan SALAH CATAT yang sudah diputuskan Finance & dilewati buku (sama dengan reconcile.ts). */
const EXCLUDED = `(SELECT r."id" FROM payments r JOIN payments o ON o."id" = r."reversesPaymentId" JOIN cash_accounts oa ON oa."id" = o."cashAccountId"
   WHERE r."entryType" = 'REVERSAL' AND o."cashAccountId" = r."cashAccountId" AND o."paymentDate" < oa."openingDate" AND r."paymentDate" >= oa."openingDate"
     AND (SELECT v."kind"::text FROM payment_reversal_reviews v WHERE v."reversalPaymentId" = r."id" ORDER BY v."seq" DESC LIMIT 1) = 'RECORDING_ERROR')`;
/** Pembalik yang perlu diputuskan (asal dilewati, pembalik dihitung). */
const NEEDS = `(SELECT r."id" FROM payments r JOIN payments o ON o."id" = r."reversesPaymentId" JOIN cash_accounts oa ON oa."id" = o."cashAccountId"
   WHERE r."entryType" = 'REVERSAL' AND o."cashAccountId" = r."cashAccountId" AND o."paymentDate" < oa."openingDate" AND r."paymentDate" >= oa."openingDate")`;

interface GapPair { inv: string | null; acct: string; acctId: string; od: Date; oamt: bigint; rd: Date; omatched: bigint }

interface RevRow { id: string; inv: string | null; customer: string; acct: string; acctId: string; opening: Date; od: Date; oamt: bigint; rd: Date; ramt: bigint; kind: string | null; matched: bigint; repl: bigint }

async function main() {
  const only = arg("account");
  const from = arg("from"), to = arg("to") ?? iso(new Date(Date.now() + 7 * 3_600_000));
  const accounts = await prisma.cashAccount.findMany({ orderBy: { name: "asc" } });
  const pick = accounts.filter((a) => !only || a.name.toLowerCase().includes(only.toLowerCase()) || a.id === only);
  if (pick.length === 0) { console.error(`Akun "${only}" tidak ditemukan. Akun: ${accounts.map((a) => a.name).join(", ")}`); process.exit(2); }

  const revs = await prisma.$queryRawUnsafe<RevRow[]>(`
    SELECT r."id"::text AS id, i."number" AS inv, i."customerNameSnapshot" AS customer, a."name" AS acct, a."id"::text AS "acctId", a."openingDate" AS opening,
           o."paymentDate" AS od, o."amount" AS oamt, r."paymentDate" AS rd, r."amount" AS ramt,
           (SELECT v."kind"::text FROM payment_reversal_reviews v WHERE v."reversalPaymentId" = r."id" ORDER BY v."seq" DESC LIMIT 1) AS kind,
           (SELECT COUNT(*) FROM bank_matches m WHERE m."sourceType" = 'PAYMENT' AND m."sourceId" = r."id") AS matched,
           (SELECT COUNT(*) FROM payments c WHERE c."invoiceId" = r."invoiceId" AND c."entryType" = 'PAYMENT' AND c."cashAccountId" IS NOT NULL AND c."createdAt" > o."createdAt" AND c."amount" = o."amount"
              AND NOT EXISTS (SELECT 1 FROM payments x WHERE x."reversesPaymentId" = c."id")) AS repl
      FROM payments r JOIN payments o ON o."id" = r."reversesPaymentId" JOIN cash_accounts a ON a."id" = o."cashAccountId" JOIN invoices i ON i."id" = r."invoiceId"
     WHERE r."id" IN ${NEEDS} ORDER BY r."paymentDate", r."createdAt"`);
  const mine = revs.filter((r) => pick.some((a) => a.id === r.acctId));
  console.log(`Pembalikan atas pembayaran bertanggal SEBELUM saldo awal akunnya (asli dilewati buku, pembalik dihitung): ${mine.length}\n`);
  for (const r of mine) {
    const hint = r.kind ? `diputuskan: ${r.kind === "RECORDING_ERROR" ? "SALAH CATAT (dilewati)" : "UANG NYATA (dihitung)"}`
      : r.matched > 0n ? "BELUM diputuskan — tercocok mutasi bank → petunjuk: uang nyata"
        : r.repl > 0n ? "BELUM diputuskan — ada pembayaran pengganti bernominal sama, tanpa mutasi bank → petunjuk: salah catat" : "BELUM diputuskan — tanpa petunjuk, periksa mutasi bank";
    console.log(`• invoice ${r.inv ?? "—"} (${r.customer}) akun ${r.acct} [saldo awal ${iso(r.opening)}]: asli ${iso(r.od)} ${rp(r.oamt)} | pembalik ${iso(r.rd)} ${rp(r.ramt)} | ${hint}`);
  }
  if (mine.length === 0) console.log("Tidak ada.");

  // ───────────── pasangan pembayaran → pembalik BEDA HARI, keduanya sesudah saldo awal ─────────────
  // Klasifikasi di atas hanya berlaku bila pembayaran ASAL sebelum saldo awal. Pasangan ini dihitung buku seutuhnya: saldo harian memuat pembayarannya sejak tanggal asli sampai
  // sehari sebelum pembalik. Bila pembayaran asli tidak punya mutasi bank, saldo buku di rentang itu lebih tinggi daripada bank sebesar nominalnya, lalu kembali cocok pada tanggal pembalik.
  const gaps = (await prisma.$queryRawUnsafe<GapPair[]>(`
    SELECT i."number" AS inv, a."name" AS acct, a."id"::text AS "acctId", o."paymentDate" AS od, o."amount" AS oamt, r."paymentDate" AS rd,
           (SELECT COUNT(*) FROM bank_matches m WHERE m."sourceType" = 'PAYMENT' AND m."sourceId" = o."id") AS omatched
      FROM payments r JOIN payments o ON o."id" = r."reversesPaymentId" JOIN cash_accounts a ON a."id" = o."cashAccountId" JOIN invoices i ON i."id" = r."invoiceId"
     WHERE r."entryType" = 'REVERSAL' AND o."cashAccountId" = r."cashAccountId" AND o."paymentDate" >= a."openingDate" AND r."paymentDate" > o."paymentDate"
     ORDER BY o."paymentDate", r."paymentDate"`)).filter((g) => pick.some((a) => a.id === g.acctId));
  console.log(`\nPasangan pembayaran → pembalik pada HARI BERBEDA (keduanya sesudah saldo awal; dihitung buku seutuhnya): ${gaps.length}`);
  for (const g of gaps) {
    const days = Math.round((g.rd.getTime() - g.od.getTime()) / 86_400_000);
    console.log(`• invoice ${g.inv ?? "—"} akun ${g.acct}: pembayaran ${iso(g.od)} ${rp(g.oamt)} → dibalik ${iso(g.rd)} (${days} hari). Saldo harian ${iso(g.od)}–${iso(new Date(g.rd.getTime() - 86_400_000))} MEMUAT pembayaran ini; ${g.omatched > 0n ? "pembayaran asli tercocok mutasi bank (uang nyata sempat masuk)" : "pembayaran asli TANPA mutasi bank: pada rentang itu saldo buku lebih tinggi dari bank sebesar nominalnya"}. Tidak ada tindakan otomatis — Finance memutuskan penanganannya bersama akuntan.`);
  }
  if (gaps.length === 0) console.log("Tidak ada.");

  // ───────────── saldo buku per tanggal (hitung ulang SQL) ─────────────
  for (const a of pick) {
    const opening = iso(a.openingDate);
    const start = from && from > opening ? from : opening;
    const days: string[] = [];
    for (let d = start; d <= to && days.length < 400; d = addDay(d, 1)) days.push(d);
    if (days.length === 0) continue;
    const mov = await prisma.$queryRawUnsafe<{ d: Date; amt: bigint; unrev: bigint }[]>(`
      WITH m AS (
        SELECT p."paymentDate" AS d, p."amount" AS amt, (p."id" IN ${NEEDS} AND NOT EXISTS (SELECT 1 FROM payment_reversal_reviews v WHERE v."reversalPaymentId" = p."id")) AS unrev
          FROM payments p WHERE p."cashAccountId" = '${a.id}' AND p."paymentDate" >= '${opening}' AND p."id" NOT IN ${EXCLUDED}
        UNION ALL SELECT e."entryDate", CASE WHEN e."direction" = 'IN' THEN e."amount" ELSE -e."amount" END, false FROM cash_entries e WHERE e."cashAccountId" = '${a.id}' AND e."status" = 'APPROVED' AND e."entryDate" >= '${opening}'
        UNION ALL SELECT t."transferDate", t."amount", false FROM cash_transfers t WHERE t."toAccountId" = '${a.id}' AND t."transferDate" >= '${opening}'
        UNION ALL SELECT t."transferDate", -t."amount", false FROM cash_transfers t WHERE t."fromAccountId" = '${a.id}' AND t."transferDate" >= '${opening}')
      SELECT d, SUM(amt)::bigint AS amt, SUM(CASE WHEN unrev THEN amt ELSE 0 END)::bigint AS unrev FROM m GROUP BY d ORDER BY d`);
    const byDay = new Map(mov.map((m) => [iso(m.d), m]));
    // saldo awal pada awal `start` = saldo awal akun + mutasi sebelum `start`
    let bal = Number(a.openingBalance), alt = Number(a.openingBalance);
    for (const m of mov) if (iso(m.d) < start) { bal += Number(m.amt); alt += Number(m.amt) - Number(m.unrev); }

    // mutasi bank (opsional)
    const bankDay = new Map<string, number>();
    const csv = arg("bank");
    if (csv) {
      const { rows } = parseCsv(readFileSync(csv, "utf8"));
      const parsed = parseStatementLines(rows, detectMapping(rows));
      if (parsed.errors.length) console.warn(`⚠ CSV: ${parsed.errors.slice(0, 3).map((e) => `baris ${e.row}: ${e.message}`).join("; ")}`);
      for (const l of parsed.lines) bankDay.set(l.txDate, (bankDay.get(l.txDate) ?? 0) + l.amount);
    }
    console.log(`\nSaldo buku ${a.name} per tanggal (saldo awal ${rp(a.openingBalance)} pada ${opening}; mutasi sesudahnya dihitung):`);
    console.log("tanggal      mutasi buku   saldo buku    jika pembalik belum diputuskan=salah catat" + (csv ? "     mutasi bank   selisih kumulatif buku−bank" : ""));
    let cumBook = 0, cumBank = 0, firstBad: string | null = null;
    const seenDiffs = new Set<number>();
    for (const d of days) {
      const m = byDay.get(d);
      const dm = Number(m?.amt ?? 0n), du = Number(m?.unrev ?? 0n);
      bal += dm; alt += dm - du; cumBook += dm;
      let tail = "";
      if (csv) {
        const b = bankDay.get(d) ?? 0; cumBank += b;
        const diff = cumBook - cumBank;
        if (diff !== 0 && !firstBad) firstBad = d;
        if (diff !== 0) seenDiffs.add(Math.abs(diff));
        tail = `   ${rp(b).padStart(14)}   ${diff === 0 ? "0" : rp(diff)}`;
      }
      const inGap = gaps.filter((g) => g.acctId === a.id && iso(g.od) <= d && d < iso(g.rd));
      const note = inGap.length ? `   ← memuat pembayaran ${inGap.map((g) => `${rp(g.oamt)} (invoice ${g.inv ?? "—"}, dibalik ${iso(g.rd)})`).join("; ")}` : "";
      console.log(`${d}  ${rp(dm).padStart(14)}  ${rp(bal).padStart(14)}  ${rp(alt).padStart(14)}${tail}${note}`);
    }
    if (csv) {
      if (!firstBad) console.log("→ Mutasi buku = mutasi bank pada semua tanggal di rentang.");
      else {
        const diff = cumBook - cumBank;
        console.log(`→ Menyimpang sejak ${firstBad}. Selisih kumulatif akhir (buku − bank): ${rp(diff)}${diff === 0 ? " (kembali cocok; penyimpangan sementara pada tanggal bertanda di atas)" : ""}.`);
        // selisih yang pernah teramati (bukan hanya yang akhir): penyebab sementara — mis. pembayaran yang baru dibalik beberapa hari kemudian — hilang dari selisih akhir.
        const cand = mine.filter((r) => r.acctId === a.id && !r.kind && seenDiffs.has(Math.abs(Number(r.ramt))));
        for (const r of cand) console.log(`  kandidat penyebab: pembalik ${iso(r.rd)} ${rp(r.ramt)} atas invoice ${r.inv ?? "—"} (nilai sama dengan selisih yang teramati) — periksa & klasifikasikan di Kas & Bank → Pembalikan perlu klasifikasi.`);
        const gapCand = gaps.filter((g) => g.acctId === a.id && seenDiffs.has(Math.abs(Number(g.oamt))) && g.omatched === 0n);
        for (const g of gapCand) console.log(`  kandidat penyebab: pembayaran ${iso(g.od)} ${rp(g.oamt)} atas invoice ${g.inv ?? "—"} tanpa mutasi bank, baru dibalik ${iso(g.rd)} (nilai sama dengan selisih yang teramati).`);
        if (cand.length === 0 && gapCand.length === 0) console.log("  Tidak ada pembalik belum-diputuskan atau pasangan beda-hari yang nilainya sama dengan selisih: periksa sumber lain (entri kas, transfer, pembayaran lain).");
      }
    }
  }
  console.log("\nHANYA-BACA: tidak ada data yang diubah. Keputusan per pembalikan dilakukan Finance di aplikasi (alasan wajib, tercatat di audit log).");
}

main().catch((e) => { console.error(e); process.exit(1); }).finally(() => prisma.$disconnect());
