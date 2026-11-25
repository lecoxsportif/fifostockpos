import { formatDate } from "../intake/submissions/format";
import { RECEIPT_SHOP_NAME, buildReceipt } from "./receipt";

const TIME = "2026-11-14T10:00:00.000Z";
const WHEN = formatDate(TIME);
const LINES = [
  { name: "Milk tin", unit: "400g tin", quantity: 3, unitPrice: 1250 },
  { name: "Match", unit: "box", quantity: 1, unitPrice: 5 },
  { name: "Bag", unit: "each", quantity: 4, unitPrice: 0 },
];

describe("buildReceipt", () => {
  it("matches the example character for character", () => {
    expect(
      buildReceipt({
        shopName: "Ama Store",
        deviceTime: TIME,
        method: "mobile_money",
        lines: LINES,
      }),
    ).toBe(
      [
        "Ama Store",
        WHEN,
        "Milk tin, 400g tin",
        "  3 x GHS 12.50 = GHS 37.50",
        "Match, box",
        "  1 x GHS 0.05 = GHS 0.05",
        "Bag, each",
        "  4 x GHS 0.00 = GHS 0.00",
        "Total: GHS 37.55",
        "Paid by Mobile Money",
        "Thank you",
      ].join("\n"),
    );
  });

  it.each([undefined, null, "", "   "])(
    "leaves out the name line for %p",
    (shopName) => {
      const text = buildReceipt({
        shopName,
        deviceTime: TIME,
        method: "cash",
        lines: LINES,
      });
      expect(text.split("\n")[0]).toBe(WHEN);
    },
  );

  it("has no shop name until the owner supplies one", () => {
    expect(RECEIPT_SHOP_NAME).toBe("");
  });

  it.each([
    ["cash", "Cash"],
    ["card", "Card"],
    ["mobile_money", "Mobile Money"],
  ] as const)("shows %s as %s", (method, label) => {
    const lines = buildReceipt({
      deviceTime: TIME,
      method,
      lines: LINES,
    }).split("\n");
    expect(lines[lines.length - 2]).toBe(`Paid by ${label}`);
    expect(lines[lines.length - 1]).toBe("Thank you");
  });

  it("is exact for 999 x 56000", () => {
    const text = buildReceipt({
      deviceTime: TIME,
      method: "cash",
      lines: [
        { name: "Rice", unit: "1kg bag", quantity: 999, unitPrice: 56000 },
      ],
    });
    expect(text).toContain("  999 x GHS 560.00 = GHS 559440.00");
    expect(text).toContain("Total: GHS 559440.00");
  });

  it("shows a price of 0", () => {
    const text = buildReceipt({
      deviceTime: TIME,
      method: "cash",
      lines: [{ name: "Gift", unit: "each", quantity: 2, unitPrice: 0 }],
    });
    expect(text).toContain("  2 x GHS 0.00 = GHS 0.00");
    expect(text).toContain("Total: GHS 0.00");
  });

  it("keeps a line with an empty or missing name and unit, and the total still adds up", () => {
    const text = buildReceipt({
      deviceTime: TIME,
      method: "card",
      lines: [
        { name: "", unit: "box", quantity: 1, unitPrice: 100 },
        { name: null, unit: null, quantity: 2, unitPrice: 50 },
        { quantity: 1, unitPrice: 1 },
      ],
    });
    expect(text.split("\n").slice(1, 8)).toEqual([
      "Item, box",
      "  1 x GHS 1.00 = GHS 1.00",
      "Item",
      "  2 x GHS 0.50 = GHS 1.00",
      "Item",
      "  1 x GHS 0.01 = GHS 0.01",
      "Total: GHS 2.01",
    ]);
  });

  it("contains none of the forbidden words", () => {
    const text = buildReceipt({
      shopName: "Ama Store",
      deviceTime: TIME,
      method: "mobile_money",
      lines: LINES,
    });
    expect(text).not.toMatch(
      /cost|margin|profit|stock|batch|shift|cashier|reference/i,
    );
  });
});
