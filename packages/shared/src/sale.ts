import { z } from "zod";
import {
  IsoTimestampSchema,
  PaymentMethodSchema,
  PesewasSchema,
  PositiveQuantitySchema,
  UuidSchema,
} from "./primitives";

export const SaleLineSchema = z.object({
  id: UuidSchema,
  saleId: UuidSchema, // DB: sale_id
  itemId: UuidSchema, // DB: item_id
  quantity: PositiveQuantitySchema,
  chargedUnitPrice: PesewasSchema, // DB: charged_unit_price
});
export type SaleLine = z.infer<typeof SaleLineSchema>;

export const SaleSchema = z.object({
  id: UuidSchema,
  lines: z.array(SaleLineSchema).min(1),
  paymentMethod: PaymentMethodSchema, // DB: payment_method
  /** Optional, but never an empty string. */
  paymentReference: z.string().min(1).optional(), // DB: payment_reference
  deviceTime: IsoTimestampSchema, // DB: device_time
});
export type Sale = z.infer<typeof SaleSchema>;

export const RefundSchema = z.object({
  id: UuidSchema,
  saleLineId: UuidSchema, // DB: sale_line_id
  quantity: PositiveQuantitySchema,
  reason: z.string().trim().min(1),
  paymentMethod: PaymentMethodSchema, // DB: refund_method (the refund payment)
});
export type Refund = z.infer<typeof RefundSchema>;
