import { requireAdmin } from "../auth/access";
import { ADMIN_ONLY_PATH, UNAVAILABLE_PATH } from "../auth/constants";
import {
  functionCall,
  restCall,
  storageBase,
  storageSignCall,
} from "../auth/supabase";
import { ApiFail, FAIL_STATUS, badResponse, fail, type Fail } from "./types";

/** The path of Next's redirect error (`NEXT_REDIRECT;replace;<url>;307;`), or null. */
function redirectPath(e: unknown): string | null {
  const digest = (e as { digest?: unknown } | null)?.digest;
  if (typeof digest !== "string" || !digest.startsWith("NEXT_REDIRECT;"))
    return null;
  return digest.split(";").slice(2, -2).join(";");
}

/**
 * Every data endpoint calls this first. It is `requireAdmin()`; a redirect is turned into an
 * answer (a redirect would send the browser away and lose what the Admin typed).
 */
export async function guard(): Promise<string> {
  try {
    return (await requireAdmin()).accessToken;
  } catch (e) {
    const to = redirectPath(e);
    if (to === null) throw e;
    if (to.startsWith(ADMIN_ONLY_PATH)) throw fail("forbidden");
    if (to.startsWith(UNAVAILABLE_PATH)) throw fail("no_answer");
    throw fail("unauthorized");
  }
}

function codeOf(text: string): string | undefined {
  try {
    const b = JSON.parse(text) as { code?: unknown; statusCode?: unknown };
    if (typeof b.code === "string") return b.code;
    if (typeof b.statusCode === "string") return b.statusCode;
  } catch {
    // not JSON
  }
  return undefined;
}

export interface Answer {
  status: number;
  text: string;
  contentRange: string | null;
}

/** A 2xx answer, or an `ApiFail` (no answer, 401, 403 or another status with its code). */
function checked(r: Answer | null): Answer {
  if (r === null) throw fail("no_answer");
  if (r.status >= 200 && r.status < 300) return r;
  const code = codeOf(r.text);
  if (r.status === 401) throw fail("unauthorized", code);
  if (r.status === 403) throw fail("forbidden", code);
  throw fail("server", code);
}

export async function read(
  token: string,
  path: string,
  headers?: Record<string, string>,
): Promise<Answer> {
  return checked(await restCall(token, "GET", path, { headers }));
}

export async function rpc(
  token: string,
  name: string,
  body: unknown,
): Promise<Answer> {
  return checked(await restCall(token, "POST", `rpc/${name}`, { body }));
}

/** A write with `PATCH`; `Prefer: return=representation` makes the answer hold the row. */
export async function patch(
  token: string,
  path: string,
  body: unknown,
): Promise<Answer> {
  return checked(
    await restCall(token, "PATCH", path, {
      body,
      headers: { Prefer: "return=representation" },
    }),
  );
}

/** A write with `POST` to a table; the answer holds the new row. */
export async function insert(
  token: string,
  path: string,
  body: unknown,
): Promise<Answer> {
  return checked(
    await restCall(token, "POST", path, {
      body,
      headers: { Prefer: "return=representation" },
    }),
  );
}

/** Calls an Edge Function: its `{ code }` error body becomes the failure's code. */
export async function callFunction(
  token: string,
  name: string,
  body: unknown,
): Promise<Answer> {
  return checked(await functionCall(token, name, body));
}

/** A signed URL for a private Storage object; the caller never logs it. */
export async function signUrl(
  token: string,
  bucket: string,
  path: string,
  expiresInSeconds: number,
): Promise<string> {
  const r = checked(
    await storageSignCall(token, bucket, path, expiresInSeconds),
  );
  let signed: unknown;
  try {
    signed = (JSON.parse(r.text) as { signedURL?: unknown }).signedURL;
  } catch {
    throw badResponse();
  }
  if (typeof signed !== "string" || !signed.startsWith("/"))
    throw badResponse();
  return `${storageBase()}${signed}`;
}

const NO_STORE = { "Cache-Control": "no-store" };

export function respond(data: unknown): Response {
  return Response.json(data, { headers: NO_STORE });
}

export function respondFail(f: Fail): Response {
  const body = f.code === undefined ? { kind: f.kind } : f;
  return Response.json(body, {
    status: FAIL_STATUS[f.kind],
    headers: NO_STORE,
  });
}

/** The body of a request as an object, or null. */
export async function bodyOf(
  request: Request,
): Promise<Record<string, unknown> | null> {
  try {
    const b: unknown = await request.json();
    return b && typeof b === "object" && !Array.isArray(b)
      ? (b as Record<string, unknown>)
      : null;
  } catch {
    return null;
  }
}

/** Runs `work` for an Admin; any failure becomes a JSON answer, never an error page or a log. */
export async function handle(
  work: (token: string) => Promise<unknown>,
): Promise<Response> {
  try {
    return respond(await work(await guard()));
  } catch (e) {
    return respondFail(e instanceof ApiFail ? e.fail : { kind: "server" });
  }
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export const isUuid = (v: unknown): v is string =>
  typeof v === "string" && UUID.test(v);
