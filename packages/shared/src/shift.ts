import { z } from "zod";
import { IsoTimestampSchema, PesewasSchema, UuidSchema } from "./primitives";

/**
 * Cashier-facing shift. Deliberately has NO expected-cash or variance field
 * (blind count): zod objects strip unknown keys, so a payload carrying one
 * has it removed on parse. Variance is computed server-side for the Admin.
 */
export const ShiftSchema = z
  .object({
    id: UuidSchema,
    cashierId: UuidSchema, // DB: cashier_id
    openedAt: IsoTimestampSchema, // DB: opened_at
    closedAt: IsoTimestampSchema.optional(), // DB: closed_at
    openingFloat: PesewasSchema, // DB: opening_float
    countedCash: PesewasSchema.optional(), // DB: counted_cash
  })
  .superRefine((s, ctx) => {
    if (
      s.closedAt !== undefined &&
      Date.parse(s.closedAt) < Date.parse(s.openedAt)
    ) {
      ctx.addIssue({
        code: "custom",
        path: ["closedAt"],
        message: "closedAt must not be earlier than openedAt",
      });
    }
    if (s.closedAt === undefined && s.countedCash !== undefined) {
      ctx.addIssue({
        code: "custom",
        path: ["countedCash"],
        message: "an open shift has no countedCash",
      });
    }
  });
export type Shift = z.infer<typeof ShiftSchema>;
