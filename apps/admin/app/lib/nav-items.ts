export interface NavItem {
  name: string;
  href: string;
}

/**
 * The web dashboard and the mobile Admin section share this order (design system):
 * apps/mobile/src/admin/entries.ts.
 */
export const NAV_ITEMS: readonly NavItem[] = [
  { name: "Approvals", href: "/approvals" },
  { name: "Items", href: "/items" },
  { name: "Stock", href: "/stock" },
  { name: "Flags", href: "/flags" },
  { name: "Shifts", href: "/shifts" },
  { name: "Reports", href: "/reports" },
  { name: "Users", href: "/users" },
  { name: "Audit", href: "/audit" },
];
