// Logic of the Edge Function report-email (issue #66), kept free of Deno globals so the unit tests
// can run it with a fake mail provider, a fake database and a fixed clock.
//
// pg_cron (migration 20261127000000_report_email.sql) calls the function on Mondays 07:00 UTC.
// The function reads last week's figures from report_email_data() (the profit report of #18/#60,
// never recomputed here), builds a plain-text message and sends one copy to each active Admin
// through the Resend HTTP API. Every attempt writes one row to report_email_log. Money is integer
// pesewas, formatted with BigInt; there is no toFixed, parseFloat or float division. Dates are UTC.

export const RESEND_URL = "https://api.resend.com/emails";
export const RETRY_DELAY_MS = 2000;

export type Frequency = "weekly" | "daily";
export type LogStatus =
  | "sent"
  | "failed"
  | "skipped_not_configured"
  | "skipped_duplicate"
  | "skipped_no_recipients";

export interface Period {
  start: string;
  end: string;
  subject: string;
}

export interface ReportItem {
  item_name: string;
  item_unit: string;
  gross_profit: string | number;
}

/** The `range` row of admin_profit_report (values are text numerics from report_email_data). */
export interface ReportTotals {
  gross_sales: string | number;
  refunds: string | number;
  revenue: string | number;
  revenue_cash: string | number;
  revenue_card: string | number;
  revenue_mobile_money: string | number;
  cogs: string | number;
  gross_profit: string | number;
  margin_percent: string | number;
  oversold_units: string | number;
  shrinkage: string | number;
  profit_after_shrinkage: string | number;
}

export interface ReportData {
  recipients: (string | null)[];
  totals: ReportTotals | null;
  items: ReportItem[];
}

export interface LogRow {
  frequency: Frequency;
  period_start: string;
  period_end: string;
  status: LogStatus;
  recipients: number;
  sent: number;
  failed: number;
  error: string | null;
}

export interface Mail {
  from: string;
  to: string;
  subject: string;
  text: string;
}

export interface ReportDeps {
  /** True when report_email_log already has a `sent` row for the period. */
  hasSent(start: string, end: string): Promise<boolean>;
  loadReport(start: string, end: string): Promise<ReportData>;
  writeLog(row: LogRow): Promise<void>;
  /** Sends one message. Resolves with the HTTP status, or 0 for a network error. Never throws. */
  sendMail(mail: Mail): Promise<number>;
  sleep(ms: number): Promise<void>;
}

export interface ReportConfig {
  frequency: Frequency;
  from: string;
  /** Resend API key; only the sender (createDeps) ever puts it on the wire. */
  apiKey: string;
  dashboardUrl: string;
}

export interface ReportOutcome {
  status: number;
  body: Record<string, unknown>;
}

// ---------------------------------------------------------------------------------------
// Request gate (before any database access)
// ---------------------------------------------------------------------------------------

/** Compares without leaking the position of the first difference. */
export function sameSecret(given: string, expected: string): boolean {
  const a = new TextEncoder().encode(given);
  const b = new TextEncoder().encode(expected);
  let diff = a.length ^ b.length;
  for (let i = 0; i < Math.max(a.length, b.length); i++) {
    diff |= (a[i] ?? 0) ^ (b[i] ?? 0);
  }
  return diff === 0;
}

/** Null when the call may proceed, otherwise the answer. Reads no database. */
export function gateRequest(
  method: string,
  authorization: string | null,
  secret: string,
): ReportOutcome | null {
  if (method !== "POST") return { status: 405, body: { error: "POST only" } };
  if (!secret)
    return { status: 500, body: { error: "REPORT_EMAIL_SECRET is not set" } };
  const bearer = (authorization ?? "").replace(/^Bearer\s+/i, "");
  if (!sameSecret(bearer, secret))
    return { status: 401, body: { error: "unauthorized" } };
  return null;
}

// ---------------------------------------------------------------------------------------
// Period (UTC getters only: the process time zone never matters)
// ---------------------------------------------------------------------------------------

const DAY_MS = 86_400_000;

