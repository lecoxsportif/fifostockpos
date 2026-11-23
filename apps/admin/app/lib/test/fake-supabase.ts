import { vi } from "vitest";

// A mocked Supabase for the tests: a stand-in for `fetch` that answers the GoTrue and
// PostgREST calls the app makes. No network, no stack.

export const TEST_URL = "http://supabase.test";
export const TEST_ANON = "anon-key-for-tests";

export type Endpoint =
  | "password"
  | "refresh"
  | "logout"
  | "role"
  | "user"
  /** Any other PostgREST read or rpc: tables and functions of the dashboard */
  | "rest"
  /** Storage: signing a private object */
  | "sign"
  /** An Edge Function (`/functions/v1/<name>`) */
  | "function";

export interface Call {
  endpoint: Endpoint;
  url: string;
  method: string;
  headers: Record<string, string>;
  body: unknown;
}

export interface Reply {
  status: number;
  body?: unknown;
  headers?: Record<string, string>;
}

/** `"hang"` never answers (until aborted); `"network"` fails like a lost connection. */
export type Answer = Reply | "hang" | "network";
type Override = (call: Call) => Answer | Promise<Answer>;

export function jwt(payload: Record<string, unknown>): string {
  const enc = (o: unknown) =>
    Buffer.from(JSON.stringify(o)).toString("base64url");
  return `${enc({ alg: "HS256", typ: "JWT" })}.${enc(payload)}.c2lnbmF0dXJl`;
}

/** An access token that expires `inS` seconds from now. */
export function accessTokenExpiringIn(inS: number, sub = "user-1"): string {
  return jwt({
    sub,
    role: "authenticated",
    exp: Math.floor(Date.now() / 1000) + inS,
  });
}

function endpointOf(url: string): Endpoint {
  if (url.includes("/auth/v1/token?grant_type=password")) return "password";
  if (url.includes("/auth/v1/token?grant_type=refresh_token")) return "refresh";
  if (url.includes("/auth/v1/logout")) return "logout";
  if (url.includes("/rest/v1/rpc/current_app_role")) return "role";
  if (url.includes("/auth/v1/user")) return "user";
  if (url.includes("/rest/v1/")) return "rest";
  if (url.includes("/storage/v1/object/sign/")) return "sign";
  if (url.includes("/functions/v1/")) return "function";
  throw new Error(`Unexpected request to ${url}`);
}

export interface FakeSupabase {
  calls: Call[];
  /** What current_app_role() answers; change it between requests */
  role: string | null;
  email: string;
  /** Tokens GoTrue no longer knows (signed out) */
  revoked: Set<string>;
  on(endpoint: Endpoint, answer: Override | Answer): void;
  callsTo(endpoint: Endpoint): Call[];
}

export function installFakeSupabase(): FakeSupabase {
  const overrides = new Map<Endpoint, Override>();
  let refreshCount = 0;
  const fake: FakeSupabase = {
    calls: [],
    role: "admin",
    email: "admin@example.test",
    revoked: new Set(),
    on(endpoint, answer) {
      overrides.set(
        endpoint,
        typeof answer === "function" ? answer : () => answer,
      );
    },
    callsTo: (endpoint) => fake.calls.filter((c) => c.endpoint === endpoint),
  };

  function defaultAnswer(call: Call): Answer {
    const bearer = call.headers.Authorization?.replace("Bearer ", "");
    switch (call.endpoint) {
      case "password": {
        const b = call.body as { password?: string };
        if (b.password !== "good-pass")
          return { status: 400, body: { error_code: "invalid_credentials" } };
        return {
          status: 200,
          body: {
            access_token: accessTokenExpiringIn(3600),
            refresh_token: "refresh-from-sign-in",
          },
        };
      }
      case "refresh":
        refreshCount += 1;
        return {
          status: 200,
          body: {
            access_token: accessTokenExpiringIn(
              3600,
              `refreshed-${refreshCount}`,
            ),
            refresh_token: `refresh-${refreshCount}`,
          },
        };
      case "logout":
        if (bearer) fake.revoked.add(bearer);
        return { status: 204 };
      case "role":
        return { status: 200, body: fake.role };
      case "user":
        if (bearer && fake.revoked.has(bearer))
          return { status: 403, body: { error_code: "session_not_found" } };
        return { status: 200, body: { email: fake.email } };
      case "rest":
      case "sign":
      case "function":
        // The dashboard tests answer these with `on()`
        return { status: 404, body: { code: "PGRST000" } };
    }
  }

  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: unknown, init: RequestInit = {}) => {
      const url = String(input);
      const call: Call = {
        endpoint: endpointOf(url),
        url,
        method: init.method ?? "GET",
        headers: { ...(init.headers as Record<string, string>) },
        body: typeof init.body === "string" ? JSON.parse(init.body) : undefined,
      };
      fake.calls.push(call);
      const answer = await (overrides.get(call.endpoint) ?? defaultAnswer)(
        call,
      );
      if (answer === "network") throw new TypeError("fetch failed");
      if (answer === "hang")
        return new Promise<never>((_, reject) =>
          init.signal?.addEventListener("abort", () =>
            reject(new Error("aborted")),
          ),
        );
      const text = answer.body === undefined ? "" : JSON.stringify(answer.body);
      return {
        status: answer.status,
        headers: new Headers(answer.headers),
        text: async () => text,
      };
    }),
  );
  return fake;
}

export function stubSupabaseEnv(): void {
  vi.stubEnv("NEXT_PUBLIC_SUPABASE_URL", TEST_URL);
  vi.stubEnv("NEXT_PUBLIC_SUPABASE_ANON_KEY", TEST_ANON);
}
