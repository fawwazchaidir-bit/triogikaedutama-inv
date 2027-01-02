import "server-only";
import { z } from "zod";
import type { Prisma, Product } from "@prisma/client";
import { prisma, transaction } from "../db";
import { Errors } from "../errors";
import { parseInput } from "../validate";
import { actorCan, assertCan, type Actor } from "../actor";
import { diffFields, writeAudit } from "../audit";
import { optionalText, requiredText, rupiah, uuid } from "@/lib/validation/common";
import { DEFAULT_DESCRIPTION_TEMPLATE, findUnknownPlaceholders, renderDescription } from "@/lib/finance/description-template";
import type { Paged, ProductDto } from "@/lib/types";
import { RESERVED_CODE_MESSAGE, WEB_CODE_LOCKED_MESSAGE, isReservedProductCode, isWebOriginProductCode } from "@/lib/integration/web-product";
import { EL_CODE_LOCKED_MESSAGE, EL_RESERVED_MESSAGE, isElProductCode } from "@/lib/integration/el-product";

export function renderProductDescription(p: Pick<Product, "name" | "code" | "category" | "fieldOfTraining" | "schemeName" | "unit" | "descriptionTemplate">): string {
  return renderDescription(p.descriptionTemplate, {
    name: p.name, code: p.code, category: p.category, field: p.fieldOfTraining, scheme: p.schemeName, unit: p.unit,
  });
}

export const toProductDto = (p: Product): ProductDto => ({
  id: p.id, code: p.code, name: p.name, category: p.category, fieldOfTraining: p.fieldOfTraining, schemeName: p.schemeName,
  descriptionTemplate: p.descriptionTemplate, description: renderProductDescription(p), unit: p.unit,
  defaultPrice: Number(p.defaultPrice), taxConfigId: p.taxConfigId, revenueRecognition: p.revenueRecognition, isActive: p.isActive,
  systemManaged: isWebOriginProductCode(p.code),
});

export const productSchema = z.object({
  code: z.string().trim().toUpperCase().regex(/^[A-Z0-9][A-Z0-9_.-]{1,29}$/, "Kode 2–30 karakter: huruf, angka, titik, _ atau -"),
  name: requiredText(2, 160, "Nama produk"),
  category: optionalText(80, "Kategori"),
  fieldOfTraining: optionalText(120, "Bidang"),
  schemeName: optionalText(120, "Skema"),
  descriptionTemplate: z.string().trim().min(1, "Template deskripsi wajib diisi").max(600).default(DEFAULT_DESCRIPTION_TEMPLATE),
  unit: requiredText(1, 20, "Satuan"),
  defaultPrice: rupiah("Harga default"),
  taxConfigId: z.preprocess((v) => (v === "" ? null : v ?? null), uuid.nullable()),
  isActive: z.boolean().default(true),
  /** Buku akrual (WP-03). Tidak dikirim = tetap (produk baru: PROGRAM). Mengubahnya hanya Administrator/Finance Manager (`revenue:reschedule`). */
  revenueRecognition: z.enum(["PROGRAM", "AT_ISSUE"]).optional(),
});

/** Bendera "diakui saat terbit" melonggarkan kewajiban periode program pada invoice → keputusan pengakuan pendapatan, bukan sekadar data produk. */
function assertRecognitionChange(actor: Actor, from: "PROGRAM" | "AT_ISSUE", to: "PROGRAM" | "AT_ISSUE" | undefined) {
  if (to !== undefined && to !== from && !actorCan(actor, "revenue:reschedule")) {
    throw Errors.forbidden("Hanya Administrator atau Finance Manager yang dapat mengubah cara pengakuan pendapatan produk.");
  }
}

