// Edge Function admin-users (issue #44).
// User management for the Admin: list, create, reset_password, set_role, set_active,
// set_display_name (#168).
// One POST endpoint, body { "action": ..., ... }. The caller is an active Admin, found from
// the bearer token (verified against /auth/v1/user), never from the body. Roles and the
// active flag and the display name change only through the database functions
// (admin_assign_new_user, admin_set_user_role, admin_set_user_active,
// admin_set_user_display_name); this function never updates profiles itself.
//
// The service role key lives only in this function's environment. It is never put into a
// response body or header. No imports and no dependencies: plain fetch to /auth/v1/admin/users
// and /rest/v1/rpc/..., like photo-integrity.
//
// Errors are JSON { "code": "<snake_case>", "message": "<text>" }. Successes never carry a
// password or a key.

const SUPABASE_URL = Deno.env.get("SUPABASE_URL") ?? "";
const SERVICE_KEY = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") ?? "";

// Same value as `minimum_password_length` in supabase/config.toml.
const MIN_PASSWORD_LENGTH = 8;
const MAX_USERS = 200;
// Same rule as the check constraint profiles_display_name_valid (migration 20261203000000).
const MAX_NAME_LENGTH = 80;
// eslint-disable-next-line no-control-regex
const NAME_CONTROL = /[\u0001-\u001f\u007f-\u009f\u2028\u2029]/;
const ROLES = ["admin", "buyer", "cashier"];
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

// SQLSTATEs of the database functions (migration 20261120000000_user_management.sql).
const SQLSTATE_SELF = "UM001";
const SQLSTATE_LAST_ADMIN = "UM002";

class HttpError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
  ) {
    super(message);
  }
}

function json(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}

const fail = (status: number, code: string, message: string) =>
  new HttpError(status, code, message);

const serviceHeaders = {
  apikey: SERVICE_KEY,
  Authorization: `Bearer ${SERVICE_KEY}`,
};

async function readJson(res: Response): Promise<unknown> {
  const text = await res.text();
  try {
    return text ? JSON.parse(text) : null;
  } catch {
    return null;
  }
}

/** The caller: an active Admin, proven by the token. Throws 401 or 403. */
async function requireAdmin(req: Request): Promise<string> {
  const auth = req.headers.get("authorization") ?? "";
  const match = /^Bearer\s+(\S+)$/i.exec(auth);
  if (!match) throw fail(401, "unauthorized", "Sign in again");
  const who = await fetch(`${SUPABASE_URL}/auth/v1/user`, {
    headers: { apikey: SERVICE_KEY, Authorization: `Bearer ${match[1]}` },
  });
  const user = (await readJson(who)) as { id?: unknown } | null;
  if (who.status !== 200 || typeof user?.id !== "string" || !UUID.test(user.id))
    throw fail(401, "unauthorized", "Sign in again");
  const res = await fetch(
    `${SUPABASE_URL}/rest/v1/profiles?id=eq.${user.id}&select=role,active`,
    { headers: serviceHeaders },
  );
  const rows = (await readJson(res)) as
    { role: string | null; active: boolean }[] | null;
  if (!res.ok || !Array.isArray(rows))
    throw fail(500, "server_error", "Could not check the caller");
  const p = rows[0];
  if (!p || p.role !== "admin" || p.active !== true)
    throw fail(403, "forbidden", "You are not allowed to do this");
  return user.id;
}

/** Calls one of the three database functions; maps its SQLSTATE to an HTTP error. */
async function rpc(name: string, args: Record<string, unknown>) {
  const res = await fetch(`${SUPABASE_URL}/rest/v1/rpc/${name}`, {
    method: "POST",
    headers: { ...serviceHeaders, "content-type": "application/json" },
    body: JSON.stringify(args),
  });
  const body = (await readJson(res)) as {
    code?: string;
    before?: unknown;
    after?: {
      id: string;
      role: string | null;
      active: boolean;
      display_name: string | null;
    };
  } | null;
  if (res.ok && body?.after) return body.after;
  switch (body?.code) {
    case "42501":
      throw fail(403, "forbidden", "You are not allowed to do this");
    case "23514":
      throw fail(400, "invalid_name", invalidNameMessage);
    case "P0002":
      throw fail(404, "not_found", "This user no longer exists");
    case SQLSTATE_SELF:
      throw fail(
        409,
        "cannot_modify_self",
        "You cannot change your own role or deactivate yourself",
      );
    case SQLSTATE_LAST_ADMIN:
      throw fail(409, "last_admin", "The last active Admin cannot be changed");
    default:
      throw fail(500, "server_error", "Something went wrong");
  }
}

