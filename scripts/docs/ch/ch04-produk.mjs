import { shot, BASE } from "../lib.mjs";

export async function run({ S, F }) {
  const s = S.page, f = F.page;
  const d = (p) => p.locator("dialog[open]");
  await s.goto(`${BASE}/products`);
  await s.waitForLoadState("networkidle");
  await shot(s, "prod-list", {
    title: "Produk & Layanan (katalog)", caption: "Katalog yang dipilih saat membuat invoice. Staf Administrasi Keuangan dan Finance Manager dapat menambah dan mengubah produk (Administrator juga).", fit: true,
    marks: [
      { at: s.getByLabel(/^Cari/), text: "Cari kode atau nama produk." },
      { at: s.getByRole("button", { name: "Tambah produk" }), text: "Menambah produk/layanan baru ke katalog." },
      { at: s.getByRole("columnheader", { name: "HARGA DEFAULT" }), text: "Harga default terisi otomatis di baris invoice (dapat diubah oleh yang berwenang)." },
      { at: s.getByRole("columnheader", { name: "PAJAK" }), text: "Pajak bawaan produk (non-PKP: umumnya “Tanpa pajak”)." },
      { at: s.getByRole("button", { name: "Edit" }).first(), text: "Mengubah produk (harga, deskripsi, pajak, status aktif)." },
    ],
  });
  await s.getByRole("button", { name: "Tambah produk" }).click();
  await s.waitForTimeout(300);
  await d(s).getByLabel(/^Kode produk/).fill("barista-2");
  await d(s).getByLabel(/^Nama produk/).fill("Pelatihan Barista Lanjutan");
  await d(s).getByLabel(/^Kategori layanan/).fill("Pelatihan & Sertifikasi");
  await d(s).getByLabel(/^Bidang pelatihan/).fill("Food & Beverage");
  await d(s).getByLabel(/^Nama skema sertifikasi/).fill("Barista Madya");
  await d(s).getByLabel(/^Harga default/).fill("2250000");
  await d(s).getByLabel(/^Template deskripsi invoice/).fill("{name}\nBidang {field}\n(Skema {scheme})");
  await s.waitForTimeout(300);
  await shot(s, "prod-new", {
    title: "Menambah produk atau layanan", caption: "Hanya kode, nama, satuan, dan harga yang wajib. Template deskripsi menentukan teks yang tercetak di baris invoice; pratinjau tampil di bawah template.", dialog: true,
    marks: [
      { at: d(s).getByLabel(/^Kode produk/), text: "Kode unik (otomatis huruf besar), mis. BARISTA-2." },
      { at: d(s).getByLabel(/^Nama produk/), text: "Nama yang tampil di katalog dan invoice." },
      { at: d(s).getByLabel(/^Nama skema sertifikasi/), text: "Skema sertifikasi (opsional) untuk deskripsi invoice." },
      { at: d(s).getByLabel(/^Harga default/), text: "Harga bawaan per satuan. Mengubahnya tidak mengubah invoice lama." },
      { at: d(s).getByLabel(/^Pengaturan pajak/), text: "Pajak bawaan (lembaga non-PKP: tanpa pajak)." },
      { at: d(s).getByLabel(/^Template deskripsi invoice/), text: "Gunakan {name} {code} {category} {field} {scheme} {unit}; placeholder lain ditolak." },
      { at: d(s).getByRole("button", { name: "Simpan" }), text: "Simpan produk." },
    ],
  });
  await d(s).getByRole("button", { name: "Simpan" }).click();
  await s.getByText("Produk ditambahkan.").waitFor();
  await s.getByRole("row", { name: /Pelatihan Barista Lanjutan/ }).waitFor();
  await s.waitForLoadState("networkidle");
  await shot(s, "prod-saved", {
    title: "Produk tersimpan", caption: "Produk langsung tersedia di pilihan baris invoice. Perubahan dan penambahan produk tercatat di audit log atas nama pembuatnya.", fit: true,
    marks: [{ at: s.getByRole("row", { name: /Pelatihan Barista Lanjutan/ }), text: "Produk yang baru ditambahkan." }],
  });
  await f.goto(`${BASE}/products`);
  await f.waitForLoadState("networkidle");
  await shot(f, "prod-list-fm", {
    title: "Produk & Layanan (Finance Manager)", caption: "Finance Manager memiliki akses yang sama: menambah dan mengubah produk.", fit: true,
    marks: [{ at: f.getByRole("button", { name: "Tambah produk" }), text: "Tambah produk." }],
  });
}
