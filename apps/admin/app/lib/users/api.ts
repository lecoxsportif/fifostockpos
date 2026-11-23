import { callFunction, isUuid } from "../data/server";
import { badInput, badResponse } from "../data/types";
import { parseUserList, ROLES, type AdminUser, type UserRole } from "./model";

const FUNCTION = "admin-users";

/**
 * The users, as the function answers (up to 200, active first, then email) and the id of the
 * signed-in Admin.
 */
export async function listUsers(
  token: string,
): Promise<{ users: AdminUser[]; self: string }> {
  const list = parseUserList(
    (await callFunction(token, FUNCTION, { action: "list" })).text,
  );
  if (list === null) throw badResponse();
  return list;
}

const isRole = (v: unknown): v is UserRole =>
  typeof v === "string" && (ROLES as readonly string[]).includes(v);

/** What the function's answer may tell the page: never a password, a token or a key. */
export interface UserAnswer {
  email?: string;
  role?: string;
  active?: boolean;
}

/**
 * One of `create`, `reset_password`, `set_role`, `set_active`. The body for the function is
 * rebuilt from the known fields, so an `actor` or `actor_id` from the browser never reaches it.
 */
export async function userAction(
  token: string,
  body: Record<string, unknown> | null,
): Promise<UserAnswer> {
  if (!body) throw badInput();
  let sent: Record<string, unknown>;
  switch (body.action) {
    case "create":
      if (
        typeof body.email !== "string" ||
        typeof body.password !== "string" ||
        !isRole(body.role)
      )
        throw badInput();
      sent = {
        action: "create",
        email: body.email,
        password: body.password,
        role: body.role,
      };
      break;
    case "reset_password":
      if (!isUuid(body.id) || typeof body.password !== "string")
        throw badInput();
      sent = { action: "reset_password", id: body.id, password: body.password };
      break;
    case "set_role":
      if (!isUuid(body.id) || !isRole(body.role)) throw badInput();
      sent = { action: "set_role", id: body.id, role: body.role };
      break;
    case "set_active":
      if (!isUuid(body.id) || typeof body.active !== "boolean")
        throw badInput();
      sent = { action: "set_active", id: body.id, active: body.active };
      break;
    default:
      throw badInput();
  }
  const answer = await callFunction(token, FUNCTION, sent);
  let parsed: unknown;
  try {
    parsed = JSON.parse(answer.text);
  } catch {
    return {};
  }
  const r = (parsed && typeof parsed === "object" ? parsed : {}) as Record<
    string,
    unknown
  >;
  const out: UserAnswer = {};
  if (typeof r.email === "string") out.email = r.email;
  if (typeof r.role === "string") out.role = r.role;
  if (typeof r.active === "boolean") out.active = r.active;
  return out;
}