function parseRole(value: unknown): string {
  if (typeof value !== "string" || !ROLES.includes(value))
    throw fail(400, "invalid_role", "Role must be admin, buyer or cashier");
  return value;
}

const invalidNameMessage = `Name must have 1 to ${MAX_NAME_LENGTH} characters and no line breaks`;

/**
 * A name typed by an Admin: trimmed; at most 80 characters, no control characters.
 * A missing, null or blank value is "no name" (null) unless `blankIsError` (create).
 */
function parseName(value: unknown, blankIsError = false): string | null {
  if (value === undefined || value === null) return null;
  if (typeof value !== "string")
    throw fail(400, "invalid_name", invalidNameMessage);
  const name = value.trim();
  if (name === "") {
    if (blankIsError) throw fail(400, "invalid_name", invalidNameMessage);
    return null;
  }
  if (Array.from(name).length > MAX_NAME_LENGTH || NAME_CONTROL.test(name))
    throw fail(400, "invalid_name", invalidNameMessage);
  return name;
}

function parsePassword(value: unknown): string {
  if (typeof value !== "string" || value.length < MIN_PASSWORD_LENGTH)
    throw fail(
      400,
      "weak_password",
      `Use at least ${MIN_PASSWORD_LENGTH} characters`,
    );
  return value;
}

/** An id that is not a UUID cannot belong to a user. */
function parseId(value: unknown): string {
  if (typeof value !== "string" || !UUID.test(value))
    throw fail(404, "not_found", "This user no longer exists");
  return value.toLowerCase();
}

async function deleteAuthUser(id: string) {
  await fetch(`${SUPABASE_URL}/auth/v1/admin/users/${id}`, {
    method: "DELETE",
    headers: serviceHeaders,
  });
}

async function list(actor: string) {
  const [usersRes, profilesRes] = await Promise.all([
    fetch(`${SUPABASE_URL}/auth/v1/admin/users?page=1&per_page=${MAX_USERS}`, {
      headers: serviceHeaders,
    }),
    fetch(
      `${SUPABASE_URL}/rest/v1/profiles?select=id,role,active,created_at,display_name&limit=${MAX_USERS}`,
      { headers: serviceHeaders },
    ),
  ]);
  const users = (await readJson(usersRes)) as {
    users?: { id: string; email?: string }[];
  } | null;
  const profiles = (await readJson(profilesRes)) as
    | {
        id: string;
        role: string | null;
        active: boolean;
        created_at: string;
        display_name: string | null;
      }[]
    | null;
  if (!usersRes.ok || !profilesRes.ok || !users?.users || !profiles)
    throw fail(500, "server_error", "Could not load the users");
  const byId = new Map(profiles.map((p) => [p.id, p]));
  const rows = users.users.slice(0, MAX_USERS).map((u) => {
    const p = byId.get(u.id);
    return {
      id: u.id,
      email: (u.email ?? "").toLowerCase(),
      display_name: p?.display_name ?? null,
      role: p?.role ?? null,
      active: p?.active ?? false,
      created_at: p?.created_at ?? null,
    };
  });
  rows.sort(
    (a, b) =>
      Number(b.active) - Number(a.active) ||
      (a.email < b.email ? -1 : a.email > b.email ? 1 : 0),
  );
  return { users: rows, self: actor };
}

