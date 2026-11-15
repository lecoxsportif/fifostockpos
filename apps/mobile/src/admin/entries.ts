export interface AdminEntry {
  name: string;
  href: string;
}

/** The mobile Admin section and the web dashboard share this order (design system). */
export const ADMIN_ENTRIES: readonly AdminEntry[] = [
  { name: "Approvals", href: "/admin/approvals" },
  { name: "Items", href: "/admin/items" },
  { name: "Stock", href: "/admin/stock" },
  { name: "Flags", href: "/admin/flags" },
  { name: "Shifts", href: "/admin/shifts" },
  { name: "Reports", href: "/admin/reports" },
  { name: "Users", href: "/admin/users" },
  { name: "Audit", href: "/admin/audit" },
];
