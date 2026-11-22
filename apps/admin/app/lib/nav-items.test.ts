import { describe, expect, it } from "vitest";
import { NAV_ITEMS } from "./nav-items";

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