async function create(actor: string, body: Record<string, unknown>) {
  const email =
    typeof body.email === "string" ? body.email.trim().toLowerCase() : "";
  if (!EMAIL.test(email))
    throw fail(400, "invalid_email", "Enter a valid email address");
  const password = parsePassword(body.password);
  const role = parseRole(body.role);
  // Checked before the user is made, so a bad name creates nothing.
  const displayName =
    body.display_name === undefined ? null : parseName(body.display_name, true);

  const res = await fetch(`${SUPABASE_URL}/auth/v1/admin/users`, {
    method: "POST",
    headers: { ...serviceHeaders, "content-type": "application/json" },
    body: JSON.stringify({ email, password, email_confirm: true }),
  });
  const made = (await readJson(res)) as {
    id?: string;
    error_code?: string;
  } | null;
  if (!res.ok || typeof made?.id !== "string") {
    if (made?.error_code === "email_exists" || res.status === 409)
      throw fail(409, "email_exists", "A user with this email already exists");
    if (made?.error_code === "weak_password")
      throw fail(400, "weak_password", "Use at least 8 characters");
    throw fail(500, "server_error", "Could not create the user");
  }
  const id = made.id;
  try {
    const after = await rpc("admin_assign_new_user", {
      p_actor: actor,
      p_target: id,
      p_role: role,
    });
    if (displayName !== null)
      await rpc("admin_set_user_display_name", {
        p_actor: actor,
        p_target: id,
        p_name: displayName,
      });
    return {
      id,
      email,
      role: after.role,
      active: true,
      display_name: displayName,
    };
  } catch (error) {
    // The auth user is not left behind without its role.
    try {
      await deleteAuthUser(id);
    } catch {
      // Nothing more to do; the original error is the answer.
    }
    throw error;
  }
}

async function resetPassword(body: Record<string, unknown>) {
  const id = parseId(body.id);
  const password = parsePassword(body.password);
  const res = await fetch(`${SUPABASE_URL}/auth/v1/admin/users/${id}`, {
    method: "PUT",
    headers: { ...serviceHeaders, "content-type": "application/json" },
    body: JSON.stringify({ password }),
  });
  await res.body?.cancel();
  if (res.status === 404)
    throw fail(404, "not_found", "This user no longer exists");
  if (!res.ok) throw fail(500, "server_error", "Could not reset the password");
  return { id };
}

async function setRole(actor: string, body: Record<string, unknown>) {
  const role = parseRole(body.role);
  const id = parseId(body.id);
  const after = await rpc("admin_set_user_role", {
    p_actor: actor,
    p_target: id,
    p_role: role,
  });
  return { id, role: after.role, active: after.active };
}

async function setActive(actor: string, body: Record<string, unknown>) {
  if (typeof body.active !== "boolean")
    throw fail(400, "bad_request", "active must be true or false");
  const id = parseId(body.id);
  const after = await rpc("admin_set_user_active", {
    p_actor: actor,
    p_target: id,
    p_active: body.active,
  });
  return { id, role: after.role, active: after.active };
}

async function setDisplayName(actor: string, body: Record<string, unknown>) {
  if (!("display_name" in body))
    throw fail(400, "invalid_name", invalidNameMessage);
  const name = parseName(body.display_name);
  const id = parseId(body.id);
  const after = await rpc("admin_set_user_display_name", {
    p_actor: actor,
    p_target: id,
    p_name: name,
  });
  return { id, display_name: after.display_name };
}

Deno.serve(async (req: Request): Promise<Response> => {
  try {
    if (req.method !== "POST")
      throw fail(405, "method_not_allowed", "Use POST");
    const actor = await requireAdmin(req);
    let body: unknown;
    try {
      body = await req.json();
    } catch {
      throw fail(400, "bad_request", "The body must be JSON");
    }
    if (!body || typeof body !== "object" || Array.isArray(body))
      throw fail(400, "bad_request", "The body must be a JSON object");
    const b = body as Record<string, unknown>;
    switch (b.action) {
      case "list":
        return json(200, await list(actor));
      case "create":
        return json(201, await create(actor, b));
      case "reset_password":
        return json(200, await resetPassword(b));
      case "set_role":
        return json(200, await setRole(actor, b));
      case "set_active":
        return json(200, await setActive(actor, b));
      case "set_display_name":
        return json(200, await setDisplayName(actor, b));
      default:
        throw fail(400, "unknown_action", "Unknown action");
    }
  } catch (error) {
    if (error instanceof HttpError)
      return json(error.status, { code: error.code, message: error.message });
    return json(500, { code: "server_error", message: "Something went wrong" });
  }
});
