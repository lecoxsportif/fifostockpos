// Edge Function change-password (issue #71).
// A signed-in user (Cashier, Buyer or Admin) changes their OWN password.
// POST { "current_password": "...", "new_password": "..." } with the user's bearer token.
//
// The caller is found from the token (verified against /auth/v1/user), never from the body: the
// password is changed for that user id only. Steps, in this order:
//   1. the caller must be an active user with a role (401 / 403);
//   2. the new password is checked (8 characters, different from the current one);
//   3. the current password is checked against Supabase Auth: a password grant for the caller's
//      own e-mail (wrong -> 400 wrong_password, nothing changes);
//   4. the audit entry `user_password_changed` is written (audit_password_changed, service only):
//      if it cannot be written, the password is NOT changed;
//   5. the password is set (admin PUT for that id);
//   6. a fresh session is made with the new password and every OTHER session of the user is ended
//      (logout scope=others with the fresh token), so a token issued before the change can no
//      longer refresh. The fresh tokens are returned; the caller replaces its own with them.
//
// The service role key lives only in this function's environment and never in a response. No
// imports and no dependencies: plain fetch, like admin-users. Neither password is ever logged,
// audited or put in an error. Errors are JSON { "code": "<snake_case>", "message": "<text>" }.

const SUPABASE_URL = Deno.env.get("SUPABASE_URL") ?? "";
const SERVICE_KEY = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") ?? "";
const ANON_KEY = Deno.env.get("SUPABASE_ANON_KEY") || SERVICE_KEY;

// Same value as `minimum_password_length` in supabase/config.toml.
const MIN_PASSWORD_LENGTH = 8;
// bcrypt only reads 72 bytes and GoTrue refuses more.
const MAX_PASSWORD_LENGTH = 72;
const ROLES = ["admin", "buyer", "cashier"];
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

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
    headers: {
      "content-type": "application/json",
      "cache-control": "no-store",
    },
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

/** The caller, proven by the token: an active user with a role. Throws 401 or 403. */
async function requireUser(
  req: Request,
): Promise<{ id: string; email: string }> {
  const auth = req.headers.get("authorization") ?? "";
  const match = /^Bearer\s+(\S+)$/i.exec(auth);
  if (!match) throw fail(401, "unauthorized", "Sign in again");
  const who = await fetch(`${SUPABASE_URL}/auth/v1/user`, {
    headers: { apikey: ANON_KEY, Authorization: `Bearer ${match[1]}` },
  });
  const user = (await readJson(who)) as {
    id?: unknown;
    email?: unknown;
  } | null;
  if (
    who.status !== 200 ||
    typeof user?.id !== "string" ||
    !UUID.test(user.id) ||
    typeof user.email !== "string" ||
    user.email === ""
  )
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
  if (!p || p.active !== true || p.role === null || !ROLES.includes(p.role))
    throw fail(403, "forbidden", "You are not allowed to do this");
  return { id: user.id, email: user.email };
}

function parseBody(body: unknown): { current: string; next: string } {
  if (!body || typeof body !== "object" || Array.isArray(body))
    throw fail(400, "bad_request", "The body must be a JSON object");
  const b = body as Record<string, unknown>;
  if (typeof b.current_password !== "string" || b.current_password === "")
    throw fail(400, "bad_request", "Enter your current password");
  const next = b.new_password;
  if (
    typeof next !== "string" ||
    next.length < MIN_PASSWORD_LENGTH ||
    next.length > MAX_PASSWORD_LENGTH
  )
    throw fail(
      400,
      "weak_password",
      `Use at least ${MIN_PASSWORD_LENGTH} characters`,
    );
  if (next === b.current_password)
    throw fail(400, "same_password", "Choose a different password");
  return { current: b.current_password, next };
}

interface Tokens {
  access_token: string;
  refresh_token: string;
  expires_at: number;
}

