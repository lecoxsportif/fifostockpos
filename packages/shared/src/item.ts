import { z } from "zod";
import { QuantitySchema, UuidSchema } from "./primitives";

export const NAME_MAX = 100;
export const UNIT_MAX = 30;

export const ItemSchema = z
  .object({
    id: UuidSchema,
    name: z.string().trim().min(1).max(NAME_MAX),
    // Optional, but never blank (table rule items_barcode_not_blank). The table
    // column is nullable and rows read from it carry null, so null is accepted
    // too; null, undefined and an omitted key all parse to undefined.
    barcode: z
      .string()
      .trim()
      .min(1)
      .nullish()
      .overwrite((v) => v ?? undefined), // DB: barcode
    /** e.g. "400g tin" */
    unit: z.string().trim().min(1).max(UNIT_MAX),
    reorderThreshold: QuantitySchema, // DB: reorder_threshold
    targetStock: QuantitySchema, // DB: target_stock
    active: z.boolean(),
    // Set once the item was merged into another one (retired). The table column
    // is nullable and rows read from it carry null, so null is accepted too and
    // parses to undefined, like barcode.
    mergedInto: UuidSchema.nullish().overwrite((v) => v ?? undefined), // DB: merged_into
  })
  .superRefine((item, ctx) => {
    if (item.targetStock < item.reorderThreshold) {
      ctx.addIssue({
        code: "custom",
        path: ["targetStock"],
        message: "Target stock must not be below the reorder threshold",
        params: { code: "target_below_threshold" },
      });
    }
  });
export type Item = z.infer<typeof ItemSchema>;
