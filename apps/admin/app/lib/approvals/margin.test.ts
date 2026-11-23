import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { computeMargin } from "./margin";

const MAX = 9007199254740991;
const warn = (amount: string) =>
  `Warning: this price is below the cost. You will lose ${amount} on each unit.`;

describe("C. margin (BigInt, decision 12)", () => {
  const table: Array<[number, number, string, string, string | null]> = [
    [1000, 1250, "Margin per unit: GHS 2.50", "Margin: 20.0%", null],
    [1000, 1000, "Margin per unit: GHS 0.00", "Margin: 0.0%", null],
    [0, 500, "Margin per unit: GHS 5.00", "Margin: 100.0%", null],
    [
      1250,
      1000,
      "Margin per unit: -GHS 2.50",
      "Margin: -25.0%",
      warn("GHS 2.50"),
    ],
    [1999, 2000, "Margin per unit: GHS 0.01", "Margin: 0.1%", null],
    [
      2001,
      2000,
      "Margin per unit: -GHS 0.01",
      "Margin: -0.1%",
      warn("GHS 0.01"),
    ],
    [
      10001,
      10000,
      "Margin per unit: -GHS 0.01",
      "Margin: 0.0%",
      warn("GHS 0.01"),
    ],
    [1, 3, "Margin per unit: GHS 0.02", "Margin: 66.7%", null],
    [MAX, MAX, "Margin per unit: GHS 0.00", "Margin: 0.0%", null],
    [0, MAX, "Margin per unit: GHS 90071992547409.91", "Margin: 100.0%", null],
  ];

  it.each(table)(
    "cost %i price %i",
    (cost, price, perUnit, percent, warning) => {
      expect(computeMargin(cost, price)).toEqual({ perUnit, percent, warning });
    },
  );

  it("C4: the source has no parseFloat, Number( or toFixed", () => {
    const src = readFileSync(join(__dirname, "margin.ts"), "utf8");
    expect(src).not.toMatch(/parseFloat|Number\(|toFixed/);
  });
});
