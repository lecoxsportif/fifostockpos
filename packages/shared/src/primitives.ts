import { z } from "zod";

/** Role of a signed-in user. Matches the database `app_role` enum exactly. */
export const RoleSchema = z.enum(["admin", "buyer", "cashier"]);
export type Role = z.infer<typeof RoleSchema>;

export const PaymentMethodSchema = z.enum(["cash", "card", "mobile_money"]);
export type PaymentMethod = z.infer<typeof PaymentMethodSchema>;

/**
 * Money: a non-negative whole number of pesewas (1 GHS = 100 pesewas).
 * `.int()` also rejects NaN, Infinity and values above Number.MAX_SAFE_INTEGER.
 */
export const PesewasSchema = z
  .number()
  .int()
  .min(0)
  .max(Number.MAX_SAFE_INTEGER);

/** A whole-number quantity that may be zero (e.g. quantity remaining). */
export const QuantitySchema = z
  .number()
  .int()
  .min(0)
  .max(Number.MAX_SAFE_INTEGER);

/** A whole-number quantity of at least 1 (purchased, sold, refunded). */
export const PositiveQuantitySchema = z
  .number()
  .int()
  .min(1)
  .max(Number.MAX_SAFE_INTEGER);

export const UuidSchema = z.uuid();

/** ISO 8601 timestamp, e.g. 2026-11-13T09:30:00Z or with an offset. */
export const IsoTimestampSchema = z.iso.datetime({ offset: true });
