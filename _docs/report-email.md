# Scheduled report email

Every Monday at 07:00 UTC (Ghana is UTC+0) each active Admin gets one plain-text email with last week's profit figures: revenue, refunds, COGS, gross profit, margin, cash, card, mobile money, shrinkage, profit after shrinkage, the top 5 items by gross profit, and a notice when some units were sold with no recorded cost. The email is a summary; the web reports page is the answer. Issue #66.

The code is finished and tested against a fake mail sender. **Nothing is delivered until the owner completes the setup below**, because it needs your Resend account, a domain you own and your Supabase project. Until then the database records `skipped_not_configured` in `report_email_log` each Monday and nothing leaves.

## What happens

1. The `pg_cron` job `report-email` (schedule `0 7 * * 1`) runs `report_email_dispatch()`. If the Vault secrets `report_email_url` and `report_email_secret` are missing, it writes a `skipped_not_configured` row to `report_email_log` and stops.
2. Otherwise it queues one HTTP POST (`pg_net`) to the Edge Function `report-email`, with the header `Authorization: Bearer <report_email_secret>` and the body `{}`.
3. The function refuses anything but POST (405), anything without the right Bearer secret (401), and answers 500 `REPORT_EMAIL_SECRET is not set` when its secret is unset. None of these reads the database.
4. With `RESEND_API_KEY` or `REPORT_EMAIL_FROM` unset the function sends nothing, logs `skipped_not_configured` and answers 200.
5. The period is the previous Monday to Sunday (7 full UTC days), for example 2026-11-16 to 2026-11-22. The subject is `Weekly report 2026-11-16 to 2026-11-22`. If that period already has a `sent` row, nothing is sent and `skipped_duplicate` is logged, so a cron retry never mails twice.
6. The function reads the figures through `report_email_data()` (service role only, same rules as the web report #18/#60) and sends one message per active Admin (`profiles.role = 'admin'` and active, address from `auth.users.email`) through `POST https://api.resend.com/emails`. Each message has `To` set to that Admin only (no Cc or Bcc). A Cashier or Buyer never gets one.
7. 429 and 5xx answers are retried once after 2 seconds; other 4xx answers are not retried. One failing recipient does not stop the others. An Admin with no address is skipped and counted. No active Admin logs `skipped_no_recipients`.
8. Every attempt writes one row to `report_email_log` (period, recipients, sent, failed, status, error text). The error text names causes (HTTP status codes), never an address, a key or a money value.

Optional: `REPORT_EMAIL_FREQUENCY=daily` makes the period yesterday only. The cron job still fires only on Mondays, so a real daily email also needs a new migration that changes the schedule. Leave it unset for weekly.

## Owner setup

Do these in order. Nothing here goes into the repository; every key stays in the service that needs it. Every step that touches the real services is marked **Not verified locally, owner to verify**: no agent can reach your Resend account or the hosted Supabase project.

### 1. Resend account

Create an account at resend.com. The free tier is enough for a weekly email. **Not verified locally, owner to verify.**

### 2. Sending domain and DNS (SPF, DKIM)

Resend only mails people other than the account owner from a verified domain.

1. In Resend, Domains, add the domain you own (a subdomain such as `mail.<your-domain>` keeps it apart from your normal mail).
2. Resend shows DNS records: an SPF record (TXT) and DKIM records. Add exactly those at whoever hosts your DNS. Resend may also suggest a DMARC record.
3. Click Verify in Resend and wait until the domain shows as verified (this can take minutes to hours).

**Not verified locally, owner to verify.**

### 3. API key

In Resend, API Keys, create a key with "Sending access" for that domain. Copy it once; keep it in your password manager. Do not commit it. **Not verified locally, owner to verify.**

### 4. From address

Pick the address the Admins will see, on the verified domain, for example `FIFO Stock <reports@mail.<your-domain>>`. It is the value of `REPORT_EMAIL_FROM` below. **Not verified locally, owner to verify.**

### 5. Supabase function secrets

Choose a long random shared secret (for example 40 random characters). You use the same value again in step 7. Then:

```
supabase secrets set REPORT_EMAIL_SECRET=<the shared secret>
supabase secrets set RESEND_API_KEY=<the Resend API key>
supabase secrets set REPORT_EMAIL_FROM="<the From address>"
supabase secrets set ADMIN_DASHBOARD_URL=<the admin dashboard address>
supabase secrets set REPORT_EMAIL_FREQUENCY=weekly
```

`ADMIN_DASHBOARD_URL` is optional: it produces the closing line `Details: <address>/reports`; without it the line is left out. `REPORT_EMAIL_FREQUENCY` is optional and defaults to `weekly` (see the note above about `daily`). `SUPABASE_URL` and `SUPABASE_SERVICE_ROLE_KEY` are provided by the platform. **Not verified locally, owner to verify.**

### 6. Enable pg_cron and pg_net on the hosted project

1. Apply the migration `20261127000000_report_email.sql` through the normal deploy ([`deploy.md`](deploy.md)). It creates `report_email_log`, `report_email_data()`, `report_email_dispatch()` and the cron job, and runs `create extension if not exists` for `pg_net` and `pg_cron`.
2. In the Supabase dashboard, Database, Extensions, check that both `pg_cron` and `pg_net` are enabled; enable them there if the migration could not.
3. In the SQL editor, check the job exists: `select jobname, schedule from cron.job where jobname = 'report-email';` shows `0 7 * * 1`.

**Not verified locally, owner to verify.**

### 7. Vault entries

In the SQL editor, with your project reference and the same shared secret as in step 5:

```sql
select vault.create_secret('https://<project-ref>.supabase.co/functions/v1/report-email', 'report_email_url');
select vault.create_secret('<the shared secret>', 'report_email_secret');
```

Until both exist the database logs `skipped_not_configured` and calls nothing. **Not verified locally, owner to verify.**

### 8. Deploy the function by hand

The function is called with the shared secret, not a user token, so it is deployed without JWT verification (`supabase/config.toml` already has `verify_jwt = false` for it):

```
supabase functions deploy report-email --no-verify-jwt
```

The production deploy workflow deploys only `admin-users` ([`deploy.md`](deploy.md)); this function is deployed by hand each time its code changes (or add it to the workflow when you want it automatic). The hourly health check probes it and counts 401, 403 or 405 as up. **Not verified locally, owner to verify.**

### 9. Manual test call

Warning: this is a real run. If steps 1 to 8 are done it sends a real email to every active Admin for last week, and the period is then marked `sent`, so the Monday run for the same week will log `skipped_duplicate` and send nothing more. That is fine for the first send. To test without sending, leave `RESEND_API_KEY` unset (the answer is `skipped_not_configured`).

```
curl -i -X POST "https://<project-ref>.supabase.co/functions/v1/report-email" \
  -H "Authorization: Bearer <the shared secret>" \
  -H "Content-Type: application/json" \
  -d '{}'
```

Expected: HTTP 200 and a JSON body such as `{"status":"sent","period":"2026-11-16..2026-11-22","recipients":2,"sent":2,"failed":0}`. A wrong or missing secret gives 401; `GET` gives 405; an unset `REPORT_EMAIL_SECRET` gives 500. **Not verified locally, owner to verify.**

### 10. Record the first real send

Check that each active Admin received the email (check the spam folder once: SPF and DKIM are what keep it out), that the figures match the web reports page for the same dates, and that no Cashier or Buyer received one. Then add a comment on #66 with the date, the period, how many Admins received it, and anything odd (spam folder, wrong figure, delay). The issue asks for this because tests cannot prove delivery. **Not verified locally, owner to verify.**

## If nothing arrives

1. `select id, created_at, period_start, period_end, status, recipients, sent, failed, error from report_email_log order by id desc limit 5;`
   - `skipped_not_configured`: a Vault secret (`report_email_url`, `report_email_secret`) or a function secret (`RESEND_API_KEY`, `REPORT_EMAIL_FROM`) is missing.
   - `failed` with `dispatch failed (...)`: the database could not queue the call; check `pg_net` is enabled.
   - `failed` with `HTTP 401` or `403`: the Resend key is wrong or the domain is not verified; `HTTP 422`: the From address is not on the verified domain.
   - `skipped_no_recipients`: there is no active Admin with an address.
   - `skipped_duplicate`: that period was already sent.
   - No row at all for Monday: the cron job is missing or `pg_cron` is not enabled (`select * from cron.job_run_details order by start_time desc limit 5;`).
2. `select * from net._http_response order by id desc limit 5;` shows the answer of the function to the database call (401 means the Vault `report_email_secret` differs from the function secret `REPORT_EMAIL_SECRET`; 404 means the function is not deployed or the URL is wrong).
3. The function logs in the Supabase dashboard (Edge Functions, `report-email`, Logs). They show only the status line, never a key or an address.
4. Resend's dashboard, Emails, shows each message and why it was bounced or held.

## Not covered, and limits

- There is no per-Admin opt-out and no settings screen for the schedule (#219); every active Admin is mailed.
- No CSV or PDF attachment (#220).
- A failed run is not retried automatically. Re-run the manual call from step 9 (a `failed` row does not block it; only a `sent` row does).
- Changing the day or hour is a new migration that replaces the `report-email` cron job.
- The health check shows the function is deployed, not that mail is delivered.

## What is stored and where the secrets are

- Stored: `report_email_log`, one row per attempt (period, counts, status, error text without an address, key or money value), readable only by the service role.
- The email carries money figures in clear text through Resend and the recipients' mail providers. This was accepted in the owner decision on #66 (weekly, all active Admins, Resend).
- Secrets: the Resend API key, the From address and `REPORT_EMAIL_SECRET` live in the Edge Function secrets; the shared secret and the function URL also live in Supabase Vault. None is in the repository, the app bundle, the log rows or the email.
