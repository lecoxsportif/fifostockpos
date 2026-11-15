import {
  IsoTimestampSchema,
  ItemSchema,
  PesewasSchema,
  PositiveQuantitySchema,
  PurchaseModeSchema,
  RefundSchema,
  SaleSchema,
  ShiftSchema,
  UuidSchema,
  makolaUnitCost,
  type PaymentMethod,
  type PurchaseMode,
} from "@fifostockpos/shared";
import { ValidationError, type ValidationIssue } from "./errors";

interface Parseable<T> {
  safeParse(
    value: unknown,
  ):
    | { success: true; data: T }
    | { success: false; error: { issues: ValidationIssue[] } };
}

function parse<T>(schema: Parseable<T>, value: unknown): T {
  const result = schema.safeParse(value);
  if (!result.success) throw new ValidationError(result.error.issues);
  return result.data;
}

const orUndefined = <T>(value: T | null | undefined): T | undefined =>
  value ?? undefined;

// ---- New buyer item --------------------------------------------------------

export interface NewItemInput {
  id?: string;
  name: string;
  barcode?: string | null;
  unit: string;
}

export interface ValidNewItem {
  id: string;
  name: string;
  barcode: string | null;
  unit: string;
}

export function validateNewItem(input: NewItemInput, id: string): ValidNewItem {
  const item = parse(ItemSchema, {
    id,
    name: input.name,
    barcode: orUndefined(input.barcode),
    unit: input.unit,
    reorderThreshold: 0,
    targetStock: 0,
    active: true,
  });
  return {
    id: item.id,
    name: item.name,
    barcode: item.barcode ?? null,
    unit: item.unit,
  };
}

// ---- Shifts ----------------------------------------------------------------

export function validateOpenShift(input: {
  id: string;
  cashierId: string;
  openedAt: string;
  openingFloat: number;
}) {
  return parse(ShiftSchema, input);
}

export function validateCloseShift(input: {
  id: string;
  cashierId: string;
  openedAt: string;
  closedAt: string;
  openingFloat: number;
  countedCash: number;
}) {
  return parse(ShiftSchema, input);
}

// ---- Sales -----------------------------------------------------------------

// TODO(#108): SaleSchema has no shiftId yet; #131 switches to the aligned schema.
const MAX_SALE_TOTAL = BigInt(Number.MAX_SAFE_INTEGER);

const SaleWithShiftSchema = SaleSchema.extend({ shiftId: UuidSchema });

export interface SaleLineInput {
  id?: string;
  itemId: string;
  quantity: number;
  chargedUnitPrice: number;
}

export interface SaleInput {
  id?: string;
  shiftId: string;
  paymentMethod: PaymentMethod;
  paymentReference?: string | null;
  deviceTime?: string;
  lines: SaleLineInput[];
}

export function validateSale(input: {
  id: string;
  shiftId: string;
  paymentMethod: string;
  paymentReference?: string | null;
  deviceTime: string;
  lines: {
    id: string;
    itemId: string;
    quantity: number;
    chargedUnitPrice: number;
  }[];
}) {
  // The shared schema rejects "" but not whitespace, and the database rejects both
  // (sales_payment_reference_not_blank), so the blank rule is made here with one message.
  const reference = orUndefined(input.paymentReference);
  const blankReference =
    typeof reference === "string" && reference.trim() === "";
  const result = SaleWithShiftSchema.safeParse({
    id: input.id,
    shiftId: input.shiftId,
    paymentMethod: input.paymentMethod,
    paymentReference: blankReference ? undefined : reference,
    deviceTime: input.deviceTime,
    lines: input.lines.map((line) => ({
      id: line.id,
      saleId: input.id,
      itemId: line.itemId,
      quantity: line.quantity,
      chargedUnitPrice: line.chargedUnitPrice,
    })),
  });
  const issues: ValidationIssue[] = result.success
    ? []
    : [...result.error.issues];
  if (blankReference) {
    issues.push({
      path: ["paymentReference"],
      message: "payment reference must not be blank",
    });
  }
  if (result.success) {
    const ids = new Set<string>();
    let duplicate = false;
    let total = 0n;
    for (const line of result.data.lines) {
      if (ids.has(line.id)) duplicate = true;
      ids.add(line.id);
      total += BigInt(line.quantity) * BigInt(line.chargedUnitPrice);
    }
    if (duplicate) {
      issues.push({ path: ["lines"], message: "duplicate line id" });
    }
    if (total > MAX_SALE_TOTAL) {
      issues.push({
        path: ["lines"],
        message: `sale total is above ${MAX_SALE_TOTAL} pesewas`,
      });
    }
  }
  if (issues.length > 0 || !result.success) throw new ValidationError(issues);
  return result.data;
}

// ---- Refunds ---------------------------------------------------------------

// TODO(#115): RefundSchema calls the method `paymentMethod` (the table says
// refund_method) and has no device_time; #131 switches to the aligned schema.
const RefundWithTimeSchema = RefundSchema.extend({
  deviceTime: IsoTimestampSchema,
});

const MAX_REASON_LENGTH = 300;
const MAX_REFUNDS_PER_CALL = 100;

export interface RefundInput {
  id?: string;
  saleLineId: string;
  quantity: number;
  reason: string;
  refundMethod: PaymentMethod;
  deviceTime?: string;
}