/**
 * [R7-C7(b), audit P7-6] Awalan `WEB-` dicadangkan untuk produk yang dibuat integrasi web utama (`participant-payments.ts`, tanpa lewat layanan ini). Manusia tidak dapat
 * MEMBUAT produk berawalan itu, tidak dapat MENGGANTI kode produk menjadi berawalan itu, dan tidak dapat mengganti kode produk asal web (`WEB-<angka>`; itu identitasnya).
 * Mengubah atribut lain produk web tetap boleh sesuai izin (mis. "diakui saat terbit", WI-1/#115). Pemeriksaan pertama, tanpa membaca database: jawabannya sama
 * ada atau tidaknya produk dengan kode itu.
 */
function assertCodeNotReserved(code: string, before: { code: string } | null) {
  if (before && code === before.code) return; // kode tidak berubah: aman (produk web asli, atau produk lama berawalan WEB- yang bukan buatan integrasi)
  if (isReservedProductCode(code)) throw Errors.validation(RESERVED_CODE_MESSAGE, { code: RESERVED_CODE_MESSAGE });
  if (before && isWebOriginProductCode(before.code)) throw Errors.validation(WEB_CODE_LOCKED_MESSAGE, { code: WEB_CODE_LOCKED_MESSAGE });
}

/**
 * [LMS-F3, #131/#133] Produk e-learning `EL-…` dibuat Finance (bukan integrasi) dan dicadangkan: membuat, mengganti kode menjadi `EL-…`, atau mengubah produk `EL-`
 * hanya untuk pemegang `integration:exceptions` (Administrator, Finance Manager). Pemeriksaan izin tanpa membaca database (jawaban sama ada/tidaknya produk).
 */
function assertElAllowed(actor: Actor, code: string, before: { code: string } | null) {
  if ((isElProductCode(code) || (before && isElProductCode(before.code))) && !actorCan(actor, "integration:exceptions")) {
    throw Errors.forbidden(EL_RESERVED_MESSAGE);
  }
}

/** Kode produk `EL-` yang sudah dipakai baris invoice tidak dapat diganti (penjualan LMS memetakan kursus ↔ produk lewat kode). */
async function assertElCodeUnlocked(tx: Prisma.TransactionClient, code: string, before: { id: string; code: string }) {
  if (code === before.code || !isElProductCode(before.code)) return;
  if (await tx.invoiceItem.findFirst({ where: { productId: before.id }, select: { id: true } })) {
    throw Errors.validation(EL_CODE_LOCKED_MESSAGE, { code: EL_CODE_LOCKED_MESSAGE });
  }
}

async function validateRefs(tx: Prisma.TransactionClient, input: z.infer<typeof productSchema>) {
  const unknown = findUnknownPlaceholders(input.descriptionTemplate);
  if (unknown.length) {
    throw Errors.validation(`Placeholder tidak dikenal: ${unknown.map((u) => `{${u}}`).join(", ")}`, {
      descriptionTemplate: `Placeholder tidak dikenal: ${unknown.map((u) => `{${u}}`).join(", ")}. Gunakan {name} {code} {category} {field} {scheme} {unit}`,
    });
  }
  if (input.taxConfigId) {
    const t = await tx.taxConfiguration.findUnique({ where: { id: input.taxConfigId } });
    if (!t || !t.isActive) throw Errors.validation("Konfigurasi pajak tidak ditemukan atau tidak aktif.", { taxConfigId: "Pilih konfigurasi pajak yang aktif" });
  }
}

export async function createProduct(actor: Actor, raw: unknown): Promise<ProductDto> {
  assertCan(actor, "product:manage");
  const input = parseInput(productSchema, raw);
  assertCodeNotReserved(input.code, null);
  assertElAllowed(actor, input.code, null);
  return transaction(async (tx) => {
    await validateRefs(tx, input);
    if (await tx.product.findUnique({ where: { code: input.code } })) {
      throw Errors.conflict("Kode produk sudah dipakai.");
    }
    assertRecognitionChange(actor, "PROGRAM", input.revenueRecognition);
    const p = await tx.product.create({ data: { ...input, defaultPrice: BigInt(input.defaultPrice), archivedAt: input.isActive ? null : new Date() } });
    await writeAudit(tx, actor, { action: "product.create", entityType: "Product", entityId: p.id, summary: `Produk ${p.code} dibuat`, after: toProductDto(p) });
    return toProductDto(p);
  });
}

