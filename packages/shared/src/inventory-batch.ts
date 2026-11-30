import { z } from "zod";
import {
  IsoTimestampSchema,
  PesewasSchema,
  PositiveQuantitySchema,
  QuantitySchema,
  UuidSchema,
} from "./primitives";

export const BatchStatusSchema = z.enum(["queued", "active", "depleted"]);
export type BatchStatus = z.infer<typeof BatchStatusSchema>;

export const InventoryBatchSchema = z
  .object({
    id: UuidSchema,
    itemId: UuidSchema, // DB: item_id
    // Optional: manual batches have no submission (#39). The table column is
    // nullable and rows read from it carry null, so null is accepted too.
    sourceSubmissionId: UuidSchema.nullish(), // DB: source_submission_id
    costPrice: PesewasSchema, // DB: cost_price
    sellingPrice: PesewasSchema, // DB: selling_price
    quantityPurchased: PositiveQuantitySchema, // DB: quantity_purchased
    quantityRemaining: QuantitySchema, // DB: quantity_remaining
    status: BatchStatusSchema,
    // Optional: a queued batch is not yet approved. Required once status is
    // active or depleted (table rule inventory_batches_approved_at_required).
    approvedAt: IsoTimestampSchema.nullish(), // DB: approved_at
  })
  .superRefine((b, ctx) => {
    if (b.status !== "queued" && b.approvedAt == null) {
      ctx.addIssue({
        code: "custom",
        path: ["approvedAt"],
        message: "approvedAt is required unless the batch is queued",
      });
    }
    if (b.quantityRemaining > b.quantityPurchased) {
      ctx.addIssue({
        code: "custom",
        path: ["quantityRemaining"],
        message: "quantityRemaining must not exceed quantityPurchased",
      });
    }
    if (b.status === "depleted" && b.quantityRemaining !== 0) {
      ctx.addIssue({
        code: "custom",
        path: ["quantityRemaining"],
        message: "a depleted batch must have quantityRemaining 0",
      });
    }
    if (b.status !== "depleted" && b.quantityRemaining === 0) {
      ctx.addIssue({
        code: "custom",
        path: ["quantityRemaining"],
        message:
          "an active or queued batch must have quantityRemaining above 0",
      });
    }
  });
export type InventoryBatch = z.infer<typeof InventoryBatchSchema>;