function isoDate(ms: number): string {
  const d = new Date(ms);
  const y = String(d.getUTCFullYear()).padStart(4, "0");
  const m = String(d.getUTCMonth() + 1).padStart(2, "0");
  const day = String(d.getUTCDate()).padStart(2, "0");
  return `${y}-${m}-${day}`;
}

/**
 * weekly: the last full Monday-to-Sunday week before `now`; daily: yesterday.
 * Both are whole UTC days.
 */
export function reportPeriod(now: Date, frequency: Frequency): Period {
  const today = Date.UTC(
    now.getUTCFullYear(),
    now.getUTCMonth(),
    now.getUTCDate(),
  );
  if (frequency === "daily") {
    const d = isoDate(today - DAY_MS);
    return { start: d, end: d, subject: `Daily report ${d}` };
  }
  const sinceMonday = (now.getUTCDay() + 6) % 7;
  const monday = today - sinceMonday * DAY_MS;
  const start = isoDate(monday - 7 * DAY_MS);
  const end = isoDate(monday - DAY_MS);
  return { start, end, subject: `Weekly report ${start} to ${end}` };
}

// ---------------------------------------------------------------------------------------
// Formatting (integers only)
// ---------------------------------------------------------------------------------------

export class ReportFormatError extends Error {}

const DECIMAL = /^(-?)(\d+)(?:\.(\d+))?$/;

function parseDecimal(v: string | number, what: string) {
  const text = typeof v === "number" ? String(v) : String(v).trim();
  const m = DECIMAL.exec(text);
  if (!m) throw new ReportFormatError(`${what} is not a number`);
  return { negative: m[1] === "-", whole: m[2]!, frac: m[3] ?? "" };
}

/** A money value in whole pesewas. Anything with a fraction other than zeros is refused. */
export function parsePesewas(v: string | number, what = "money value"): bigint {
  const d = parseDecimal(v, what);
  if (/[^0]/.test(d.frac))
    throw new ReportFormatError(`${what} is not a whole number of pesewas`);
  const n = BigInt(d.whole);
  return d.negative ? -n : n;
}

/** 1940n -> "GHS 19.40", -1400n -> "-GHS 14.00". */
export function formatGhs(pesewas: bigint): string {
  const neg = pesewas < 0n;
  const abs = neg ? -pesewas : pesewas;
  const cedis = abs / 100n;
  const rest = (abs % 100n).toString().padStart(2, "0");
  return `${neg ? "-" : ""}GHS ${cedis}.${rest}`;
}

function money(v: string | number, what: string): string {
  return formatGhs(parsePesewas(v, what));
}

/** Margin printed to one decimal as sent by the database ("35.6" -> "35.6%"). */
function percent(v: string | number): string {
  const d = parseDecimal(v, "margin");
  if (/[^0]/.test(d.frac.slice(1)))
    throw new ReportFormatError("margin has more than one decimal");
  const tenth = d.frac[0] ?? "0";
  const whole = BigInt(d.whole);
  const isZero = whole === 0n && tenth === "0";
  return `${d.negative && !isZero ? "-" : ""}${whole}.${tenth}%`;
}

/** Quantity of units without trailing zeros ("3.000" -> "3"); null when not above 0. */
function positiveUnits(v: string | number): string | null {
  const d = parseDecimal(v, "oversold units");
  const whole = BigInt(d.whole);
  const frac = d.frac.replace(/0+$/, "");
  if (d.negative || (whole === 0n && frac === "")) return null;
  return frac === "" ? whole.toString() : `${whole}.${frac}`;
}

function oneLine(s: string): string {
  // Control characters and the Unicode line and paragraph separators (code points 0x2028 and
  // 0x2029) become a space, so a name can never start a new line of the email.
  const flat = Array.from(s, (ch) => {
    const c = ch.charCodeAt(0);
    return c < 0x20 || c === 0x7f || c === 0x85 || c === 0x2028 || c === 0x2029
      ? " "
      : ch;
  }).join("");
  return flat.replace(/ {2,}/g, " ").trim();
}

