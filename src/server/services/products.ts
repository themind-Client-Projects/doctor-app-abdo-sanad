import { z } from "zod";
import type { Identity } from "@/lib/api-auth";
import { safeUrl } from "@/lib/validation";

/**
 * منتجاتي — a pharmacy's own catalogue. The patient's pharmacy page has always
 * listed `Product`, but only the seed ever wrote it: a pharmacy could not add a
 * medicine, change a price or mark one as sold out.
 */

export const PRODUCT_ROLES = ["PHARMACY", "SUPER_ADMIN"] as const;

const clearable = (max: number) =>
  z
    .string()
    .trim()
    .max(max)
    .nullable()
    .transform((v) => v || null);

const fields = {
  name: z.string().trim().min(2, { message: "اسم المنتج مطلوب" }).max(160),
  category: clearable(60),
  description: clearable(1000),
  price: z
    .number({ message: "السعر غير صالح" })
    .positive({ message: "السعر يجب أن يكون أكبر من صفر" })
    .max(1_000_000_000, { message: "السعر غير صالح" }),
  inStock: z.boolean(),
  requiresRx: z.boolean(),
  imageUrl: safeUrl.nullable(),
};

export const createProductSchema = z
  .object({
    name: fields.name,
    price: fields.price,
    category: fields.category.optional(),
    description: fields.description.optional(),
    inStock: fields.inStock.default(true),
    requiresRx: fields.requiresRx.default(false),
    imageUrl: fields.imageUrl.optional(),
  })
  .strict();

/** `hidden` takes it off the patient's page and back; nothing is deleted. */
export const updateProductSchema = z.object({ ...fields, hidden: z.boolean() }).partial().strict();

/**
 * Whose catalogue this request is about: always the signed-in pharmacy's own.
 * Only the admin may name another, and only in the query string.
 */
export function catalogueOwner(identity: Identity, requested: string | null): string | null {
  return identity.role === "SUPER_ADMIN" ? requested?.trim() || null : identity.partnerId;
}

export const PRODUCT_SELECT = {
  id: true,
  name: true,
  category: true,
  description: true,
  price: true,
  imageUrl: true,
  inStock: true,
  requiresRx: true,
  deletedAt: true,
  updatedAt: true,
} as const;
