/**
 * Tanggal uji yang tidak bergantung pada KAPAN tes dijalankan (bom waktu 1 Jan 2027).
 *
 * Banyak tes integrasi memakai jam nyata ("hari ini" Asia/Jakarta) sebagai tanggal transaksi, tetapi menurunkan TAHUN dasarnya dari
 * tahun hari ini lalu menulis tanggal tetap di dalam tahun itu (`${YEAR}-01-31`, `d(5, 1)`). Tanggal seperti itu baru "sudah lewat"
 * mulai akhir Januari; pada 1 Jan, entri ditolak aplikasi dengan "Tanggal tidak boleh di masa depan" atau dianggap mendahului/sama dengan
 * saldo awal (`${YEAR}-01-01`). `testYear` memilih tahun dasar sehingga semua tanggal `${tahun}-${latestMonthDay}` sudah lewat.
 *
 * Aturan: tahun hari ini bila `${tahun}-${latestMonthDay}` SUDAH LEWAT (sebelum hari ini, bukan sama dengan hari ini), selain itu tahun
 * sebelumnya. Ketat (<) sengaja: tes yang memakai periode yang berakhir pada tanggal itu mengharapkan periodenya "lampau" (tidak
 * mencakup hari ini). Jadi dari sekitar Februari sampai Desember perilaku tes sama persis dengan dulu (tahun berjalan); hanya pada awal
 * tahun tes memakai tahun lalu yang sudah utuh.
 *
 * Batas pemakaian: helper hanya menjamin tanggal ABSOLUT di dalam tahun dasar. Offset relatif ke hari ini (`addDays(TODAY, -n)`) terhadap
 * saldo awal `${tahun}-01-01` butuh n < jumlah hari dari 1 Jan sampai latestMonthDay; dan "hari sesudah 28 Feb" harus dihitung, bukan
 * ditulis 1 Mar (tahun kabisat).
 * Murni dan deterministik terhadap argumennya (tidak membaca jam), supaya dapat diuji dengan tanggal apa pun.
 *
 * @param today          tanggal "hari ini" YYYY-MM-DD (umumnya `todayIso("Asia/Jakarta")`)
 * @param latestMonthDay tanggal TERAKHIR (MM-DD) di dalam tahun dasar yang dipakai tes; bawaan 01-31 (tes yang hanya memakai Januari).
 *                       Harus tanggal kalender yang sah (bulan 01-12, hari ada di bulan itu pada tahun kabisat).
 *                       Tes yang memakai Maret harus melewatkan "03-31", dan seterusnya.
 */
export function testYear(today: string, latestMonthDay = "01-31"): number {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(today)) throw new Error(`testYear: tanggal tidak valid: ${today}`);
  if (!/^\d{2}-\d{2}$/.test(latestMonthDay)) throw new Error(`testYear: latestMonthDay harus MM-DD: ${latestMonthDay}`);
  // tanggal kalender sah (02-29 dianggap sah: tahun kabisat); round-trip lewat Date.UTC pada tahun kabisat 2000
  const [mm, dd] = latestMonthDay.split("-").map(Number) as [number, number];
  const probe = new Date(Date.UTC(2000, mm - 1, dd));
  if (probe.getUTCMonth() !== mm - 1 || probe.getUTCDate() !== dd) throw new Error(`testYear: latestMonthDay bukan tanggal kalender yang sah: ${latestMonthDay}`);
  if (Number.isNaN(Date.parse(`${today}T00:00:00Z`)) || new Date(`${today}T00:00:00Z`).toISOString().slice(0, 10) !== today) throw new Error(`testYear: tanggal tidak valid: ${today}`);
  const year = Number(today.slice(0, 4));
  return `${year}-${latestMonthDay}` < today ? year : year - 1;
}