// ---------------------------------------------------------------------------------------
// The message
// ---------------------------------------------------------------------------------------

export const TOP_ITEMS = 5;

/** Plain text, UTF-8. Throws ReportFormatError for a figure that is not whole pesewas. */
export function buildBody(
  period: Period,
  totals: ReportTotals,
  items: ReportItem[],
  dashboardUrl: string,
): string {
  const t = totals;
  const lines: string[] = [
    period.subject,
    "",
    `Revenue: ${money(t.revenue, "revenue")}`,
    `Refunds: ${money(t.refunds, "refunds")}`,
    `COGS: ${money(t.cogs, "cogs")}`,
    `Gross profit: ${money(t.gross_profit, "gross profit")}`,
    `Margin: ${percent(t.margin_percent)}`,
    `Cash: ${money(t.revenue_cash, "cash")}`,
    `Card: ${money(t.revenue_card, "card")}`,
    `Mobile Money: ${money(t.revenue_mobile_money, "mobile money")}`,
    `Shrinkage: ${money(t.shrinkage, "shrinkage")}`,
    `Profit after shrinkage: ${money(t.profit_after_shrinkage, "profit after shrinkage")}`,
  ];

  if (parsePesewas(t.gross_sales, "gross sales") === 0n) {
    lines.push("", "No sales in this period");
  } else if (items.length > 0) {
    lines.push("", "Top items by profit");
    for (const it of items.slice(0, TOP_ITEMS)) {
      lines.push(
        `${oneLine(it.item_name)} (${oneLine(it.item_unit)}): ${money(it.gross_profit, "item profit")}`,
      );
    }
  }

  const over = positiveUnits(t.oversold_units);
  if (over !== null) {
    lines.push(
      "",
      `Figures are incomplete: ${over} ${over === "1" ? "unit was" : "units were"} sold with no recorded cost. Their cost is not in COGS or profit`,
    );
  }

  const url = dashboardUrl.trim().replace(/\/+$/, "");
  if (url) lines.push("", `Details: ${url}/reports`);
  return lines.join("\n") + "\n";
}

// ---------------------------------------------------------------------------------------
// The run
// ---------------------------------------------------------------------------------------

/** One send with the retry rule: 429 and 5xx once after 2 s, other statuses never. */
export async function sendWithRetry(
  deps: Pick<ReportDeps, "sendMail" | "sleep">,
  mail: Mail,
): Promise<number> {
  let status = await deps.sendMail(mail);
  if (status === 429 || (status >= 500 && status <= 599)) {
    await deps.sleep(RETRY_DELAY_MS);
    status = await deps.sendMail(mail);
  }
  return status;
}

function usable(a: string | null): a is string {
  return typeof a === "string" && a.trim() !== "";
}