/** Mengubah harga/deskripsi master TIDAK mengubah invoice lama: invoice menyimpan snapshot barisnya sendiri. */
export async function updateProduct(actor: Actor, id: string, raw: unknown): Promise<ProductDto> {
  assertCan(actor, "product:manage");
  const input = parseInput(productSchema, raw);
  return transaction(async (tx) => {
    const before = await tx.product.findUnique({ where: { id } });
    if (!before) throw Errors.notFound("Produk");
    assertCodeNotReserved(input.code, before);
    assertElAllowed(actor, input.code, before);
    await assertElCodeUnlocked(tx, input.code, before);
    await validateRefs(tx, input);
    assertRecognitionChange(actor, before.revenueRecognition, input.revenueRecognition);
    if (input.code !== before.code && (await tx.product.findUnique({ where: { code: input.code } }))) {
      throw Errors.conflict("Kode produk sudah dipakai.");
    }
    const after = await tx.product.update({
      where: { id },
      data: { ...input, defaultPrice: BigInt(input.defaultPrice), archivedAt: input.isActive ? null : (before.archivedAt ?? new Date()) },
    });
    const d = diffFields(toProductDto(before) as unknown as Record<string, unknown>, toProductDto(after) as unknown as Record<string, unknown>);
    if (d.changed.length) {
      await writeAudit(tx, actor, { action: "product.update", entityType: "Product", entityId: id, summary: `Produk ${after.code} diperbarui: ${d.changed.join(", ")}`, before: d.before, after: d.after });
    }
    return toProductDto(after);
  });
}

export interface ProductListQuery { q?: string; status?: "active" | "archived" | "all"; page?: number; pageSize?: number }

export async function listProducts(actor: Actor, query: ProductListQuery = {}): Promise<Paged<ProductDto>> {
  assertCan(actor, "product:view");
  const pageSize = Math.min(Math.max(query.pageSize ?? 20, 1), 100);
  const page = Math.max(query.page ?? 1, 1);
  const q = query.q?.trim();
  const where: Prisma.ProductWhereInput = {
    ...(query.status === "archived" ? { isActive: false } : query.status === "all" ? {} : { isActive: true }),
    ...(q ? { OR: [
      { name: { contains: q, mode: "insensitive" } }, { code: { contains: q, mode: "insensitive" } },
      { schemeName: { contains: q, mode: "insensitive" } }, { fieldOfTraining: { contains: q, mode: "insensitive" } },
      { category: { contains: q, mode: "insensitive" } },
    ] } : {}),
  };
  const [total, rows] = await Promise.all([
    prisma.product.count({ where }),
    prisma.product.findMany({ where, orderBy: [{ name: "asc" }, { code: "asc" }], skip: (page - 1) * pageSize, take: pageSize }),
  ]);
  return { items: rows.map(toProductDto), total, page, pageSize, pageCount: Math.max(Math.ceil(total / pageSize), 1) };
}

export async function searchProducts(actor: Actor, q: string, limit = 10): Promise<ProductDto[]> {
  assertCan(actor, "product:view");
  const term = q.trim();
  const rows = await prisma.product.findMany({
    where: { isActive: true, ...(term ? { OR: [
      { name: { contains: term, mode: "insensitive" } }, { code: { contains: term, mode: "insensitive" } },
      { schemeName: { contains: term, mode: "insensitive" } }, { fieldOfTraining: { contains: term, mode: "insensitive" } },
    ] } : {}) },
    orderBy: [{ name: "asc" }],
    take: Math.min(limit, 30),
  });
  return rows.map(toProductDto);
}
