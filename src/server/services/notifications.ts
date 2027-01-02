import "server-only";
import { prisma } from "../db";
import { env } from "../env";
import { actorCan, type Actor } from "../actor";
import { isoToDate } from "../json";
import { countUnreviewedReversals } from "./reversal-review";
import { countSubmittedCreditNotes, creditedSum, notCreditSettled } from "./credit-notes";
import { countOverdueVendorBills, countPendingVendorBills } from "./vendor-bills";
import { monthLabel, programBellMonth, programsEnding } from "./program-bell";
import { countSettlementAttention } from "./integration-settlement";
import { countLmsSettlementAttention, lmsShare } from "./lms-settlement";
import { todayIso } from "@/lib/format";
import { formatRupiah } from "@/lib/finance/money";
import type { NotificationItem } from "@/lib/notifications";

/**
 * Notifikasi lonceng = antrean pekerjaan menurut IZIN pengguna, dihitung dari data (hanya hitungan ringan; tidak ada tabel notifikasi
 * yang bisa basi). Butir bernilai 0 tidak ditampilkan; titik merah pada lonceng muncul bila ada butir.
 */
export async function getNotifications(actor: Actor): Promise<NotificationItem[]> {
  const today = isoToDate(todayIso(env().APP_TIMEZONE));
  const tasks: Promise<NotificationItem | null>[] = [];
  const add = (fn: () => Promise<NotificationItem | null>) => { tasks.push(fn()); };

  if (actorCan(actor, "invoice:approve")) {
    add(async () => {
      const n = await prisma.invoice.count({ where: { status: "SUBMITTED" } });
      return n ? { id: "invoice-submitted", label: "invoice menunggu verifikasi Anda", count: n, href: "/invoices?status=SUBMITTED", tone: "amber" } : null;
    });
  }
  if (actorCan(actor, "expense:approve")) {
    add(async () => {
      const n = await prisma.cashEntry.count({ where: { status: "PENDING", createdById: { not: actor.userId } } }); // milik sendiri tidak dapat disetujui sendiri
      return n ? { id: "entry-pending", label: "pengeluaran / penerimaan menunggu persetujuan", count: n, href: "/expenses?status=PENDING", tone: "amber" } : null;
    });
  }
  if (actorCan(actor, "invoice:view") && actorCan(actor, "payment:view")) {
    add(async () => {
      const where = { status: "ISSUED" as const, balanceAmount: { gt: 0n }, dueDate: { lt: today }, ...(await notCreditSettled()) };
      const [a, credited] = await Promise.all([prisma.invoice.aggregate({ where, _count: { _all: true }, _sum: { balanceAmount: true } }), creditedSum(prisma, where)]);
      // B-13 (WP-05): sisa tagihan lama tetap; bila ada nota kredit terbit, sisa setelah nota kredit ditambahkan (sama dengan detail invoice & Daftar Piutang).
      const balance = Number(a._sum.balanceAmount ?? 0n);
      const detail = formatRupiah(balance, "PLAIN") + (credited > 0 ? ` · setelah nota kredit ${formatRupiah(balance - credited, "PLAIN")}` : "");
      return a._count._all ? { id: "invoice-overdue", label: "invoice jatuh tempo belum lunas", count: a._count._all, detail, href: "/invoices?paymentStatus=OVERDUE", tone: "red" } : null;
    });
  }
  // WP-07: tagihan pemasok menunggu persetujuan (milik sendiri tidak dihitung: maker ≠ checker) dan tagihan jatuh tempo belum lunas.
  if (actorCan(actor, "bill:approve")) {
    add(async () => {
      const n = await countPendingVendorBills(prisma, actor.userId);
      return n ? { id: "bill-pending", label: "tagihan pemasok menunggu persetujuan", count: n, href: "/bills?status=PENDING", tone: "amber" } : null;
    });
  }
  // P0-5 (audit B-12): nota kredit diajukan = butir WAJIB tutup buku; penyetuju diberi tahu. Keputusan #87: termasuk ajuannya sendiri — nota kredit
  // tidak mensyaratkan maker ≠ checker (berbeda dengan bill-pending), dan FM tunggal harus tahu ajuan tertunda yang memblokir tutup buku.
  if (actorCan(actor, "creditnote:approve")) {
    add(async () => {
      const n = await countSubmittedCreditNotes(prisma);
      return n ? { id: "creditnote-submitted", label: "nota kredit menunggu persetujuan", count: n, href: "/credit-notes?status=SUBMITTED", tone: "amber" } : null;
    });
  }
  if (actorCan(actor, "finance:view")) {
    add(async () => {
      const o = await countOverdueVendorBills(prisma, todayIso(env().APP_TIMEZONE));
      return o.count ? { id: "bill-overdue", label: "tagihan pemasok jatuh tempo belum dibayar", count: o.count, detail: formatRupiah(o.outstanding, "PLAIN"), href: "/bills?view=OVERDUE", tone: "red" } : null;
    });
  }
  if (actorCan(actor, "finance:view")) {
    add(async () => {
      const n = await prisma.payment.count({ where: { entryType: "PAYMENT", cashAccountId: null, reversal: { is: null } } });
      return n ? { id: "payment-unallocated", label: "pembayaran belum dialokasikan ke kas/bank", count: n, href: "/cash/payment-checks?category=NO_ACCOUNT&open=1", tone: "amber" } : null;
    });
    add(async () => {
      const n = await countUnreviewedReversals();
      return n ? { id: "reversal-review", label: "pembalikan atas pembayaran sebelum saldo awal perlu diklasifikasikan", count: n, href: "/cash/reversals", tone: "amber" } : null;
    });
    add(async () => {
      const n = await prisma.payment.count({ where: { entryType: "PAYMENT", withholdingAmount: { gt: 0n }, withholdingRef: null } });
      return n ? { id: "withholding-ref", label: "pembayaran PPh dipotong belum ada nomor bukti potong", count: n, href: "/taxes?tab=pph23", tone: "blue" } : null;
    });
  }
  if (actorCan(actor, "revenue:reschedule")) {
    // Keputusan #95 (WP-11): program yang berakhir di bulan terlama yang belum ditutup buku akrualnya — pastikan terlaksana sesuai jadwal.
    add(async () => {
      const m = await programBellMonth(todayIso(env().APP_TIMEZONE));
      if (!m) return null;
      const p = await programsEnding(m.from, m.to);
      return p.count ? {
        id: "program-ending", label: `program berakhir ${monthLabel(m.from)}: pastikan terlaksana sesuai jadwal sebelum tutup buku`, count: p.count,
        detail: formatRupiah(p.dpp, "PLAIN"), href: `/invoices?programEndFrom=${m.from}&programEndTo=${m.to}`, tone: "blue",
      } : null;
    });
  }
  if (actorCan(actor, "integration:exceptions")) {
    add(async () => {
      const n = await prisma.integrationEvent.count({ where: { status: "OPEN" } }); // indeks (status, createdAt)
      return n ? { id: "integration-exceptions", label: "pengecualian integrasi menunggu penanganan", count: n, href: "/integration-exceptions?status=OPEN", tone: "red" } : null;
    });
  }
  // R7-C2 (keputusan #113, #117): pencocokan harian settlement Midtrans. Penerimanya ditentukan IZIN (Administrator = pelaksana, Finance Manager = cadangan), bukan nama orang;
  // pengguna sistem integrasi tidak pernah masuk (tidak dapat masuk ke aplikasi). Dua butir dari SATU hitungan; butir bernilai 0 tidak tampil (hilang saat bersih).
  // R7-E8 (#121): hanya yang BELUM ditinjau (catatan tinjauan Finance yang masih berlaku menutup butirnya; dibuka kembali otomatis bila impor mengubah alasan) — hitungan yang sama dengan ringkasan harian.
  if (actorCan(actor, "integration:settlement")) {
    const attention = countSettlementAttention();
    const lms = countLmsSettlementAttention(); // [LMS-F6, #130] rincian sumber; teks lama tetap bila tidak ada pembayaran LMS
    add(async () => {
      const a = await attention;
      return a.staleUnmatched ? { id: "settlement-unmatched", label: `pembayaran web belum dicocokkan lebih dari ${a.staleDays} hari${lmsShare((await lms).staleUnmatched, a.staleUnmatched)}`, count: a.staleUnmatched, href: "/integration-settlement?tab=BELUM_DICOCOKKAN&stale=1", tone: "amber" } : null;
    });
    add(async () => {
      const a = await attention;
      return a.mismatch ? { id: "settlement-mismatch", label: `selisih settlement belum ditinjau${lmsShare((await lms).mismatch, a.mismatch)}`, count: a.mismatch, href: "/integration-settlement?tab=SELISIH", tone: "red" } : null;
    });
  }
  return (await Promise.all(tasks)).filter((x): x is NotificationItem => x !== null);
}
