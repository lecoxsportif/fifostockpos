import { MIN_PASSWORD_LENGTH } from "../constants";

export type UserRole = "admin" | "buyer" | "cashier";

export const ROLES: readonly UserRole[] = ["admin", "buyer", "cashier"];

export const ROLE_LABEL: Record<UserRole, string> = {
  admin: "Admin",
  buyer: "Buyer",
  cashier: "Cashier",
};

export interface AdminUser {
  id: string;
  email: string;
  /** The name an Admin gave the user; null when none. */
  display_name: string | null;
  role: UserRole | null;
  active: boolean;
  created_at: string | null;
}

export interface UserList {
  users: AdminUser[];
  /** The id of the signed-in Admin. */
  self: string;
}

export const roleText = (role: UserRole | null) =>
  role === null ? "No role" : ROLE_LABEL[role];

const isRole = (v: unknown): v is UserRole =>
  typeof v === "string" && (ROLES as readonly string[]).includes(v);

/** The `list` answer, or null when it is not the expected shape. */
export function parseUserList(text: string): UserList | null {
  let body: unknown;
  try {
    body = JSON.parse(text);
  } catch {
    return null;
  }
  if (!body || typeof body !== "object") return null;
  const { users, self } = body as { users?: unknown; self?: unknown };
  if (!Array.isArray(users) || typeof self !== "string") return null;
  const out: AdminUser[] = [];
  for (const u of users) {
    if (!u || typeof u !== "object") return null;
    const r = u as Record<string, unknown>;
    if (
      typeof r.id !== "string" ||
      typeof r.email !== "string" ||
      typeof r.active !== "boolean" ||
      !(r.role === null || isRole(r.role))
    )
      return null;
    out.push({
      id: r.id,
      email: r.email,
      // Display only: anything that is not a non-blank string is "no name".
      display_name:
        typeof r.display_name === "string" && r.display_name.trim() !== ""
          ? r.display_name.trim()
          : null,
      role: r.role,
      active: r.active,
      created_at: typeof r.created_at === "string" ? r.created_at : null,
    });
  }
  return { users: out, self };
}

// ---- validation -----------------------------------------------------------

export function validateEmail(raw: string): string | null {
  const email = raw.trim();
  if (email === "") return "Enter an email address";
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email))
    return "Enter a valid email address";
  return null;
}

export function validatePassword(password: string): string | null {
  if (password.length < MIN_PASSWORD_LENGTH)
    return `Use at least ${MIN_PASSWORD_LENGTH} characters`;
  return null;
}

export const MAX_NAME_LENGTH = 80;

/** Same rules as the database: at most 80 characters, no control characters. Empty is allowed (no name). */
export function validateName(raw: string): string | null {
  const name = raw.trim();
  if (Array.from(name).length > MAX_NAME_LENGTH)
    return `Use at most ${MAX_NAME_LENGTH} characters`;
  // eslint-disable-next-line no-control-regex
  if (/[\u0000-\u001f\u007f-\u009f\u2028\u2029]/.test(name))
    return "Remove the line breaks and special characters";
  return null;
}

export function validateRole(role: UserRole | null): string | null {
  return role === null ? "Choose a role" : null;
}
