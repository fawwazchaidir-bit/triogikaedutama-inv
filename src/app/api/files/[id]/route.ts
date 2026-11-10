import { z } from "zod";
import { route } from "@/server/http";
import { readFileForActor } from "@/server/services/files";
import { Errors } from "@/server/errors";

export const GET = route<{ id: string }>(async ({ req, actor, params }) => {
  const id = z.string().uuid().safeParse(params.id);
  if (!id.success) throw Errors.notFound("File");
  const file = await readFileForActor(actor, id.data);
  const isPdf = file.mimeType === "application/pdf";
  const isProof = file.kind === "PAYMENT_PROOF" || file.kind === "EXPENSE_PROOF";
  // ?view=1 → tampilkan di tab peramban (bukti saja; tipe sudah divalidasi lewat tanda tangan berkas saat unggah: PNG/JPEG/PDF).
  const view = isProof && new URL(req.url).searchParams.get("view") === "1";
  return new Response(new Uint8Array(file.data), {
    headers: {
      "Content-Type": file.mimeType,
      "Content-Length": String(file.size),
      // File bukti bayar diunduh (bukan dirender inline di origin kita) — mencegah eksekusi konten tak terduga.
      "Content-Disposition": `${view ? "inline" : isPdf || isProof ? "attachment" : "inline"}; filename="${file.originalName}"`,
      "X-Content-Type-Options": "nosniff",
      // Penampil PDF bawaan peramban tidak berjalan di dokumen ber-`sandbox`, sehingga PDF yang ditampilkan inline tanpa sandbox (tetap default-src 'none').
      "Content-Security-Policy": view && isPdf ? "default-src 'none'" : "default-src 'none'; sandbox",
      "Cache-Control": "private, max-age=3600, immutable",
    },
  });
});
