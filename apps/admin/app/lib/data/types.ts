/** Why a dashboard request failed. Callers map by `kind` and `code`, never by HTTP status. */
export type FailKind =
  /** The session ended (signed out, token refused) */
  | "unauthorized"
  /** Not an active Admin (any more) */
  | "forbidden"
  /** No answer: network error or timeout */
  | "no_answer"
  | "server"
  | "bad_response";

export interface Fail {
  kind: FailKind;
  /** SQLSTATE or `PGRST...` of the database error, when there is one */
  code?: string;
}

export type ApiResult<T> = { ok: true; data: T } | ({ ok: false } & Fail);

/** The HTTP status a failure is sent with; the client reads `kind` and `code` from the body. */
export const FAIL_STATUS: Record<FailKind, number> = {
  unauthorized: 401,
  forbidden: 403,
  no_answer: 504,
  server: 502,
  bad_response: 502,
};

/** A failed dashboard request. Carries no token, URL, price, reason or note. */
export class ApiFail extends Error {
  constructor(public readonly fail: Fail) {
    super(`Dashboard request failed: ${fail.kind}`);
  }
}

export const fail = (kind: FailKind, code?: string) =>
  new ApiFail(code === undefined ? { kind } : { kind, code });

export const badResponse = () => fail("bad_response");
/** The request itself was wrong (a field that cannot be valid): the database's own `22023`. */
export const badInput = () => fail("server", "22023");
