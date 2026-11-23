import { describe, expect, it } from "vitest";
import { NAV_ITEMS, isCurrent } from "./nav-items";

describe("NAV_ITEMS", () => {
  it("has the eight entries in the design-system order", () => {
    expect(NAV_ITEMS).toEqual([
      { name: "Approvals", href: "/approvals" },
      { name: "Items", href: "/items" },
      { name: "Stock", href: "/stock" },
      { name: "Flags", href: "/flags" },
      { name: "Shifts", href: "/shifts" },
      { name: "Reports", href: "/reports" },
      { name: "Users", href: "/users" },
      { name: "Audit", href: "/audit" },
    ]);
  });
});

describe("isCurrent", () => {
  it("is true for the path itself and for paths below it", () => {
    expect(isCurrent("/stock", "/stock")).toBe(true);
    expect(isCurrent("/stock/shopping-list", "/stock")).toBe(true);
    expect(isCurrent("/flags/abc", "/flags")).toBe(true);
  });

  it("is false for another section, even one with the same start", () => {
    expect(isCurrent("/stockpile", "/stock")).toBe(false);
    expect(isCurrent("/reports", "/stock")).toBe(false);
    expect(isCurrent("/", "/stock")).toBe(false);
  });
});