export async function handleReportEmail(
  now: Date,
  config: ReportConfig,
  deps: ReportDeps,
): Promise<ReportOutcome> {
  const period = reportPeriod(now, config.frequency);
  const row = (status: LogStatus, extra: Partial<LogRow> = {}): LogRow => ({
    frequency: config.frequency,
    period_start: period.start,
    period_end: period.end,
    status,
    recipients: 0,
    sent: 0,
    failed: 0,
    error: null,
    ...extra,
  });
  const finish = async (
    r: LogRow,
    httpStatus = 200,
  ): Promise<ReportOutcome> => {
    await deps.writeLog(r);
    return {
      status: httpStatus,
      body: {
        status: r.status,
        period: `${period.start}..${period.end}`,
        recipients: r.recipients,
        sent: r.sent,
        failed: r.failed,
      },
    };
  };

  if (!config.apiKey || !config.from) {
    return finish(
      row("skipped_not_configured", {
        error: "RESEND_API_KEY or REPORT_EMAIL_FROM is not set",
      }),
    );
  }

  let data: ReportData;
  try {
    if (await deps.hasSent(period.start, period.end)) {
      return await finish(row("skipped_duplicate"));
    }
    data = await deps.loadReport(period.start, period.end);
  } catch (e) {
    return finish(
      row("failed", {
        // Our own message: names the call and the HTTP status, never a body, key or address
        error: `could not read the report: ${e instanceof Error ? e.message : "error"}`,
      }),
      502,
    );
  }

  // An Admin without an address is counted, never mailed.
  const addresses = [
    ...new Set(data.recipients.filter(usable).map((a) => a.trim())),
  ];
  const missing = data.recipients.filter((a) => !usable(a)).length;
  const missingNote =
    missing > 0 ? `${missing} admin(s) without an email address` : null;
  if (addresses.length === 0 || !data.totals) {
    return finish(row("skipped_no_recipients", { error: missingNote }));
  }

  let text: string;
  try {
    text = buildBody(period, data.totals, data.items, config.dashboardUrl);
  } catch (e) {
    return finish(
      row("failed", {
        recipients: addresses.length,
        error:
          e instanceof ReportFormatError
            ? e.message
            : "could not build the report",
      }),
      502,
    );
  }

  let sent = 0;
  const failures: number[] = [];
  for (const to of addresses) {
    const status = await sendWithRetry(deps, {
      from: config.from,
      to,
      subject: period.subject,
      text,
    });
    if (status >= 200 && status < 300) sent++;
    else failures.push(status);
  }
  if (failures.length === 0) {
    return finish(
      row("sent", { recipients: addresses.length, sent, error: missingNote }),
    );
  }
  const codes = [...new Set(failures)].map((s) =>
    s === 0 ? "network" : `HTTP ${s}`,
  );
  return finish(
    row("failed", {
      recipients: addresses.length,
      sent,
      failed: failures.length,
      error: `${failures.length} of ${addresses.length} sends failed (${codes.join(", ")})`,
    }),
    502,
  );
}

// ---------------------------------------------------------------------------------------
// Real dependencies: PostgREST with the service role key, and the Resend HTTP API
// ---------------------------------------------------------------------------------------

export type ReportFetch = (
  url: string,
  init: { method: string; headers: Record<string, string>; body?: string },
) => Promise<{ ok: boolean; status: number; text(): Promise<string> }>;

export function createDeps(opts: {
  fetch: ReportFetch;
  supabaseUrl: string;
  serviceKey: string;
  resendKey: string;
  sleep?: (ms: number) => Promise<void>;
}): ReportDeps {
  const rest = `${opts.supabaseUrl.replace(/\/+$/, "")}/rest/v1`;
  const db = {
    apikey: opts.serviceKey,
    Authorization: `Bearer ${opts.serviceKey}`,
    "Content-Type": "application/json",
  };

  async function call(method: string, path: string, body?: unknown) {
    const res = await opts.fetch(`${rest}/${path}`, {
      method,
      headers: db,
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const text = await res.text();
    if (!res.ok)
      throw new Error(
        `PostgREST ${method} ${path.split("?")[0]} failed (HTTP ${res.status})`,
      );
    return text ? JSON.parse(text) : null;
  }

  return {
    async hasSent(start, end) {
      const rows = (await call(
        "GET",
        `report_email_log?status=eq.sent&period_start=eq.${start}&period_end=eq.${end}&select=id&limit=1`,
      )) as unknown[];
      return rows.length > 0;
    },
    async loadReport(start, end) {
      return (await call("POST", "rpc/report_email_data", {
        start_date: start,
        end_date: end,
      })) as ReportData;
    },
    async writeLog(row) {
      await call("POST", "report_email_log", row);
    },
    async sendMail(mail) {
      try {
        const res = await opts.fetch(RESEND_URL, {
          method: "POST",
          headers: {
            Authorization: `Bearer ${opts.resendKey}`,
            "Content-Type": "application/json",
          },
          body: JSON.stringify({
            from: mail.from,
            to: [mail.to],
            subject: mail.subject,
            text: mail.text,
          }),
        });
        await res.text();
        return res.status;
      } catch {
        return 0;
      }
    },
    sleep: opts.sleep ?? ((ms) => new Promise((r) => setTimeout(r, ms))),
  };
}
