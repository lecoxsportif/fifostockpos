import { z } from "zod";
import {
  IsoTimestampSchema,
  PesewasSchema,
  PositiveQuantitySchema,
  UuidSchema,
} from "./primitives";

/**
 * Makola unit cost = totalPaid / quantity, rounded to the nearest whole
 * pesewa, with exact halves rounded UP (e.g. 10 / 4 = 2.5 -> 3).
 * Done in BigInt so large values cannot lose precision.
 */
export function makolaUnitCost(totalPaid: number, quantity: number): number {
  const total = BigInt(totalPaid);
  const qty = BigInt(quantity);
  // floor((2 * total + qty) / (2 * qty)) == round half up of total / qty
  return Number((2n * total + qty) / (2n * qty));
}

export const PurchaseModeSchema = z.enum(["melchior", "makola"]);
export type PurchaseMode = z.infer<typeof PurchaseModeSchema>;

export const SubmissionStatusSchema = z.enum([
  "pending",
  "approved",
  "rejected",
]);
export type SubmissionStatus = z.infer<typeof SubmissionStatusSchema>;

export const PurchaseSubmissionSchema = z
  .object({
    id: UuidSchema,
    mode: PurchaseModeSchema,
    status: SubmissionStatusSchema,
    itemId: UuidSchema, // DB: item_id
    buyerId: UuidSchema, // DB: buyer_id
    quantity: PositiveQuantitySchema,
    unitCost: PesewasSchema, // DB: unit_cost
    /** Required for makola. */
    totalPaid: PesewasSchema.optional(), // DB: total_paid
    /** Required for makola. Storage path of the receipt photo. */
    photoPath: z.string().min(1).optional(), // DB: photo_path
    /** Required when status is rejected. */
    rejectionReason: z.string().trim().min(1).optional(), // DB: rejection_reason
    capturedAt: IsoTimestampSchema, // DB: captured_at (device capture time)
    gpsLatitude: z.number().min(-90).max(90), // DB: gps_latitude
    gpsLongitude: z.number().min(-180).max(180), // DB: gps_longitude
  })
  .superRefine((s, ctx) => {
    if (s.mode === "makola") {
      if (s.totalPaid === undefined) {
        ctx.addIssue({
          code: "custom",
          path: ["totalPaid"],
          message: "totalPaid is required for makola entries",
        });
      } else if (
        // superRefine still runs when field checks failed, so only compute
        // when both inputs are valid (avoids BigInt throwing on 0, NaN, etc.).
        PositiveQuantitySchema.safeParse(s.quantity).success &&
        PesewasSchema.safeParse(s.totalPaid).success &&
        s.unitCost !== makolaUnitCost(s.totalPaid, s.quantity)
      ) {
        ctx.addIssue({
          code: "custom",
          path: ["unitCost"],
          message: "unitCost must equal totalPaid / quantity rounded half up",
        });
      }
      if (s.photoPath === undefined) {
        ctx.addIssue({
          code: "custom",
          path: ["photoPath"],
          message: "photoPath is required for makola entries",
        });
      }
    }
    if (s.status === "rejected" && s.rejectionReason === undefined) {
      ctx.addIssue({
        code: "custom",
        path: ["rejectionReason"],
        message: "rejectionReason is required when rejected",
      });
    }
  });
export type PurchaseSubmission = z.infer<typeof PurchaseSubmissionSchema>;
