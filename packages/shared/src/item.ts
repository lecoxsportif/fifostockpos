import { z } from "zod";
import { QuantitySchema, UuidSchema } from "./primitives";

export const ItemSchema = z
  .object({
    id: UuidSchema,
    name: z.string().trim().min(1),
    /** Optional, but never an empty string. */
    barcode: z.string().min(1).optional(),
    /** e.g. "400g tin" */
    unit: z.string().trim().min(1),
    reorderThreshold: QuantitySchema, // DB: reorder_threshold
    targetStock: QuantitySchema, // DB: target_stock
    active: z.boolean(),
    /** Set once the item was merged into another one (retired); DB: merged_into */
    mergedInto: UuidSchema.optional(),
  })
  .superRefine((item, ctx) => {
    if (item.targetStock < item.reorderThreshold) {
      ctx.addIssue({
        code: "custom",
        path: ["targetStock"],
        message: "targetStock must not be below reorderThreshold",
      });
    }
  });
export type Item = z.infer<typeof ItemSchema>;
