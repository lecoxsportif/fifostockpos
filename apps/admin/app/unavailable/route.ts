import { MSG_ACCESS_UNAVAILABLE } from "../lib/auth/constants";

export const dynamic = "force-dynamic";

// A server component cannot set a status. requireAdmin() redirects here when the Admin check
// cannot be answered, so the visitor gets a 503 and no dashboard content (fail closed).
function unavailable(): Response {
  return new Response(MSG_ACCESS_UNAVAILABLE, {
    status: 503,
    headers: {
      "content-type": "text/plain; charset=utf-8",
      "cache-control": "no-store",
    },
  });
}

export const GET = unavailable;
export const POST = unavailable;
export const HEAD = unavailable;