/** A password grant for `email`. null: the password is wrong. Other failures throw. */
async function passwordGrant(
  email: string,
  password: string,
): Promise<Tokens | null> {
  const res = await fetch(`${SUPABASE_URL}/auth/v1/token?grant_type=password`, {
    method: "POST",
    headers: { apikey: ANON_KEY, "content-type": "application/json" },
    body: JSON.stringify({ email, password }),
  });
  const body = (await readJson(res)) as {
    access_token?: unknown;
    refresh_token?: unknown;
    expires_at?: unknown;
    expires_in?: unknown;
    error_code?: unknown;
  } | null;
  if (res.status === 200) {
    const exp =
      typeof body?.expires_at === "number"
        ? body.expires_at
        : typeof body?.expires_in === "number"
          ? Math.floor(Date.now() / 1000) + body.expires_in
          : null;
    if (
      typeof body?.access_token === "string" &&
      typeof body.refresh_token === "string" &&
      exp !== null
    )
      return {
        access_token: body.access_token,
        refresh_token: body.refresh_token,
        expires_at: exp,
      };
    throw fail(500, "server_error", "Could not check the password");
  }
  if (res.status === 429 || body?.error_code === "over_request_rate_limit")
    throw fail(429, "rate_limited", "Too many attempts. Wait a minute");
  if (body?.error_code === "invalid_credentials") return null;
  throw fail(500, "server_error", "Could not check the password");
}

async function change(req: Request): Promise<Response> {
  const user = await requireUser(req);
  let raw: unknown;
  try {
    raw = await req.json();
  } catch {
    throw fail(400, "bad_request", "The body must be JSON");
  }
  const { current, next } = parseBody(raw);

  // 3. The current password, checked by Supabase Auth for the caller's own e-mail.
  const checked = await passwordGrant(user.email, current);
  if (checked === null)
    throw fail(400, "wrong_password", "Current password is wrong");

  // 4. The audit entry first: if it cannot be written, the password stays as it is. (If the
  //    next step then fails, an entry exists for a change that did not happen; see README.)
  const audit = await fetch(
    `${SUPABASE_URL}/rest/v1/rpc/audit_password_changed`,
    {
      method: "POST",
      headers: { ...serviceHeaders, "content-type": "application/json" },
      body: JSON.stringify({ p_user: user.id }),
    },
  );
  await audit.body?.cancel();
  if (!audit.ok)
    throw fail(500, "server_error", "Could not change the password");

  // 5. The new password, for the id taken from the token.
  const put = await fetch(`${SUPABASE_URL}/auth/v1/admin/users/${user.id}`, {
    method: "PUT",
    headers: { ...serviceHeaders, "content-type": "application/json" },
    body: JSON.stringify({ password: next }),
  });
  await put.body?.cancel();
  if (put.status === 422)
    throw fail(400, "weak_password", "Use at least 8 characters");
  if (!put.ok) throw fail(500, "server_error", "Could not change the password");

  // 6. A fresh session with the new password; every other session of the user ends. If this
  //    part fails the password HAS changed: the answer says so and the caller keeps its tokens.
  let fresh: Tokens | null = null;
  let othersEnded = false;
  try {
    fresh = await passwordGrant(user.email, next);
    if (fresh) {
      const out = await fetch(`${SUPABASE_URL}/auth/v1/logout?scope=others`, {
        method: "POST",
        headers: {
          apikey: ANON_KEY,
          Authorization: `Bearer ${fresh.access_token}`,
        },
      });
      await out.body?.cancel();
      othersEnded = out.status === 204;
    }
  } catch {
    // Reported through `sessions_ended: false` and a missing session.
  }
  return json(200, {
    changed: true,
    sessions_ended: othersEnded,
    session: fresh,
  });
}

Deno.serve(async (req: Request): Promise<Response> => {
  try {
    if (req.method !== "POST")
      throw fail(405, "method_not_allowed", "Use POST");
    return await change(req);
  } catch (error) {
    if (error instanceof HttpError)
      return json(error.status, { code: error.code, message: error.message });
    return json(500, { code: "server_error", message: "Something went wrong" });
  }
});
