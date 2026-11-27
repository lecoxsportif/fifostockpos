// Edge Function report-email (issue #66).
// Called by the database (pg_cron through pg_net, Mondays 07:00 UTC) with an empty JSON body.
// Sends last week's profit figures as one plain-text email per active Admin through the Resend
// HTTP API. The logic is in email.ts.
//
// Secrets (Edge Function secrets, never in the repository):
//   REPORT_EMAIL_SECRET   shared secret; the database sends it as a Bearer token (the same value as
//                         the Vault secret report_email_secret). Without it every call is refused.
//   RESEND_API_KEY        Resend API key. Unset: nothing is sent, the run is logged as
//                         skipped_not_configured.
//   REPORT_EMAIL_FROM     the From address on a domain verified at Resend. Unset: same as above.
//   ADMIN_DASHBOARD_URL   optional, the web dashboard address for the closing "Details:" line.
//   REPORT_EMAIL_FREQUENCY  optional, "weekly" (default) or "daily".
// SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY are provided by the platform.
//
// Called with a shared secret, not a user JWT, so it is deployed without JWT verification
// (supabase/config.toml has verify_jwt = false for it).

import { createDeps, gateRequest, handleReportEmail } from "./email.ts";

const SECRET = Deno.env.get("REPORT_EMAIL_SECRET") ?? "";

function json(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}

Deno.serve(async (req) => {
  const refused = gateRequest(
    req.method,
    req.headers.get("authorization"),
    SECRET,
  );
  if (refused) return json(refused.status, refused.body);

  const resendKey = Deno.env.get("RESEND_API_KEY") ?? "";
  const deps = createDeps({
    fetch: (url, init) => fetch(url, init),
    supabaseUrl: Deno.env.get("SUPABASE_URL") ?? "",
    serviceKey: Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") ?? "",
    resendKey,
  });
  try {
    const out = await handleReportEmail(
      new Date(),
      {
        frequency:
          Deno.env.get("REPORT_EMAIL_FREQUENCY") === "daily"
            ? "daily"
            : "weekly",
        from: Deno.env.get("REPORT_EMAIL_FROM") ?? "",
        apiKey: resendKey,
        dashboardUrl: Deno.env.get("ADMIN_DASHBOARD_URL") ?? "",
      },
      deps,
    );
    console.log(
      `report-email: ${out.body.status} sent=${out.body.sent} failed=${out.body.failed}`,
    );
    return json(out.status, out.body);
  } catch (e) {
    console.error(
      "report-email failed:",
      e instanceof Error ? e.name : "error",
    );
    return json(500, { error: "failed" });
  }
});