export function validateRefund(input: {
  id: string;
  saleLineId: string;
  quantity: number;
  reason: string;
  refundMethod: string;
  deviceTime: string;
}) {
  // The shared schema's reason text is not used: the blank and length rules are made here.
  const reason = typeof input.reason === "string" ? input.reason.trim() : "";
  const result = RefundWithTimeSchema.safeParse({
    id: input.id,
    saleLineId: input.saleLineId,
    quantity: input.quantity,
    reason: "x",
    paymentMethod: input.refundMethod,
    deviceTime: input.deviceTime,
  });
  const issues: ValidationIssue[] = result.success
    ? []
    : [...result.error.issues];
  if (reason === "") {
    issues.push({ path: ["reason"], message: "reason must not be blank" });
  } else if (reason.length > MAX_REASON_LENGTH) {
    issues.push({ path: ["reason"], message: "reason is too long" });
  }
  if (issues.length > 0 || !result.success) throw new ValidationError(issues);
  return { ...result.data, reason };
}

/** The array checks, then each input in order (the first bad one throws all its issues). */
export function validateRefunds(
  inputs: {
    id: string;
    saleLineId: string;
    quantity: number;
    reason: string;
    refundMethod: string;
    deviceTime: string;
  }[],
) {
  if (inputs.length < 1 || inputs.length > MAX_REFUNDS_PER_CALL) {
    throw new ValidationError([
      { path: [], message: "give between 1 and 100 refunds" },
    ]);
  }
  const ids = new Set<string>();
  for (const input of inputs) {
    if (ids.has(input.id)) {
      throw new ValidationError([
        { path: ["refunds"], message: "duplicate refund id" },
      ]);
    }
    ids.add(input.id);
  }
  return inputs.map(validateRefund);
}

// ---- Purchase submissions --------------------------------------------------

export interface SubmissionInput {
  id?: string;
  mode: PurchaseMode;
  /** An existing item, or `newItem` for an item created in the same transaction. */
  itemId?: string;
  newItem?: NewItemInput;
  quantity: number;
  unitCost: number;
  totalPaid?: number | null;
  photoPath?: string | null;
  capturedAt?: string;
  gpsLatitude?: number | null;
  gpsLongitude?: number | null;
}

export interface ValidSubmission {
  id: string;
  mode: PurchaseMode;
  itemId: string;
  quantity: number;
  unitCost: number;
  totalPaid: number | null;
  photoPath: string | null;
  capturedAt: string;
  gpsLatitude: number | null;
  gpsLongitude: number | null;
}

// TODO(#104): PurchaseSubmissionSchema requires GPS but the table allows null GPS, so
// the submission is checked here from the shared primitives; #131 removes this.
export function validateSubmission(input: {
  id: string;
  mode: string;
  itemId: string;
  quantity: number;
  unitCost: number;
  totalPaid?: number | null;
  photoPath?: string | null;
  capturedAt: string;
  gpsLatitude?: number | null;
  gpsLongitude?: number | null;
}): ValidSubmission {
  const issues: ValidationIssue[] = [];
  const check = <T>(
    schema: Parseable<T>,
    value: unknown,
    field: string,
  ): T | undefined => {
    const result = schema.safeParse(value);
    if (result.success) return result.data;
    for (const issue of result.error.issues) {
      issues.push({ path: [field, ...issue.path], message: issue.message });
    }
    return undefined;
  };
  const add = (field: string, message: string) =>
    issues.push({ path: [field], message });

  const id = check(UuidSchema, input.id, "id");
  const mode = check(PurchaseModeSchema, input.mode, "mode");
  const itemId = check(UuidSchema, input.itemId, "itemId");
  const quantity = check(PositiveQuantitySchema, input.quantity, "quantity");
  const unitCost = check(PesewasSchema, input.unitCost, "unitCost");
  const capturedAt = check(IsoTimestampSchema, input.capturedAt, "capturedAt");
  const totalPaid =
    input.totalPaid == null
      ? undefined
      : check(PesewasSchema, input.totalPaid, "totalPaid");
  const photoPath = input.photoPath ?? undefined;
  if (photoPath !== undefined && photoPath === "") {
    add("photoPath", "photoPath must not be empty");
  }

  const lat = input.gpsLatitude ?? undefined;
  const lng = input.gpsLongitude ?? undefined;
  if ((lat === undefined) !== (lng === undefined)) {
    add("gpsLatitude", "latitude and longitude must both be present or absent");
  }
  if (lat !== undefined && !(Number.isFinite(lat) && lat >= -90 && lat <= 90)) {
    add("gpsLatitude", "latitude must be between -90 and 90");
  }
  if (
    lng !== undefined &&
    !(Number.isFinite(lng) && lng >= -180 && lng <= 180)
  ) {
    add("gpsLongitude", "longitude must be between -180 and 180");
  }

  if (mode === "makola") {
    if (input.totalPaid == null) add("totalPaid", "required for makola");
    if (photoPath === undefined) add("photoPath", "required for makola");
    if (
      quantity !== undefined &&
      totalPaid !== undefined &&
      unitCost !== makolaUnitCost(totalPaid, quantity)
    ) {
      add("unitCost", "must equal totalPaid / quantity rounded half up");
    }
  }

  if (
    issues.length > 0 ||
    id === undefined ||
    mode === undefined ||
    itemId === undefined ||
    quantity === undefined ||
    unitCost === undefined ||
    capturedAt === undefined
  ) {
    throw new ValidationError(issues);
  }
  return {
    id,
    mode,
    itemId,
    quantity,
    unitCost,
    totalPaid: totalPaid ?? null,
    photoPath: photoPath ?? null,
    capturedAt,
    gpsLatitude: lat ?? null,
    gpsLongitude: lng ?? null,
  };
}
