import { z } from "zod";
import {
  IsoTimestampSchema,
  PaymentMethodSchema,
  PesewasSchema,
  PositiveQuantitySchema,
  UuidSchema,
} from "./primitives";

export const SaleLineSchema = z.object({
  id: UuidSchema, // DB: sale_lines.id
  saleId: UuidSchema, // DB: sale_id
  itemId: UuidSchema, // DB: item_id
  quantity: PositiveQuantitySchema, // DB: quantity
  chargedUnitPrice: PesewasSchema, // DB: charged_unit_price
});
export type SaleLine = z.infer<typeof SaleLineSchema>;

/**
 * The client input: what a phone sends. The stored row also has `cashier_id`
 * and `created_at`, which the database sets for signed-in users
 * (`sales_before_insert`), so Sale has no `cashierId` or `createdAt`; zod
 * strips them if sent. No second "stored row" schema exists (nothing reads one).
 */
export const SaleSchema = z.object({
  id: UuidSchema, // DB: sales.id
  /** Not checked for existence, being open or the cashier (no foreign key until #107). */
  shiftId: UuidSchema, // DB: shift_id
  lines: z.array(SaleLineSchema).min(1),
  paymentMethod: PaymentMethodSchema, // DB: payment_method
  /**
   * Optional, but never empty or whitespace-only (table check
   * `sales_payment_reference_not_blank`). Validates only; the value is not
   * trimmed. Omitted means `undefined`; `null` is not accepted.
   */
  paymentReference: z
    .string()
    .refine((v) => !/^\s*$/.test(v))
    .optional(), // DB: payment_reference
  deviceTime: IsoTimestampSchema, // DB: device_time
});
export type Sale = z.infer<typeof SaleSchema>;

/**
 * The client input: what a phone sends. The stored row also has `cashier_id`
 * and `created_at`, which the database sets for signed-in users
 * (`refunds_before_insert`), so Refund has no `cashierId` or `createdAt`. No
 * second "stored row" schema exists.
 */
export const RefundSchema = z.object({
  id: UuidSchema, // DB: refunds.id
  saleLineId: UuidSchema, // DB: sale_line_id
  quantity: PositiveQuantitySchema, // DB: quantity
  /** Not blank (table check); validates only, the value is stored as sent (not trimmed). */
  reason: z.string().refine((v) => !/^\s*$/.test(v)), // DB: reason
  /** May differ from the sale's payment method; not checked against it (table comment). */
  refundMethod: PaymentMethodSchema, // DB: refund_method
  /** Not compared with the sale's `deviceTime`: phone clocks drift, and the table does not either. */
  deviceTime: IsoTimestampSchema, // DB: device_time
});
export type Refund = z.infer<typeof RefundSchema>;
