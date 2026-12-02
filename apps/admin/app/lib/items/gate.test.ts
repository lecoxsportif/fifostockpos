import { describe, expect, it } from "vitest";
import {
  passesItemSchema,
  validateForm,
  valuesOf,
  type StoredItem,
} from "./validate";

const ID = "11111111-1111-4111-8111-111111111111";
const base: StoredItem = {
  id: ID,
  name: "Rice",
  barcode: null,
  unit: "kg",
  reorder_threshold: 1,
  target_stock: 2,
  active: true,
};

function gate(
  stored: StoredItem,
  edit: Partial<Record<"name" | "unit", string>>,
) {
  const v = validateForm({ ...valuesOf(stored), ...edit }, stored);
  if (!v.ok) return false;
  return passesItemSchema(ID, v.parsed, true, stored);
}

describe("passesItemSchema on edit", () => {
  const longName = { ...base, name: "L".repeat(120) };
  const longUnit = { ...base, unit: "u".repeat(40) };

  it("passes an unchanged legacy name over 100 characters", () => {
    expect(gate(longName, {})).toBe(true);
  });
  it("passes an unchanged legacy unit over 30 characters", () => {
    expect(gate(longUnit, {})).toBe(true);
  });
  it("rejects a changed name over 100 characters", () => {
    expect(gate(longName, { name: "n".repeat(101) })).toBe(false);
    expect(gate(base, { name: "n".repeat(101) })).toBe(false);
  });
  it("rejects a changed unit over 30 characters", () => {
    expect(gate(longUnit, { unit: "u".repeat(31) })).toBe(false);
    expect(gate(base, { unit: "u".repeat(31) })).toBe(false);
  });
  it("without a stored item, still rejects a name or unit over the limits", () => {
    const p = {
      name: "n".repeat(101),
      unit: "kg",
      barcode: "",
      reorderThreshold: 0,
      targetStock: 0,
    };
    expect(passesItemSchema(ID, p, true)).toBe(false);
    expect(
      passesItemSchema(ID, { ...p, name: "n", unit: "u".repeat(31) }, true),
    ).toBe(false);
  });
});
